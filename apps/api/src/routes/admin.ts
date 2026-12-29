import { randomBytes } from 'node:crypto'
import { env } from '@fwai/config'
import { activatePlan, approvePayment, audit, badRequest, conflict, forbidden, getSystemSettings, notFound, notifyOrg, publish, rejectPayment, secretStatus, setSecret, subscriptionChanged, updateSystemSettings, usageSummary } from '@fwai/core'
import { db, isUniqueViolation, type Prisma } from '@fwai/database'
import { announcementSchema, email, FEATURES, limitsSchema, PLATFORM_PERMISSIONS, planSchema, systemSettingsSchema, ticketReplySchema, toCsv } from '@fwai/shared'
import { Router, type Request } from 'express'
import { z } from 'zod'
import { authProvider } from '../auth-provider.ts'
import { body, canAdmin, dateRange, page, sendCsv, str, uuid } from '../http.ts'

/**
 * Platform administration. Nothing here returns message text, QR codes or WhatsApp session data,
 * except the support-access route, which needs a live grant from the workspace and is always audited.
 */
export const admin = Router()
admin.use((req, _res, next) => { if (!req.auth.platformRole) throw forbidden(); next() })
const log = (req: Request, action: string, target?: { type: string; id: string; org?: string }, metadata?: Record<string, unknown>) =>
  audit({ actorId: req.auth.userId, actorName: `${req.auth.name} (${req.auth.platformRole!.name})`, action: `admin.${action}`, targetType: target?.type, targetId: target?.id, organizationId: target?.org, metadata, ip: req.clientIp })
const isSuper = (req: Request) => req.auth.platformRole!.key === 'super_admin'
const DAY = 86_400_000

// ---- Overview and analytics ----
admin.get('/overview', canAdmin('admin.overview'), async (_req, res) => {
  const now = new Date(), week = new Date(+now - 7 * DAY), month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const paid = { plan: { price: { gt: 0 } } }
  const [totalUsers, activeUsers, newUsers, organizations, connections, activeConnections, revenue, pendingPayments, activeSubs, expiredSubs, aiRequests, errors, openTickets] = await Promise.all([
    db.user.count(), db.user.count({ where: { status: 'ACTIVE' } }), db.user.count({ where: { createdAt: { gte: week } } }), db.organization.count(),
    db.whatsappAccount.count(), db.whatsappAccount.count({ where: { status: 'CONNECTED' } }),
    db.payment.groupBy({ by: ['currency'], where: { status: 'APPROVED' }, _sum: { amount: true } }), db.payment.count({ where: { status: 'PENDING' } }),
    db.subscription.count({ where: { status: 'ACTIVE', ...paid } }), db.subscription.count({ where: { status: 'EXPIRED' } }),
    db.aiUsageLog.count({ where: { createdAt: { gte: month }, outcome: { not: 'cached' } } }), db.systemError.count({ where: { createdAt: { gte: new Date(+now - DAY) } } }),
    db.supportTicket.count({ where: { status: 'OPEN' } }),
  ])
  res.json({ totalUsers, activeUsers, newUsers, organizations, connections, activeConnections, revenue: revenue.map((r) => ({ currency: r.currency, amount: Number(r._sum.amount ?? 0) })), pendingPayments, activeSubs, expiredSubs, aiRequests, errors, openTickets })
})
async function platformSeries(req: Request) {
  const { from, to } = dateRange(req)
  return db.$queryRaw<Record<string, unknown>[]>`
    SELECT to_char(d, 'YYYY-MM-DD') AS period,
      (SELECT count(*)::int FROM users WHERE created_at >= d AND created_at < d + interval '1 day') AS users,
      (SELECT count(*)::int FROM users WHERE created_at < d + interval '1 day') AS total_users,
      (SELECT coalesce(sum(amount), 0)::float FROM payments WHERE status = 'APPROVED' AND reviewed_at >= d AND reviewed_at < d + interval '1 day') AS revenue,
      (SELECT count(*)::int FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id WHERE p.price > 0 AND s.starts_at < d + interval '1 day' AND (s.ended_at IS NULL OR s.ended_at >= d + interval '1 day') AND (s.expires_at IS NULL OR s.expires_at >= d)) AS active_subscriptions,
      (SELECT count(*)::int FROM ai_usage_logs WHERE outcome <> 'cached' AND created_at >= d AND created_at < d + interval '1 day') AS ai_requests,
      (SELECT count(*)::int FROM api_logs WHERE created_at >= d AND created_at < d + interval '1 day') AS api_requests,
      (SELECT count(*)::int FROM system_errors WHERE created_at >= d AND created_at < d + interval '1 day') AS errors
    FROM generate_series(${from}::timestamptz, ${to}::timestamptz - interval '1 second', '1 day') d ORDER BY d`
}
/** Money is only shown to people who may see payments. */
const hideRevenue = (req: Request, rows: Record<string, unknown>[]) => (req.auth.platformPermissions.has('admin.payments.view') ? rows : rows.map(({ revenue: _r, ...r }) => r))
admin.get('/analytics', canAdmin('admin.overview'), async (req, res) => {
  const { from, to } = dateRange(req)
  const [series, payments, health] = await Promise.all([platformSeries(req), db.payment.groupBy({ by: ['status'], where: { createdAt: { gte: from, lt: to } }, _count: true }), db.whatsappAccount.groupBy({ by: ['status'], _count: true })])
  res.json({ series: hideRevenue(req, series), payments: payments.map((p) => ({ status: p.status, count: p._count })), connections: health.map((h) => ({ status: h.status, count: h._count })) })
})
admin.get('/analytics/export', canAdmin('admin.overview'), async (req, res) => { sendCsv(res, 'platform-analytics', toCsv(hideRevenue(req, await platformSeries(req)))) })

