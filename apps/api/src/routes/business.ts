import { randomBytes } from 'node:crypto'
import {
  assertWebhookUrl, audit, conflict, encryptText, gatewayReady, getEntitlements, getSystemSettings, newToken, notFound, sha256, startCheckout, verifyGatewayPayment,
} from '@fwai/core'
import { isUniqueViolation, withTenant } from '@fwai/database'
import { API_SCOPES, apiKeySchema, manualPaymentSchema, ticketReplySchema, ticketSchema, toCsv, WEBHOOK_EVENTS, webhookSchema } from '@fwai/shared'
import { Router, type Request } from 'express'
import { z } from 'zod'
import { body, can, dateRange, feature, page, sendCsv, uuid } from '../http.ts'

export const business = Router()
const log = (req: Request, action: string, targetId?: string, metadata?: Record<string, unknown>) => audit({ organizationId: req.org.id, actorId: req.auth.userId, actorName: req.auth.name, action, targetId, metadata })

// ---- Analytics ----
type Day = { period: string; conversations: number; new_conversations: number; incoming: number; ai: number; automatic: number; human: number; avg_response_ms: number | null }
async function analytics(req: Request) {
  const unit = ({ day: 'day', week: 'week', month: 'month' } as const)[String(req.query.group ?? 'day') as 'day'] ?? 'day'
  const tz = (await req.org.db.aiSettings.findUnique({ where: { organizationId: req.org.id }, select: { timeZone: true } }))?.timeZone ?? 'UTC'
  const { from, to } = dateRange(req, 30, 366, tz)
  return withTenant(req.org.id, async (tx) => {
    const series = await tx.$queryRaw<Day[]>`
      WITH p AS (SELECT generate_series(date_trunc(${unit}, ${from}::timestamptz AT TIME ZONE 'UTC'), (${to}::timestamptz AT TIME ZONE 'UTC') - interval '1 second', ('1 ' || ${unit})::interval) AS start),
      m AS (SELECT date_trunc(${unit}, created_at AT TIME ZONE ${tz}) AS start, * FROM messages
            WHERE created_at >= (${from}::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE ${tz} AND created_at < (${to}::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE ${tz}),
      c AS (SELECT date_trunc(${unit}, created_at AT TIME ZONE ${tz}) AS start, count(*)::int AS n FROM conversations
            WHERE created_at >= (${from}::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE ${tz} AND created_at < (${to}::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE ${tz} GROUP BY 1)
      SELECT to_char(p.start, 'YYYY-MM-DD') AS period, count(DISTINCT m.conversation_id)::int AS conversations, coalesce(max(c.n), 0)::int AS new_conversations,
        count(m.id) FILTER (WHERE m.direction = 'IN')::int AS incoming, count(m.id) FILTER (WHERE m.source = 'AI')::int AS ai,
        count(m.id) FILTER (WHERE m.source IN ('FAQ','AUTOMATION','SYSTEM'))::int AS automatic, count(m.id) FILTER (WHERE m.source = 'HUMAN')::int AS human,
        round(avg(m.response_ms))::int AS avg_response_ms
      FROM p LEFT JOIN m ON m.start = p.start LEFT JOIN c ON c.start = p.start GROUP BY p.start ORDER BY p.start`
    const [totals] = await tx.$queryRaw<{ conversations: number; incoming: number; ai: number; automatic: number; human: number; avg_response_ms: number | null; avg_ai_ms: number | null; avg_human_ms: number | null }[]>`
      SELECT count(DISTINCT conversation_id)::int AS conversations, count(*) FILTER (WHERE direction = 'IN')::int AS incoming, count(*) FILTER (WHERE source = 'AI')::int AS ai,
        count(*) FILTER (WHERE source IN ('FAQ','AUTOMATION','SYSTEM'))::int AS automatic, count(*) FILTER (WHERE source = 'HUMAN')::int AS human,
        round(avg(response_ms))::int AS avg_response_ms, round(avg(response_ms) FILTER (WHERE source <> 'HUMAN'))::int AS avg_ai_ms, round(avg(response_ms) FILTER (WHERE source = 'HUMAN'))::int AS avg_human_ms
      FROM messages WHERE created_at >= (${from}::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE ${tz} AND created_at < (${to}::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE ${tz}`
    const ai = await tx.aiUsageLog.groupBy({ by: ['outcome'], where: { createdAt: { gte: from, lt: to } }, _count: true, _sum: { inputTokens: true, outputTokens: true } })
    const handovers = await tx.notification.groupBy({ by: ['link'], where: { type: 'human.handover', createdAt: { gte: from, lt: to } } })
    return { timeZone: tz, series, totals: { ...totals!, handovers: handovers.length, aiTokens: ai.reduce((n, r) => n + (r._sum.inputTokens ?? 0) + (r._sum.outputTokens ?? 0), 0) }, aiOutcomes: ai.map((r) => ({ outcome: r.outcome, count: r._count })) }
  })
}
business.get('/analytics', can('analytics.view'), feature('analytics'), async (req, res) => { res.json(await analytics(req)) })
business.get('/analytics/export', can('analytics.export'), feature('advancedAnalytics'), async (req, res) => {
  sendCsv(res, 'analytics', toCsv((await analytics(req)).series as never, ['period', 'conversations', 'new_conversations', 'incoming', 'ai', 'automatic', 'human', 'avg_response_ms']))
})

