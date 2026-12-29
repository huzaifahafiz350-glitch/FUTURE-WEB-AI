import { env } from '@fwai/config'
import { AppError, assertSeat, audit, conflict, emitWebhook, forbidden, getEntitlements, notFound, publish, queueReply } from '@fwai/core'
import { db, withTenant, type Prisma } from '@fwai/database'
import { contactSchema, tag, toCsv } from '@fwai/shared'
import { Router, type Request } from 'express'
import QRCode from 'qrcode'
import { z } from 'zod'
import { body, can, feature, page, sendCsv, str, uuid } from '../http.ts'

export const messaging = Router()

// ---- WhatsApp connections ----
const accountFields = { id: true, label: true, provider: true, phoneNumber: true, displayName: true, status: true, desired: true, lastConnectedAt: true, lastDisconnectedAt: true, lastHeartbeatAt: true, lastError: true, reconnectAttempts: true, createdAt: true } satisfies Prisma.WhatsappAccountSelect
messaging.get('/connections', can('connections.view'), async (req, res) => {
  const [items, e] = await Promise.all([req.org.db.whatsappAccount.findMany({ select: accountFields, orderBy: { createdAt: 'asc' } }), getEntitlements(req.org.id)])
  // A connection is healthy when its worker has reported in during the last 90 seconds.
  const health = (a: (typeof items)[number]) => (a.status !== 'CONNECTED' ? 'offline' : a.lastHeartbeatAt && Date.now() - a.lastHeartbeatAt.getTime() < 90_000 ? 'healthy' : 'stale')
  res.json({ items: items.map((a) => ({ ...a, health: health(a) })), limit: e.limits.WHATSAPP_CONNECTIONS, mock: env.WHATSAPP_PROVIDER === 'mock' })
})
messaging.post('/connections', can('connections.manage'), async (req, res) => {
  const input = body(req, z.object({ label: z.string().trim().min(1, 'Name this number').max(60), acceptRisk: z.literal(true, 'Confirm that you have read the warning') }))
  const account = await withTenant(req.org.id, async (tx) => {
    await assertSeat(tx, req.org.id, 'WHATSAPP_CONNECTIONS')
    return tx.whatsappAccount.create({ data: { organizationId: req.org.id, label: input.label, provider: env.WHATSAPP_PROVIDER === 'mock' ? 'MOCK' : 'BAILEYS', desired: 'CONNECTED', status: 'CONNECTING' }, select: accountFields })
  })
  await publish('fwai_worker', { accountId: account.id })
  await audit({ organizationId: req.org.id, actorId: req.auth.userId, actorName: req.auth.name, action: 'whatsapp.added', targetType: 'whatsapp', targetId: account.id, metadata: { acceptedRiskWarning: true } })
  res.status(201).json(account)
})
/** The QR code signs a phone in, so only people who manage connections get it. */
messaging.get('/connections/:id/qr', can('connections.manage'), async (req, res) => {
  const a = await req.org.db.whatsappAccount.findUnique({ where: { id: uuid(req.params.id) } })
  if (!a) throw notFound('The connection')
  const live = a.status === 'QR' && a.qr && a.qrExpiresAt && a.qrExpiresAt > new Date()
  res.set('cache-control', 'no-store').json({ status: a.status, image: live ? await QRCode.toDataURL(a.qr!, { margin: 1, width: 320 }) : null, expiresAt: live ? a.qrExpiresAt : null })
})
messaging.post('/connections/:id/:action', can('connections.manage'), async (req, res, next) => {
  const desired = ({ connect: 'CONNECTED', disconnect: 'DISCONNECTED', logout: 'LOGGED_OUT' } as const)[String(req.params.action) as 'connect']
  if (!desired) return next()
  const id = uuid(req.params.id)
  const n = await req.org.db.whatsappAccount.updateMany({ where: { id }, data: { desired, reconnectAttempts: 0, lastError: null, ...(desired === 'CONNECTED' && { status: 'CONNECTING' }) } })
  if (!n.count) throw notFound('The connection')
  await publish('fwai_worker', { accountId: id })
  await audit({ organizationId: req.org.id, actorId: req.auth.userId, actorName: req.auth.name, action: `whatsapp.${req.params.action}`, targetType: 'whatsapp', targetId: id })
  res.json({ ok: true })
})
messaging.patch('/connections/:id', can('connections.manage'), async (req, res) => {
  await req.org.db.whatsappAccount.update({ where: { id: uuid(req.params.id) }, data: body(req, z.object({ label: z.string().trim().min(1).max(60) })), select: { id: true } })
  res.json({ ok: true })
})
messaging.delete('/connections/:id', can('connections.manage'), async (req, res) => {
  const id = uuid(req.params.id)
  const a = await req.org.db.whatsappAccount.findUnique({ where: { id } })
  if (!a) throw notFound('The connection')
  if (a.workerId && a.leaseExpiresAt && a.leaseExpiresAt > new Date() && a.desired !== 'LOGGED_OUT') throw conflict('Unlink this number first, so that it also disappears from the phone')
  await req.org.db.whatsappAccount.delete({ where: { id } })
  await audit({ organizationId: req.org.id, actorId: req.auth.userId, actorName: req.auth.name, action: 'whatsapp.deleted', targetType: 'whatsapp', targetId: id })
  res.json({ ok: true })
})
/** Test mode only: pretends that a customer wrote to a simulated number. */
messaging.post('/connections/:id/simulate', can('connections.manage'), async (req, res) => {
  if (env.WHATSAPP_PROVIDER !== 'mock') throw forbidden('Only available in test mode')
  const input = body(req, z.object({ action: z.enum(['scan', 'message']), phone: z.string().regex(/^\d{8,15}$/).default('8801700000001'), name: z.string().max(60).default('Test customer'), text: z.string().max(2000).default('') }))
  const a = await req.org.db.whatsappAccount.findUnique({ where: { id: uuid(req.params.id) } })
  if (a?.provider !== 'MOCK') throw notFound('The connection')
  await db.$queryRaw`SELECT pg_notify('fwai_mock', ${JSON.stringify({ accountId: a.id, ...input })})::text`
  res.json({ ok: true })
})