// ---- Users ----
const userFields = { id: true, email: true, status: true, emailVerifiedAt: true, lastLoginAt: true, createdAt: true, deletionRequestedAt: true, profile: { select: { fullName: true, phone: true } }, platformRole: { select: { id: true, key: true, name: true } } } as const
admin.get('/users', canAdmin('admin.users.view'), async (req, res) => {
  const q = str(req.query.q), view = str(req.query.view)
  const where: Prisma.UserWhereInput = {
    ...(view === 'active' && { status: 'ACTIVE' }), ...(view === 'suspended' && { status: 'SUSPENDED' }), ...(view === 'new' && { createdAt: { gte: new Date(Date.now() - 7 * DAY) } }), ...(view === 'pending' && { status: 'PENDING' }), ...(view === 'deletion' && { deletionRequestedAt: { not: null } }),
    ...(q && { OR: [{ email: { contains: q, mode: 'insensitive' } }, { profile: { fullName: { contains: q, mode: 'insensitive' } } }, { profile: { phone: { contains: q } } }] }),
  }
  const [items, total] = await Promise.all([db.user.findMany({ where, ...page(req), orderBy: { createdAt: 'desc' }, select: { ...userFields, memberships: { select: { organization: { select: { id: true, name: true } } } } } }), db.user.count({ where })])
  res.json({ items, total })
})
admin.get('/users/:id', canAdmin('admin.users.view'), async (req, res) => {
  const u = await db.user.findUnique({ where: { id: uuid(req.params.id) }, select: { ...userFields, memberships: { select: { role: { select: { name: true } }, organization: { select: { id: true, name: true, status: true } } } } } })
  if (!u) throw notFound('The user')
  res.json(u)
})
async function guardTarget(req: Request, id: string) {
  const u = await db.user.findUnique({ where: { id }, include: { platformRole: true } })
  if (!u) throw notFound('The user')
  if (u.id === req.auth.userId) throw conflict('You cannot do this to your own account')
  if (u.platformRole && !isSuper(req)) throw forbidden('Only a Super Admin can change another administrator')
  return u
}
admin.post('/users/:id/status', canAdmin('admin.users.manage'), async (req, res) => {
  const { status } = body(req, z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']) }))
  const u = await guardTarget(req, uuid(req.params.id))
  // Reactivating somebody who never confirmed the email puts them back to pending.
  await db.user.update({ where: { id: u.id }, data: { status: status === 'ACTIVE' && !u.emailVerifiedAt ? 'PENDING' : status } })
  if (status === 'SUSPENDED') await db.session.updateMany({ where: { userId: u.id, revokedAt: null }, data: { revokedAt: new Date() } })
  await log(req, status === 'SUSPENDED' ? 'user.suspended' : 'user.activated', { type: 'user', id: u.id })
  res.json({ ok: true })
})
admin.delete('/users/:id', canAdmin('admin.users.delete'), async (req, res) => {
  const u = await guardTarget(req, uuid(req.params.id))
  if (body(req, z.object({ confirm: z.string() })).confirm !== u.email) throw badRequest('Type the email of the user to confirm')
  // Workspaces with another owner stay. Workspaces that only this person owns go with them.
  const owned = await db.organizationMember.findMany({ where: { userId: u.id, role: { key: 'owner' } }, select: { organizationId: true } })
  const doomed: string[] = []
  for (const o of owned) if ((await db.organizationMember.count({ where: { organizationId: o.organizationId, role: { key: 'owner' } } })) === 1) doomed.push(o.organizationId)
  const linked = await db.whatsappAccount.count({ where: { organizationId: { in: doomed }, leaseExpiresAt: { gt: new Date() } } })
  if (linked) throw conflict('Disconnect the WhatsApp numbers of this workspace first')
  await authProvider.remove(u.id)
  for (const id of doomed) await deleteOrganization(id)
  await db.user.delete({ where: { id: u.id } })
  await log(req, 'user.deleted', { type: 'user', id: u.id }, { workspaces: doomed.length })
  res.json({ ok: true })
})

// ---- Organizations ----
const TENANT_TABLES = ['webhook_deliveries', 'webhooks', 'api_logs', 'api_keys', 'automation_executions', 'automation_rules', 'ai_response_cache', 'ai_usage_logs', 'ai_settings', 'faq_entries', 'knowledge_versions', 'knowledge_entries', 'conversation_notes', 'messages', 'conversations', 'contacts', 'whatsapp_sessions', 'whatsapp_accounts', 'notifications', 'files', 'support_access_grants', 'usage_counters', 'invitations', 'organization_members', 'roles'] as const
/** Removes a workspace and everything in it. The audit trail stays. */
async function deleteOrganization(id: string) {
  await db.$transaction(async (tx) => {
    for (const t of TENANT_TABLES) await tx.$executeRawUnsafe(`DELETE FROM ${t} WHERE organization_id = $1::uuid`, id)
    await tx.organization.delete({ where: { id } })
  }, { timeout: 60_000 })
}
admin.get('/organizations', canAdmin('admin.users.view'), async (req, res) => {
  const q = str(req.query.q), status = str(req.query.status)
  const where: Prisma.OrganizationWhereInput = { ...(status && ['ACTIVE', 'SUSPENDED'].includes(status) && { status: status as 'ACTIVE' }), ...(q && { OR: [{ name: { contains: q, mode: 'insensitive' } }, { slug: { contains: q } }, { members: { some: { user: { email: { contains: q, mode: 'insensitive' } } } } }] }) }
  const [items, total] = await Promise.all([
    db.organization.findMany({ where, ...page(req), orderBy: { createdAt: 'desc' }, include: { _count: { select: { members: true, whatsappAccounts: true } }, subscriptions: { where: { status: 'ACTIVE' }, orderBy: { startsAt: 'desc' }, take: 1, include: { plan: { select: { id: true, name: true } } } }, members: { where: { role: { key: 'owner' } }, take: 1, select: { user: { select: { email: true } } } } } }),
    db.organization.count({ where }),
  ])
  res.json({ items: items.map(({ members, subscriptions, _count, ...o }) => ({ ...o, owner: members[0]?.user.email ?? null, plan: subscriptions[0]?.plan ?? null, expiresAt: subscriptions[0]?.expiresAt ?? null, members: _count.members, connections: _count.whatsappAccounts })), total })
})
admin.get('/organizations/:id', canAdmin('admin.users.view'), async (req, res) => {
  const id = uuid(req.params.id)
  const org = await db.organization.findUnique({ where: { id }, include: { members: { select: { role: { select: { name: true } }, user: { select: { id: true, email: true, profile: { select: { fullName: true } } } } } }, subscriptions: { orderBy: { createdAt: 'desc' }, take: 10, include: { plan: { select: { name: true } } } }, whatsappAccounts: { select: { id: true, label: true, status: true, lastError: true } }, whiteLabel: { select: { blocked: true, customDomain: true, domainVerifiedAt: true } } } })
  if (!org) throw notFound('The organization')
  const u = await usageSummary(id)
  res.json({ ...org, usage: u.metrics, features: u.entitlements.features, plan: { id: u.entitlements.plan.id, name: u.entitlements.plan.name } })
})
admin.post('/organizations/:id/status', canAdmin('admin.users.manage'), async (req, res) => {
  const id = uuid(req.params.id), { status, reason } = body(req, z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']), reason: z.string().trim().max(300).optional() }))
  await db.organization.update({ where: { id }, data: { status, suspendedReason: status === 'SUSPENDED' ? reason : null } })
  await log(req, status === 'SUSPENDED' ? 'organization.suspended' : 'organization.activated', { type: 'organization', id, org: id }, { reason })
  res.json({ ok: true })
})
admin.delete('/organizations/:id', canAdmin('admin.users.delete'), async (req, res) => {
  const org = await db.organization.findUnique({ where: { id: uuid(req.params.id) } })
  if (!org) throw notFound('The organization')
  if (body(req, z.object({ confirm: z.string() })).confirm !== org.name) throw badRequest('Type the name of the organization to confirm')
  if (await db.whatsappAccount.count({ where: { organizationId: org.id, leaseExpiresAt: { gt: new Date() } } })) throw conflict('Disconnect the WhatsApp numbers of this workspace first')
  await deleteOrganization(org.id)
  await log(req, 'organization.deleted', { type: 'organization', id: org.id }, { name: org.name })
  res.json({ ok: true })
})
admin.post('/organizations/:id/plan', canAdmin('admin.subscriptions.manage'), async (req, res) => {
  const id = uuid(req.params.id), { planId, periods } = body(req, z.object({ planId: z.uuid(), periods: z.number().int().min(1).max(36).default(1) }))
  await db.$transaction((tx) => activatePlan(tx, id, planId, periods))
  await subscriptionChanged(id)
  await log(req, 'subscription.assigned', { type: 'organization', id, org: id }, { planId, periods })
  res.json({ ok: true })
})
admin.post('/organizations/:id/extend', canAdmin('admin.subscriptions.manage'), async (req, res) => {
  const id = uuid(req.params.id), { days } = body(req, z.object({ days: z.number().int().min(1).max(3660) }))
  const s = await db.subscription.findFirst({ where: { organizationId: id, status: 'ACTIVE', expiresAt: { not: null } }, orderBy: { startsAt: 'desc' } })
  if (!s?.expiresAt) throw conflict('This workspace has no plan with an end date. Assign a plan instead.')
  await db.subscription.update({ where: { id: s.id }, data: { expiresAt: new Date(Math.max(+s.expiresAt, Date.now()) + days * DAY), expiryNoticeAt: null } })
  await subscriptionChanged(id)
  await log(req, 'subscription.extended', { type: 'organization', id, org: id }, { days })
  res.json({ ok: true })
})
admin.put('/organizations/:id/limits', canAdmin('admin.subscriptions.manage'), async (req, res) => {
  const id = uuid(req.params.id)
  const custom = body(req, z.object({ limits: limitsSchema.partial(), features: z.partialRecord(z.enum(Object.keys(FEATURES) as [keyof typeof FEATURES]), z.boolean()) }))
  await db.organization.update({ where: { id }, data: { customLimits: custom } })
  await publish('fwai_events', { org: id, type: 'usage' })
  await log(req, 'limits.changed', { type: 'organization', id, org: id }, custom)
  res.json({ ok: true })
})
/** Read-only inbox access for support staff, only while the workspace allows it. Each look is audited and visible to the workspace. */
admin.get('/organizations/:id/support-conversations', canAdmin('admin.support_access.use'), async (req, res) => {
  const id = uuid(req.params.id)
  const grant = await db.supportAccessGrant.findFirst({ where: { organizationId: id, revokedAt: null, expiresAt: { gt: new Date() } } })
  if (!grant) throw forbidden('This workspace has not allowed support access. Ask the owner to allow it under Help & Support.')
  const conversationId = str(req.query.conversation)
  await log(req, 'support_access.viewed', { type: conversationId ? 'conversation' : 'organization', id: conversationId ?? id, org: id }, { grantId: grant.id })
  if (conversationId) {
    const items = await db.message.findMany({ where: { organizationId: id, conversationId: uuid(conversationId) }, orderBy: { createdAt: 'desc' }, take: 100, select: { id: true, direction: true, source: true, type: true, body: true, status: true, createdAt: true } })
    return void res.json({ items: items.reverse(), expiresAt: grant.expiresAt })
  }
  res.json({ items: await db.conversation.findMany({ where: { organizationId: id }, orderBy: { lastMessageAt: 'desc' }, take: 50, select: { id: true, status: true, lastMessageAt: true, contact: { select: { name: true, pushName: true } } } }), expiresAt: grant.expiresAt })
})

// ---- WhatsApp health ----
admin.get('/connections', canAdmin('admin.connections.view'), async (req, res) => {
  const [rows, total] = await Promise.all([db.whatsappAccount.findMany({ ...page(req), orderBy: { createdAt: 'desc' }, select: { id: true, label: true, provider: true, status: true, desired: true, lastConnectedAt: true, lastHeartbeatAt: true, lastError: true, reconnectAttempts: true, workerId: true, phoneNumber: true, organization: { select: { id: true, name: true } } } }), db.whatsappAccount.count()])
  res.json({ items: rows.map(({ phoneNumber, ...r }) => ({ ...r, phone: phoneNumber ? `…${phoneNumber.slice(-4)}` : null })), total })
})
/** Stops a number, for example after a report of abuse. Only the workspace can start it again. */
admin.post('/connections/:id/stop', canAdmin('admin.users.manage'), async (req, res) => {
  const a = await db.whatsappAccount.update({ where: { id: uuid(req.params.id) }, data: { desired: 'DISCONNECTED', lastError: 'Stopped by platform support' } })
  await publish('fwai_worker', { accountId: a.id })
  await log(req, 'whatsapp.stopped', { type: 'whatsapp', id: a.id, org: a.organizationId })
  res.json({ ok: true })
})

// ---- Plans, subscriptions and payments ----
admin.get('/plans', canAdmin('admin.plans.manage', 'admin.subscriptions.view', 'admin.payments.manage', 'admin.users.view'), async (_req, res) => {
  const plans = await db.subscriptionPlan.findMany({ orderBy: { sortOrder: 'asc' }, include: { _count: { select: { subscriptions: { where: { status: 'ACTIVE' } } } } } })
  res.json({ items: plans.map(({ _count, ...p }) => ({ ...p, subscribers: _count.subscriptions })) })
})
admin.post('/plans', canAdmin('admin.plans.manage'), async (req, res) => {
  const data = body(req, planSchema)
  const p = await db.subscriptionPlan.create({ data })
  await log(req, 'plan.created', { type: 'plan', id: p.id }, { name: p.name })
  res.status(201).json(p)
})
admin.put('/plans/:id', canAdmin('admin.plans.manage'), async (req, res) => {
  const id = uuid(req.params.id), data = body(req, planSchema)
  const old = await db.subscriptionPlan.findUnique({ where: { id } })
  if (!old) throw notFound('The plan')
  if (old.key === 'free' && (data.key !== 'free' || data.price !== 0 || !data.active)) throw conflict('The Free plan is where expired workspaces land. It has to stay free and active.')
  await db.subscriptionPlan.update({ where: { id }, data })
  await log(req, 'plan.updated', { type: 'plan', id }, { before: { price: Number(old.price), limits: old.limits }, after: { price: data.price, limits: data.limits } })
  res.json({ ok: true })
})
admin.delete('/plans/:id', canAdmin('admin.plans.manage'), async (req, res) => {
  const p = await db.subscriptionPlan.findUnique({ where: { id: uuid(req.params.id) }, include: { _count: { select: { subscriptions: true, payments: true } } } })
  if (!p) throw notFound('The plan')
  if (p.key === 'free') throw conflict('The Free plan cannot be deleted')
  if (p._count.subscriptions || p._count.payments) throw conflict('This plan has a billing history. Deactivate it instead.')
  await db.subscriptionPlan.delete({ where: { id: p.id } })
  await log(req, 'plan.deleted', { type: 'plan', id: p.id }, { name: p.name })
  res.json({ ok: true })
})
admin.get('/subscriptions', canAdmin('admin.subscriptions.view'), async (req, res) => {
  const status = str(req.query.status)
  const where: Prisma.SubscriptionWhereInput = ['ACTIVE', 'EXPIRED', 'CANCELED'].includes(status ?? '') ? { status: status as 'ACTIVE' } : {}
  const [items, total] = await Promise.all([db.subscription.findMany({ where, ...page(req), orderBy: { createdAt: 'desc' }, include: { plan: { select: { name: true, price: true, currency: true } }, organization: { select: { id: true, name: true } } } }), db.subscription.count({ where })])
  res.json({ items, total })
})
admin.get('/payments', canAdmin('admin.payments.view'), async (req, res) => {
  const status = str(req.query.status), q = str(req.query.q)
  const where: Prisma.PaymentWhereInput = { ...(['PENDING', 'APPROVED', 'REJECTED', 'FAILED'].includes(status ?? '') && { status: status as 'PENDING' }), ...(q && { OR: [{ reference: { contains: q, mode: 'insensitive' } }, { senderNumber: { contains: q } }, { organization: { name: { contains: q, mode: 'insensitive' } } }] }) }
  const [items, total] = await Promise.all([db.payment.findMany({ where, ...page(req), orderBy: { createdAt: 'desc' }, include: { plan: { select: { name: true } }, organization: { select: { id: true, name: true } }, invoice: { select: { id: true, number: true } } } }), db.payment.count({ where })])
  res.json({ items, total })
})
admin.post('/payments/:id/approve', canAdmin('admin.payments.manage'), async (req, res) => {
  const id = uuid(req.params.id), { note } = body(req, z.object({ note: z.string().trim().max(500).optional() }))
  const p = await db.payment.findUnique({ where: { id } })
  if (!p) throw notFound('The payment')
  if (p.provider === 'UDDOKTAPAY') throw conflict('Online payments are approved by the gateway check, not by hand. Record a manual payment if you must.')
  await approvePayment(id, { userId: req.auth.userId, note })
  await log(req, 'payment.approved', { type: 'payment', id, org: p.organizationId }, { amount: Number(p.amount), reference: p.reference })
  res.json({ ok: true })
})
admin.post('/payments/:id/reject', canAdmin('admin.payments.manage'), async (req, res) => {
  const id = uuid(req.params.id), { note } = body(req, z.object({ note: z.string().trim().min(3, 'Write a reason').max(500) }))
  await rejectPayment(id, req.auth.userId, note)
  await log(req, 'payment.rejected', { type: 'payment', id }, { note })
  res.json({ ok: true })
})
admin.post('/payments', canAdmin('admin.payments.manage'), async (req, res) => {
  const input = body(req, z.object({ organizationId: z.uuid(), planId: z.uuid(), periods: z.number().int().min(1).max(36).default(1), amount: z.number().min(0).max(10_000_000), method: z.string().trim().toLowerCase().min(2).max(40), reference: z.string().trim().toUpperCase().min(2).max(100), note: z.string().trim().max(500).optional() }))
  const plan = await db.subscriptionPlan.findUnique({ where: { id: input.planId } })
  if (!plan) throw notFound('The plan')
  try {
    const p = await db.payment.create({ data: { ...input, currency: plan.currency, provider: 'MANUAL' } })
    await approvePayment(p.id, { userId: req.auth.userId, note: input.note ?? 'Recorded by an administrator' })
    await log(req, 'payment.recorded', { type: 'payment', id: p.id, org: input.organizationId }, { amount: input.amount, reference: input.reference })
    res.status(201).json({ id: p.id })
  } catch (e) { if (isUniqueViolation(e)) throw conflict('A payment with this method and reference already exists'); throw e }
})
admin.get('/invoices/:id', canAdmin('admin.payments.view'), async (req, res) => {
  const inv = await db.invoice.findUnique({ where: { id: uuid(req.params.id) }, include: { payment: { select: { method: true, reference: true, createdAt: true } } } })
  if (!inv) throw notFound('The invoice')
  res.json(inv)
})

// ---- Monitoring ----
admin.get('/monitoring/ai', canAdmin('admin.monitoring.view'), async (req, res) => {
  const { from, to } = dateRange(req)
  const [byOutcome, top] = await Promise.all([
    db.aiUsageLog.groupBy({ by: ['outcome'], where: { createdAt: { gte: from, lt: to } }, _count: true, _avg: { latencyMs: true } }),
    db.$queryRaw<unknown[]>`SELECT o.id, o.name, count(*)::int AS requests, sum(l.input_tokens + l.output_tokens)::int AS tokens FROM ai_usage_logs l JOIN organizations o ON o.id = l.organization_id WHERE l.created_at >= ${from} AND l.created_at < ${to} GROUP BY o.id ORDER BY tokens DESC LIMIT 25`,
  ])
  res.json({ outcomes: byOutcome.map((o) => ({ outcome: o.outcome, count: o._count, latencyMs: Math.round(o._avg.latencyMs ?? 0) })), top })
})
admin.get('/monitoring/api', canAdmin('admin.monitoring.view'), async (req, res) => {
  const [items, total] = await Promise.all([db.apiLog.findMany({ ...page(req), orderBy: { createdAt: 'desc' }, omit: { ip: true } }), db.apiLog.count()])
  const names = await db.organization.findMany({ where: { id: { in: items.map((i) => i.organizationId) } }, select: { id: true, name: true } })
  res.json({ items: items.map((i) => ({ ...i, organization: names.find((n) => n.id === i.organizationId)?.name })), total })
})
/** Payloads can hold customer text, so they are left out. */
admin.get('/monitoring/webhooks', canAdmin('admin.monitoring.view'), async (req, res) => {
  const [items, total, summary] = await Promise.all([db.webhookDelivery.findMany({ ...page(req), orderBy: { createdAt: 'desc' }, omit: { payload: true } }), db.webhookDelivery.count(), db.webhookDelivery.groupBy({ by: ['status'], _count: true })])
  const names = await db.organization.findMany({ where: { id: { in: items.map((i) => i.organizationId) } }, select: { id: true, name: true } })
  res.json({ items: items.map((i) => ({ ...i, organization: names.find((n) => n.id === i.organizationId)?.name })), total, summary: summary.map((s) => ({ status: s.status, count: s._count })) })
})
admin.get('/monitoring/errors', canAdmin('admin.errors.view'), async (req, res) => {
  const [items, total] = await Promise.all([db.systemError.findMany({ ...page(req), orderBy: { createdAt: 'desc' } }), db.systemError.count()])
  res.json({ items, total })
})

// ---- White label ----
admin.get('/white-label', canAdmin('admin.whitelabel.manage'), async (req, res) => {
  const where: Prisma.WhiteLabelSettingsWhereInput = { OR: [{ customDomain: { not: null } }, { workspaceName: { not: null } }, { logoFileId: { not: null } }, { blocked: true }] }
  const [items, total] = await Promise.all([db.whiteLabelSettings.findMany({ where, ...page(req), include: { organization: { select: { id: true, name: true } } }, omit: { domainToken: true } }), db.whiteLabelSettings.count({ where })])
  res.json({ items, total })
})
admin.post('/white-label/:orgId', canAdmin('admin.whitelabel.manage'), async (req, res) => {
  const organizationId = uuid(req.params.orgId), { blocked } = body(req, z.object({ blocked: z.boolean() }))
  await db.whiteLabelSettings.update({ where: { organizationId }, data: { blocked } })
  await log(req, blocked ? 'whitelabel.blocked' : 'whitelabel.allowed', { type: 'organization', id: organizationId, org: organizationId })
  res.json({ ok: true })
})

// ---- Tickets ----
admin.get('/tickets', canAdmin('admin.tickets.view'), async (req, res) => {
  const status = str(req.query.status)
  const where: Prisma.SupportTicketWhereInput = { ...(['OPEN', 'PENDING', 'RESOLVED', 'CLOSED'].includes(status ?? '') && { status: status as 'OPEN' }), ...(req.query.assigned === 'me' && { assignedToId: req.auth.userId }) }
  const [items, total] = await Promise.all([db.supportTicket.findMany({ where, ...page(req), orderBy: [{ updatedAt: 'desc' }], include: { organization: { select: { id: true, name: true } } } }), db.supportTicket.count({ where })])
  res.json({ items, total })
})
admin.get('/tickets/:id', canAdmin('admin.tickets.view'), async (req, res) => {
  const [t, staff] = await Promise.all([
    db.supportTicket.findUnique({ where: { id: uuid(req.params.id) }, include: { organization: { select: { id: true, name: true } }, messages: { orderBy: { createdAt: 'asc' } } } }),
    db.user.findMany({ where: { platformRole: { permissions: { some: { permissionKey: 'admin.tickets.manage' } } } }, select: { id: true, email: true, profile: { select: { fullName: true } } } }),
  ])
  if (!t) throw notFound('The ticket')
  res.json({ ...t, staff: staff.map((s) => ({ id: s.id, name: s.profile?.fullName || s.email })) })
})
admin.get('/tickets/:id/files/:fileId', canAdmin('admin.tickets.view'), async (req, res) => {
  const m = await db.ticketMessage.findFirst({ where: { ticketId: uuid(req.params.id), fileId: uuid(req.params.fileId) } })
  const f = m && (await db.file.findUnique({ where: { id: m.fileId! } }))
  if (!f) throw notFound('The file')
  res.type(f.mime).send(Buffer.from(f.data))
})
admin.post('/tickets/:id/messages', canAdmin('admin.tickets.manage'), async (req, res) => {
  const id = uuid(req.params.id), { body: text } = body(req, ticketReplySchema)
  const t = await db.supportTicket.findUnique({ where: { id } })
  if (!t) throw notFound('The ticket')
  await db.ticketMessage.create({ data: { organizationId: t.organizationId, ticketId: id, authorId: req.auth.userId, authorName: req.auth.name, isStaff: true, body: text } })
  await db.supportTicket.update({ where: { id }, data: { status: 'PENDING', assignedToId: t.assignedToId ?? req.auth.userId } })
  await notifyOrg(t.organizationId, { type: 'ticket.reply', title: `Reply to ticket #${t.number}`, body: t.subject, link: `/app/support/${t.id}`, userId: t.createdById })
  await log(req, 'ticket.replied', { type: 'ticket', id, org: t.organizationId })
  res.status(201).json({ ok: true })
})
admin.patch('/tickets/:id', canAdmin('admin.tickets.manage'), async (req, res) => {
  const id = uuid(req.params.id), data = body(req, z.object({ status: z.enum(['OPEN', 'PENDING', 'RESOLVED', 'CLOSED']), assignedToId: z.uuid().nullable(), priority: z.enum(['LOW', 'NORMAL', 'HIGH']) }).partial())
  if (data.assignedToId && !(await db.user.findFirst({ where: { id: data.assignedToId, platformRole: { permissions: { some: { permissionKey: 'admin.tickets.manage' } } } } }))) throw badRequest('This person does not handle tickets')
  const t = await db.supportTicket.update({ where: { id }, data })
  await log(req, 'ticket.updated', { type: 'ticket', id, org: t.organizationId }, data)
  res.json({ ok: true })
})

// ---- Announcements, audit log and settings ----
admin.get('/announcements', canAdmin('admin.announcements.manage'), async (_req, res) => { res.json({ items: await db.announcement.findMany({ orderBy: { createdAt: 'desc' }, take: 100 }) }) })
admin.post('/announcements', canAdmin('admin.announcements.manage'), async (req, res) => {
  const a = await db.announcement.create({ data: body(req, announcementSchema) })
  if (a.active) await db.$executeRaw`INSERT INTO notifications (organization_id, user_id, type, title, body, link) SELECT m.organization_id, m.user_id, 'announcement', ${a.title}, ${a.body}, '/app/notifications' FROM organization_members m`
  await log(req, 'announcement.created', { type: 'announcement', id: a.id }, { title: a.title })
  res.status(201).json(a)
})
admin.patch('/announcements/:id', canAdmin('admin.announcements.manage'), async (req, res) => {
  await db.announcement.update({ where: { id: uuid(req.params.id) }, data: body(req, z.object({ active: z.boolean() })) })
  await log(req, 'announcement.updated', { type: 'announcement', id: String(req.params.id) })
  res.json({ ok: true })
})
admin.delete('/announcements/:id', canAdmin('admin.announcements.manage'), async (req, res) => {
  await db.announcement.delete({ where: { id: uuid(req.params.id) } })
  await log(req, 'announcement.deleted', { type: 'announcement', id: String(req.params.id) })
  res.json({ ok: true })
})
admin.get('/activity', canAdmin('admin.audit.view'), async (req, res) => {
  const q = str(req.query.q)
  const where: Prisma.ActivityLogWhereInput = { ...(req.query.scope === 'admin' && { action: { startsWith: 'admin.' } }), ...(q && { OR: [{ action: { contains: q } }, { actorName: { contains: q, mode: 'insensitive' } }] }) }
  const [items, total] = await Promise.all([db.activityLog.findMany({ where, ...page(req), orderBy: { createdAt: 'desc' } }), db.activityLog.count({ where })])
  res.json({ items, total })
})
admin.get('/settings', canAdmin('admin.settings.manage'), async (_req, res) => {
  res.json({ settings: await getSystemSettings(), secrets: await secretStatus(), environment: { auth: env.AUTH_PROVIDER, ai: env.AI_PROVIDER, whatsapp: env.WHATSAPP_PROVIDER, defaultModel: env.GEMINI_MODEL, gatewayUrl: !!env.UDDOKTAPAY_BASE_URL, email: !!env.SMTP_URL } })
})
admin.patch('/settings', canAdmin('admin.settings.manage'), async (req, res) => {
  const patch = body(req, systemSettingsSchema)
  const settings = await updateSystemSettings(patch)
  await log(req, 'settings.changed', undefined, patch)
  res.json({ settings })
})
admin.put('/settings/secrets/:name', canAdmin('admin.settings.manage'), async (req, res) => {
  const name = z.enum(['GEMINI_API_KEY', 'UDDOKTAPAY_API_KEY']).safeParse(req.params.name)
  if (!name.success) throw notFound()
  // Payment credentials decide which payments count as real, so only a Super Admin may change them.
  if (name.data === 'UDDOKTAPAY_API_KEY' && !isSuper(req)) throw forbidden('Only a Super Admin can change payment credentials')
  const { value } = body(req, z.object({ value: z.string().trim().min(8).max(400).nullable() }))
  await setSecret(name.data, value)
  await log(req, value ? 'secret.changed' : 'secret.removed', { type: 'secret', id: name.data })
  res.json({ ok: true })
})

// ---- Administrators and their roles ----
admin.get('/roles', canAdmin('admin.roles.manage'), async (_req, res) => {
  const [roles, admins] = await Promise.all([db.role.findMany({ where: { scope: 'PLATFORM' }, include: { permissions: true }, orderBy: { name: 'asc' } }), db.user.findMany({ where: { platformRoleId: { not: null } }, select: userFields })])
  res.json({ roles: roles.map((r) => ({ id: r.id, key: r.key, name: r.name, description: r.description, locked: r.locked, permissions: r.permissions.map((p) => p.permissionKey) })), admins, catalog: PLATFORM_PERMISSIONS })
})
const roleInput = z.object({ name: z.string().trim().min(2).max(40), description: z.string().trim().max(200).default(''), permissions: z.array(z.enum(Object.keys(PLATFORM_PERMISSIONS) as [keyof typeof PLATFORM_PERMISSIONS])) })
const within = (req: Request, perms: string[]) => { if (!isSuper(req) && perms.some((p) => !req.auth.platformPermissions.has(p as never))) throw forbidden('You can only give permissions that you have') }
admin.post('/roles', canAdmin('admin.roles.manage'), async (req, res) => {
  const { permissions, ...input } = body(req, roleInput)
  within(req, permissions)
  const r = await db.role.create({ data: { ...input, scope: 'PLATFORM', key: `custom-${randomBytes(4).toString('hex')}`, permissions: { createMany: { data: permissions.map((permissionKey) => ({ permissionKey })) } } } })
  await log(req, 'role.created', { type: 'role', id: r.id }, { name: input.name, permissions })
  res.status(201).json({ id: r.id })
})
admin.put('/roles/:id', canAdmin('admin.roles.manage'), async (req, res) => {
  const id = uuid(req.params.id), { permissions, ...input } = body(req, roleInput)
  const old = await db.role.findFirst({ where: { id, scope: 'PLATFORM' }, include: { permissions: true } })
  if (!old) throw notFound('The role')
  if (old.locked) throw conflict('The Super Admin role cannot be changed')
  within(req, [...permissions, ...old.permissions.map((p) => p.permissionKey)])
  await db.$transaction([db.role.update({ where: { id }, data: input }), db.rolePermission.deleteMany({ where: { roleId: id } }), db.rolePermission.createMany({ data: permissions.map((permissionKey) => ({ roleId: id, permissionKey })) })])
  await log(req, 'role.updated', { type: 'role', id }, { permissions })
  res.json({ ok: true })
})
admin.delete('/roles/:id', canAdmin('admin.roles.manage'), async (req, res) => {
  const r = await db.role.findFirst({ where: { id: uuid(req.params.id), scope: 'PLATFORM' }, include: { permissions: true, _count: { select: { users: true } } } })
  if (!r) throw notFound('The role')
  if (!r.key.startsWith('custom-')) throw conflict('Built-in roles cannot be deleted')
  within(req, r.permissions.map((p) => p.permissionKey))
  if (r._count.users) throw conflict('Remove this role from its people first')
  await db.role.delete({ where: { id: r.id } })
  await log(req, 'role.deleted', { type: 'role', id: r.id })
  res.json({ ok: true })
})
admin.post('/admins', canAdmin('admin.roles.manage'), async (req, res) => {
  const input = body(req, z.object({ email, roleId: z.uuid().nullable() }))
  const [u, role] = await Promise.all([db.user.findUnique({ where: { email: input.email }, include: { platformRole: { include: { permissions: true } } } }), input.roleId ? db.role.findFirst({ where: { id: input.roleId, scope: 'PLATFORM' }, include: { permissions: true } }) : null])
  if (!u?.emailVerifiedAt) throw notFound('A verified user with this email')
  if (input.roleId && !role) throw notFound('The role')
  if (u.id === req.auth.userId) throw conflict('You cannot change your own role')
  if ((role?.key === 'super_admin' || u.platformRole?.key === 'super_admin') && !isSuper(req)) throw forbidden('Only a Super Admin can give or remove the Super Admin role')
  within(req, [...(role?.permissions ?? []), ...(u.platformRole?.permissions ?? [])].map((p) => p.permissionKey))
  await db.user.update({ where: { id: u.id }, data: { platformRoleId: role?.id ?? null } })
  await log(req, role ? 'admin.role_given' : 'admin.role_removed', { type: 'user', id: u.id }, { role: role?.name ?? null })
  res.json({ ok: true })
})