// ---- API keys ----
business.get('/api-keys', can('api.manage'), async (req, res) => {
  const items = await req.org.db.apiKey.findMany({ omit: { keyHash: true }, orderBy: { createdAt: 'desc' } })
  res.json({ items, scopes: API_SCOPES, allowed: !!(await getEntitlements(req.org.id)).features.api })
})
business.post('/api-keys', can('api.manage'), feature('api'), async (req, res) => {
  const { expiresInDays, ...input } = body(req, apiKeySchema)
  if ((await req.org.db.apiKey.count({ where: { revokedAt: null } })) >= 20) throw conflict('Revoke an old key first. You can have 20 active keys.')
  const key = `fwai_live_${randomBytes(24).toString('base64url')}`
  const row = await req.org.db.apiKey.create({ data: { ...input, organizationId: req.org.id, prefix: key.slice(0, 16), keyHash: sha256(key), createdById: req.auth.userId, expiresAt: expiresInDays ? new Date(Date.now() + expiresInDays * 86_400_000) : null } })
  await log(req, 'api_key.created', row.id, { name: input.name, scopes: input.scopes })
  // The only time that the key exists in readable form.
  res.status(201).json({ id: row.id, key })
})
business.delete('/api-keys/:id', can('api.manage'), async (req, res) => {
  const n = await req.org.db.apiKey.updateMany({ where: { id: uuid(req.params.id), revokedAt: null }, data: { revokedAt: new Date() } })
  if (!n.count) throw notFound('The key')
  await log(req, 'api_key.revoked', String(req.params.id))
  res.json({ ok: true })
})
business.get('/api-logs', can('api.manage'), async (req, res) => {
  const [items, total] = await Promise.all([req.org.db.apiLog.findMany({ ...page(req), orderBy: { createdAt: 'desc' } }), req.org.db.apiLog.count()])
  res.json({ items, total })
})