// ---- Inbox ----
const convInclude = { contact: { select: { id: true, name: true, pushName: true, phone: true, email: true, notes: true, tags: true, language: true, createdAt: true } }, account: { select: { id: true, label: true, phoneNumber: true, status: true } } } as const
function convFilter(req: Request): Prisma.ConversationWhereInput {
  const q = str(req.query.q), status = str(req.query.status), assigned = str(req.query.assigned)
  return {
    ...(status === 'unread' ? { unreadCount: { gt: 0 } } : ['OPEN', 'PENDING', 'RESOLVED'].includes(status ?? '') ? { status: status as 'OPEN' } : {}),
    ...(assigned === 'me' ? { assignedToId: req.auth.userId } : assigned === 'none' ? { assignedToId: null } : assigned ? { assignedToId: uuid(assigned) } : {}),
    ...(str(req.query.tag) && { tags: { has: str(req.query.tag)! } }), ...(str(req.query.account) && { accountId: uuid(req.query.account) }),
    ...(q && { OR: [{ contact: { name: { contains: q, mode: 'insensitive' } } }, { contact: { pushName: { contains: q, mode: 'insensitive' } } }, { contact: { phone: { contains: q.replace(/^[+0]+/, '') || q } } }, { messages: { some: { body: { contains: q, mode: 'insensitive' } } } }] }),
  }
}
messaging.get('/conversations', can('inbox.view'), async (req, res) => {
  const where = convFilter(req), p = page(req)
  const [items, total] = await Promise.all([req.org.db.conversation.findMany({ where, ...p, include: convInclude, orderBy: { lastMessageAt: 'desc' } }), req.org.db.conversation.count({ where })])
  res.json({ items, total })
})
messaging.get('/history', can('inbox.view'), feature('history'), async (req, res) => {
  const where: Prisma.ConversationWhereInput = { ...convFilter(req) }
  const from = str(req.query.from), to = str(req.query.to)
  if (from || to) where.lastMessageAt = { ...(from && { gte: new Date(from) }), ...(to && { lt: new Date(new Date(to).getTime() + 86_400_000) }) }
  const [items, total] = await Promise.all([req.org.db.conversation.findMany({ where, ...page(req), include: { ...convInclude, _count: { select: { messages: true } } }, orderBy: { lastMessageAt: 'desc' } }), req.org.db.conversation.count({ where })])
  res.json({ items, total })
})
const loadConv = async (req: Request) => {
  const c = await req.org.db.conversation.findUnique({ where: { id: uuid(req.params.id) }, include: convInclude })
  if (!c) throw notFound('The conversation')
  return c
}
messaging.get('/conversations/:id', can('inbox.view'), async (req, res) => {
  const c = await loadConv(req)
  const notes = await req.org.db.conversationNote.findMany({ where: { conversationId: c.id }, orderBy: { createdAt: 'desc' }, take: 50 })
  res.json({ ...c, notes })
})
messaging.get('/conversations/:id/messages', can('inbox.view'), async (req, res) => {
  const c = await loadConv(req)
  const before = str(req.query.before) ? new Date(String(req.query.before)) : undefined
  const rows = await req.org.db.message.findMany({ where: { conversationId: c.id, ...(before && !Number.isNaN(+before) && { createdAt: { lt: before } }) }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 51 })
  res.json({ items: rows.slice(0, 50).reverse(), more: rows.length > 50 })
})
messaging.get('/conversations/:id/export', can('inbox.view'), feature('history'), async (req, res) => {
  const c = await loadConv(req)
  const rows = await req.org.db.message.findMany({ where: { conversationId: c.id }, orderBy: { createdAt: 'asc' }, take: 20_000 })
  sendCsv(res, `conversation-${c.id.slice(0, 8)}`, toCsv(rows.map((m) => ({ time: m.createdAt, direction: m.direction, source: m.source, status: m.status, text: m.body || `[${m.type}]` })), ['time', 'direction', 'source', 'status', 'text']))
})
messaging.post('/conversations/:id/messages', can('inbox.reply'), async (req, res) => {
  const { text } = body(req, z.object({ text: z.string().trim().min(1, 'Write a message').max(4000) }))
  const c = await loadConv(req)
  if (c.account.status !== 'CONNECTED') throw new AppError(409, 'not_connected', 'This WhatsApp number is not connected. Connect it and try again.')
  const settings = await req.org.db.aiSettings.findUnique({ where: { organizationId: req.org.id } })
  const lastIn = await req.org.db.message.findFirst({ where: { conversationId: c.id }, orderBy: { createdAt: 'desc' } })
  const m = await queueReply(c, { text, source: 'HUMAN', sentById: req.auth.userId, inReplyTo: lastIn?.direction === 'IN' ? lastIn.createdAt : undefined })
  await req.org.db.conversation.update({ where: { id: c.id }, data: { unreadCount: 0, ...(settings?.pauseOnHumanReply && { aiPaused: true }), ...(c.status !== 'OPEN' && { status: 'OPEN', resolvedAt: null }), ...(!c.assignedToId && { assignedToId: req.auth.userId }) } })
  res.status(201).json(m)
})
messaging.post('/conversations/:id/messages/:messageId/retry', can('inbox.reply'), async (req, res) => {
  const c = await loadConv(req)
  const n = await req.org.db.message.updateMany({ where: { id: uuid(req.params.messageId), conversationId: c.id, status: 'FAILED', direction: 'OUT' }, data: { status: 'QUEUED', error: null, claimedAt: null } })
  if (!n.count) throw conflict('Only a failed message can be sent again')
  await publish('fwai_worker', { accountId: c.accountId })
  res.json({ ok: true })
})
messaging.patch('/conversations/:id', can('inbox.reply'), async (req, res) => {
  const input = body(req, z.object({ status: z.enum(['OPEN', 'PENDING', 'RESOLVED']), aiPaused: z.boolean(), tags: z.array(tag).max(20), assignedToId: z.uuid().nullable(), read: z.literal(true) }).partial())
  const c = await loadConv(req)
  const { read, ...data } = input
  if (data.assignedToId !== undefined) {
    if (!req.org.permissions.has('inbox.assign') && data.assignedToId !== req.auth.userId) throw forbidden('You can only assign a conversation to yourself')
    if (data.assignedToId && !(await req.org.db.organizationMember.findFirst({ where: { userId: data.assignedToId } }))) throw notFound('The team member')
  }
  await req.org.db.conversation.update({
    where: { id: c.id },
    data: {
      ...data, ...(read && { unreadCount: 0 }), ...(data.tags && { tags: [...new Set(data.tags)] }), ...(data.status === 'RESOLVED' && { resolvedAt: new Date(), unreadCount: 0 }),
      // Giving the chat back to the assistant also ends the handover.
      ...(data.aiPaused === false && { handoverAt: null, handoverReason: null, ...(c.status === 'PENDING' && !data.status && { status: 'OPEN' }) }),
    },
  })
  if (data.status === 'RESOLVED' && c.status !== 'RESOLVED') await emitWebhook(req.org.id, 'conversation.resolved', { conversationId: c.id })
  if (data.status || data.aiPaused !== undefined || data.assignedToId !== undefined) await audit({ organizationId: req.org.id, actorId: req.auth.userId, actorName: req.auth.name, action: 'conversation.updated', targetType: 'conversation', targetId: c.id, metadata: { status: data.status, aiPaused: data.aiPaused, assignedToId: data.assignedToId } })
  await publish('fwai_events', { org: req.org.id, type: 'conversation', id: c.id })
  res.json({ ok: true })
})
messaging.post('/conversations/:id/notes', can('inbox.reply'), async (req, res) => {
  const { text } = body(req, z.object({ text: z.string().trim().min(1).max(2000) }))
  const c = await loadConv(req)
  await req.org.db.conversationNote.create({ data: { organizationId: req.org.id, conversationId: c.id, authorId: req.auth.userId, body: text } })
  await publish('fwai_events', { org: req.org.id, type: 'conversation', id: c.id })
  res.status(201).json({ ok: true })
})

