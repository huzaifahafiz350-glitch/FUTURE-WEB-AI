import { env } from '@fwai/config'
import { AppError, consume, getEntitlements, getSystemSettings, notFound, queueReply, recordError, sha256, usageSummary, validGatewayWebhook, verifyGatewayPayment } from '@fwai/core'
import { db, tenantDb } from '@fwai/database'
import { contactSchema, faqSchema, knowledgeSchema, type ApiScope } from '@fwai/shared'
import { Router, type RequestHandler } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { body, page, uuid } from '../http.ts'

/** Open to everyone: landing page data and workspace branding. */
export const open = Router()
open.use(rateLimit({ windowMs: 60_000, limit: 240, keyGenerator: (r) => r.clientIp, standardHeaders: true, legacyHeaders: false }))
open.get('/config', async (_req, res) => {
  const [s, plans, announcements] = await Promise.all([
    getSystemSettings(), db.subscriptionPlan.findMany({ where: { active: true, public: true }, orderBy: { sortOrder: 'asc' }, omit: { createdAt: true } }),
    db.announcement.findMany({ where: { active: true, OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }] }, orderBy: { createdAt: 'desc' }, take: 1 }),
  ])
  res.json({ registrationsEnabled: s.registrationsEnabled, maintenanceMode: s.maintenanceMode, maintenanceMessage: s.maintenanceMessage, supportEmail: s.supportEmail, supportWhatsapp: s.supportWhatsapp, plans, announcements, testMode: { auth: env.AUTH_PROVIDER === 'local', whatsapp: env.WHATSAPP_PROVIDER === 'mock', ai: env.AI_PROVIDER === 'mock' } })
})
/** Only the visual settings, and only when the plan allows them. No ids, limits or internal settings. */
open.get('/branding', async (req, res) => {
  const host = String(req.query.host ?? '').toLowerCase().slice(0, 253), slug = String(req.query.workspace ?? '').slice(0, 60)
  const s = await db.whiteLabelSettings.findFirst({ where: slug ? { organization: { slug } } : { customDomain: host || '-', domainVerifiedAt: { not: null } }, include: { organization: { select: { name: true, status: true } } } })
  if (!s || s.blocked || s.organization.status !== 'ACTIVE' || !(await getEntitlements(s.organizationId)).features.whiteLabel) return void res.json({ branding: null })
  // Nothing set yet: keep the normal look.
  if (!s.workspaceName && !s.primaryColor && !s.logoFileId && !s.faviconFileId && !s.loginHeadline && !s.loginText && !s.supportEmail) return void res.json({ branding: null })
  const file = (id: string | null) => (id ? `/api/public/files/${id}` : null)
  res.json({ branding: { name: s.workspaceName ?? s.organization.name, primaryColor: s.primaryColor, loginHeadline: s.loginHeadline, loginText: s.loginText, supportEmail: s.supportEmail, logo: file(s.logoFileId), favicon: file(s.faviconFileId) } })
})
open.get('/files/:id', async (req, res) => {
  const f = await db.file.findFirst({ where: { id: uuid(req.params.id), isPublic: true } })
  if (!f) throw notFound('The file')
  res.type(f.mime).set('cache-control', 'public, max-age=86400').send(Buffer.from(f.data))
})

/** Called by UddoktaPay. The header proves who calls; the amount and status are then read back from the gateway. */
export const gatewayWebhook: RequestHandler = async (req, res) => {
  if (!(await validGatewayWebhook(req.get('rt-uddoktapay-api-key')))) throw new AppError(401, 'unauthorized', 'Unknown sender')
  const { invoice_id } = body(req, z.object({ invoice_id: z.string().min(1).max(200) }))
  res.json({ status: await verifyGatewayPayment(invoice_id) })
}

// ---- Public API, used with an API key ----
export const v1 = Router()
/** Per API instance. Behind several instances the effective limit is the limit times their number. */
const buckets = new Map<string, { start: number; n: number }>()
setInterval(() => { for (const [k, b] of buckets) if (Date.now() - b.start > 60_000) buckets.delete(k) }, 60_000).unref()