// ---- Webhooks ----
business.get('/webhooks', can('webhooks.manage'), async (req, res) => {
  const items = await req.org.db.webhook.findMany({ omit: { secretCipher: true }, orderBy: { createdAt: 'desc' } })
  res.json({ items, events: WEBHOOK_EVENTS, allowed: !!(await getEntitlements(req.org.id)).features.webhooks })
})
const newSecret = (orgId: string) => { const secret = `whsec_${newToken(24)}`; return { secret, secretCipher: encryptText(secret, `webhook:${orgId}`) } }
business.post('/webhooks', can('webhooks.manage'), feature('webhooks'), async (req, res) => {
  const input = body(req, webhookSchema)
  assertWebhookUrl(input.url)
  if ((await req.org.db.webhook.count()) >= 10) throw conflict('You can have up to 10 webhooks')
  const { secret, secretCipher } = newSecret(req.org.id)
  const w = await req.org.db.webhook.create({ data: { ...input, organizationId: req.org.id, secretCipher } })
  await log(req, 'webhook.created', w.id, { url: input.url })
  res.status(201).json({ id: w.id, secret })
})
business.put('/webhooks/:id', can('webhooks.manage'), feature('webhooks'), async (req, res) => {
  const input = body(req, webhookSchema.extend({ description: z.string().trim().max(200), enabled: z.boolean() }).partial())
  if (input.url) assertWebhookUrl(input.url)
  await req.org.db.webhook.update({ where: { id: uuid(req.params.id) }, data: input })
  await log(req, 'webhook.updated', String(req.params.id))
  res.json({ ok: true })
})
business.post('/webhooks/:id/rotate', can('webhooks.manage'), feature('webhooks'), async (req, res) => {
  const { secret, secretCipher } = newSecret(req.org.id)
  await req.org.db.webhook.update({ where: { id: uuid(req.params.id) }, data: { secretCipher } })
  await log(req, 'webhook.secret_rotated', String(req.params.id))
  res.json({ secret })
})
business.delete('/webhooks/:id', can('webhooks.manage'), async (req, res) => {
  await req.org.db.webhook.delete({ where: { id: uuid(req.params.id) } })
  await log(req, 'webhook.deleted', String(req.params.id))
  res.json({ ok: true })
})
business.get('/webhook-deliveries', can('webhooks.manage'), async (req, res) => {
  const where = req.query.webhook ? { webhookId: uuid(req.query.webhook) } : {}
  const [items, total] = await Promise.all([req.org.db.webhookDelivery.findMany({ where, ...page(req), orderBy: { createdAt: 'desc' }, include: { webhook: { select: { url: true } } } }), req.org.db.webhookDelivery.count({ where })])
  res.json({ items, total })
})
business.post('/webhook-deliveries/:id/retry', can('webhooks.manage'), feature('webhooks'), async (req, res) => {
  const n = await req.org.db.webhookDelivery.updateMany({ where: { id: uuid(req.params.id), status: 'FAILED' }, data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), error: null } })
  if (!n.count) throw conflict('Only a failed delivery can be sent again')
  res.json({ ok: true })
})