// ---- Contacts ----
messaging.get('/contacts', can('contacts.view'), async (req, res) => {
  const q = str(req.query.q)
  const where: Prisma.ContactWhereInput = { ...(str(req.query.tag) && { tags: { has: str(req.query.tag)! } }), ...(q && { OR: [{ name: { contains: q, mode: 'insensitive' } }, { pushName: { contains: q, mode: 'insensitive' } }, { phone: { contains: q.replace(/^[+0]+/, '') || q } }, { email: { contains: q, mode: 'insensitive' } }] }) }
  const [items, total] = await Promise.all([req.org.db.contact.findMany({ where, ...page(req), orderBy: { createdAt: 'desc' }, include: { conversations: { select: { id: true, lastMessageAt: true }, orderBy: { lastMessageAt: 'desc' }, take: 1 } } }), req.org.db.contact.count({ where })])
  res.json({ items, total })
})
messaging.patch('/contacts/:id', can('contacts.manage'), async (req, res) => {
  await req.org.db.contact.update({ where: { id: uuid(req.params.id) }, data: body(req, contactSchema) })
  res.json({ ok: true })
})
messaging.delete('/contacts/:id', can('contacts.manage'), async (req, res) => {
  await req.org.db.contact.delete({ where: { id: uuid(req.params.id) } })
  await audit({ organizationId: req.org.id, actorId: req.auth.userId, actorName: req.auth.name, action: 'contact.deleted', targetType: 'contact', targetId: String(req.params.id) })
  res.json({ ok: true })
})