v1.use(rateLimit({ windowMs: 60_000, limit: 600, keyGenerator: (r) => r.clientIp, standardHeaders: false, legacyHeaders: false }), async (req, res, next) => {
  const raw = /^Bearer (fwai_live_[\w-]{20,80})$/.exec(req.get('authorization') ?? '')?.[1]
  const key = raw && (await db.apiKey.findUnique({ where: { keyHash: sha256(raw) } }))
  if (!key || key.revokedAt || (key.expiresAt && key.expiresAt < new Date())) throw new AppError(401, 'invalid_key', 'The API key is missing, revoked or expired')
  const started = Date.now()
  res.on('finish', () => {
    db.apiLog.create({ data: { organizationId: key.organizationId, apiKeyId: key.id, method: req.method, path: req.baseUrl + req.path, status: res.statusCode, durationMs: Date.now() - started, ip: req.clientIp } }).catch((e) => recordError('api_log', e))
  })
  const b = buckets.get(key.id)
  const live = b && Date.now() - b.start < 60_000 ? b : { start: Date.now(), n: 0 }
  live.n++
  buckets.set(key.id, live)
  res.set({ 'x-ratelimit-limit': String(key.rateLimitPerMin), 'x-ratelimit-remaining': String(Math.max(0, key.rateLimitPerMin - live.n)) })
  if (live.n > key.rateLimitPerMin) { res.set('retry-after', String(Math.ceil((live.start + 60_000 - Date.now()) / 1000))); throw new AppError(429, 'rate_limited', 'Too many requests for this key') }
  const e = await getEntitlements(key.organizationId)
  if (e.status !== 'ACTIVE') throw new AppError(403, 'workspace_suspended', 'This workspace is suspended')
  if (!e.features.api) throw new AppError(402, 'plan_feature', `The ${e.plan.name} plan does not include API access`)
  if (!(await consume(key.organizationId, 'API_REQUESTS', 1, { limit: e.limits.API_REQUESTS }))) throw new AppError(429, 'plan_limit', 'The monthly API limit of the plan is used up')
  if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > 60_000) await db.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } })
  req.apiKey = key
  req.org = { id: key.organizationId, role: 'api', roleId: '', permissions: new Set(), db: tenantDb(key.organizationId) }
  next()
})
const scope = (s: ApiScope): RequestHandler => (req, _res, next) => { if (!req.apiKey.scopes.includes(s)) throw new AppError(403, 'missing_scope', `This key needs the ${s} permission`); next() }

const convFields = { id: true, status: true, aiPaused: true, tags: true, unreadCount: true, lastMessageAt: true, createdAt: true, contact: { select: { id: true, name: true, pushName: true, phone: true } } } as const
v1.get('/conversations', scope('conversations:read'), async (req, res) => {
  const [data, total] = await Promise.all([req.org.db.conversation.findMany({ ...page(req), select: convFields, orderBy: { lastMessageAt: 'desc' } }), req.org.db.conversation.count()])
  res.json({ data, total })
})
v1.get('/conversations/:id/messages', scope('messages:read'), async (req, res) => {
  const data = await req.org.db.message.findMany({ where: { conversationId: uuid(req.params.id) }, ...page(req), select: { id: true, direction: true, source: true, type: true, body: true, status: true, createdAt: true }, orderBy: { createdAt: 'desc' } })
  res.json({ data })
})
v1.post('/conversations/:id/messages', scope('messages:send'), async (req, res) => {
  const { text } = body(req, z.object({ text: z.string().trim().min(1).max(4000) }))
  const c = await req.org.db.conversation.findUnique({ where: { id: uuid(req.params.id) } })
  if (!c) throw notFound('The conversation')
  // Replies only. Customers who have been silent for a day cannot be messaged through the API.
  if (!c.lastIncomingAt || Date.now() - c.lastIncomingAt.getTime() > 86_400_000) throw new AppError(409, 'window_closed', 'The API can reply within 24 hours of the last customer message')
  const m = await queueReply(c, { text, source: 'AUTOMATION' })
  res.status(202).json({ data: { id: m.id, status: m.status } })
})
v1.get('/contacts', scope('contacts:read'), async (req, res) => {
  const [data, total] = await Promise.all([req.org.db.contact.findMany({ ...page(req), select: { id: true, name: true, pushName: true, phone: true, email: true, tags: true, createdAt: true }, orderBy: { createdAt: 'desc' } }), req.org.db.contact.count()])
  res.json({ data, total })
})
v1.patch('/contacts/:id', scope('contacts:write'), async (req, res) => {
  res.json({ data: await req.org.db.contact.update({ where: { id: uuid(req.params.id) }, data: body(req, contactSchema), select: { id: true, name: true, email: true, tags: true } }) })
})
v1.get('/knowledge', scope('knowledge:read'), async (req, res) => {
  const [knowledge, faqs] = await Promise.all([req.org.db.knowledgeEntry.findMany({ ...page(req), select: { id: true, category: true, title: true, content: true, enabled: true } }), req.org.db.faqEntry.findMany({ ...page(req), select: { id: true, question: true, answer: true, keywords: true, enabled: true } })])
  res.json({ data: { knowledge, faqs } })
})
v1.post('/knowledge', scope('knowledge:write'), async (req, res) => {
  const e = await req.org.db.knowledgeEntry.create({ data: { ...body(req, knowledgeSchema), organizationId: req.org.id }, select: { id: true } })
  await req.org.db.organization.update({ where: { id: req.org.id }, data: { knowledgeVersion: { increment: 1 } }, select: { id: true } })
  res.status(201).json({ data: e })
})
v1.post('/faqs', scope('knowledge:write'), async (req, res) => {
  const e = await req.org.db.faqEntry.create({ data: { ...body(req, faqSchema), organizationId: req.org.id }, select: { id: true } })
  await req.org.db.organization.update({ where: { id: req.org.id }, data: { knowledgeVersion: { increment: 1 } }, select: { id: true } })
  res.status(201).json({ data: e })
})
v1.get('/usage', scope('usage:read'), async (req, res) => {
  const u = await usageSummary(req.org.id)
  res.json({ data: { plan: u.entitlements.plan.key, metrics: u.metrics } })
})