// ---- Billing ----
business.get('/billing', can('billing.view'), async (req, res) => {
  const t = req.org.db
  const [plans, subscriptions, payments, invoices, settings, online] = await Promise.all([
    t.subscriptionPlan.findMany({ where: { active: true, public: true }, orderBy: { sortOrder: 'asc' } }),
    t.subscription.findMany({ include: { plan: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 50 }),
    t.payment.findMany({ include: { plan: { select: { name: true } } }, omit: { reviewedById: true }, orderBy: { createdAt: 'desc' }, take: 100 }),
    t.invoice.findMany({ orderBy: { number: 'desc' }, take: 100 }), getSystemSettings(), gatewayReady(),
  ])
  res.json({ plans, subscriptions, payments, invoices, onlinePayment: online, paymentInstructions: settings.paymentInstructions })
})
business.get('/invoices/:id', can('billing.view'), async (req, res) => {
  const inv = await req.org.db.invoice.findUnique({ where: { id: uuid(req.params.id) }, include: { payment: { select: { method: true, reference: true, createdAt: true } } } })
  if (!inv) throw notFound('The invoice')
  res.json(inv)
})
business.post('/payments/manual', can('billing.manage'), async (req, res) => {
  const { planId, periods, ...input } = body(req, manualPaymentSchema)
  const plan = await req.org.db.subscriptionPlan.findFirst({ where: { id: planId, active: true, public: true } })
  if (!plan || Number(plan.price) <= 0) throw notFound('This plan')
  if ((await req.org.db.payment.count({ where: { status: 'PENDING', provider: 'MANUAL' } })) >= 3) throw conflict('You already have payments waiting for review')
  try {
    // The amount comes from the plan. The browser never sends a price.
    const p = await req.org.db.payment.create({ data: { ...input, method: input.method.toLowerCase(), reference: input.reference.toUpperCase(), organizationId: req.org.id, userId: req.auth.userId, planId, periods, amount: Number(plan.price) * periods, currency: plan.currency, provider: 'MANUAL' } })
    await log(req, 'payment.submitted', p.id, { plan: plan.name, amount: Number(p.amount) })
    res.status(201).json({ id: p.id })
  } catch (e) { if (isUniqueViolation(e)) throw conflict('This transaction ID was already sent'); throw e }
})
business.post('/payments/checkout', can('billing.manage'), async (req, res) => {
  const input = body(req, z.object({ planId: z.uuid(), periods: z.number().int().min(1).max(12).default(1) }))
  res.status(201).json(await startCheckout({ ...input, organizationId: req.org.id, userId: req.auth.userId }))
})
/** After the gateway sends the person back. The invoice id is only a question to the gateway, never proof. */
business.post('/payments/verify', can('billing.view'), async (req, res) => {
  const { invoiceId } = body(req, z.object({ invoiceId: z.string().trim().min(4).max(200) }))
  res.json({ status: await verifyGatewayPayment(invoiceId, req.org.id) })
})

// ---- Support ----
business.get('/tickets', can('support.manage'), async (req, res) => {
  const [items, total] = await Promise.all([req.org.db.supportTicket.findMany({ ...page(req), orderBy: { updatedAt: 'desc' }, include: { _count: { select: { messages: true } } } }), req.org.db.supportTicket.count()])
  res.json({ items, total })
})
const ownFile = async (req: Request, id?: string) => { if (id && !(await req.org.db.file.findUnique({ where: { id }, select: { id: true } }))) throw notFound('The file') }
business.post('/tickets', can('support.manage'), async (req, res) => {
  const { body: text, fileId, ...input } = body(req, ticketSchema)
  await ownFile(req, fileId)
  if ((await req.org.db.supportTicket.count({ where: { status: { in: ['OPEN', 'PENDING'] } } })) >= 20) throw conflict('You have many open tickets. Please continue in one of them.')
  const e = await getEntitlements(req.org.id)
  const t = await req.org.db.supportTicket.create({ data: { ...input, priority: e.features.prioritySupport ? 'HIGH' : input.priority, organizationId: req.org.id, createdById: req.auth.userId, messages: { create: { organizationId: req.org.id, authorId: req.auth.userId, authorName: req.auth.name, body: text, fileId } } } })
  res.status(201).json({ id: t.id, number: t.number })
})
business.get('/tickets/:id', can('support.manage'), async (req, res) => {
  const t = await req.org.db.supportTicket.findUnique({ where: { id: uuid(req.params.id) }, include: { messages: { orderBy: { createdAt: 'asc' } } } })
  if (!t) throw notFound('The ticket')
  res.json(t)
})
business.post('/tickets/:id/messages', can('support.manage'), async (req, res) => {
  const input = body(req, ticketReplySchema), id = uuid(req.params.id)
  const t = await req.org.db.supportTicket.findUnique({ where: { id } })
  if (!t) throw notFound('The ticket')
  if (t.status === 'CLOSED') throw conflict('This ticket is closed. Please open a new one.')
  await ownFile(req, input.fileId)
  await req.org.db.ticketMessage.create({ data: { ...input, organizationId: req.org.id, ticketId: id, authorId: req.auth.userId, authorName: req.auth.name } })
  await req.org.db.supportTicket.update({ where: { id }, data: { status: 'OPEN' } })
  res.status(201).json({ ok: true })
})
