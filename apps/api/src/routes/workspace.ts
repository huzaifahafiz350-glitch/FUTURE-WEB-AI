import { randomBytes } from 'node:crypto'
import { resolveTxt } from 'node:dns/promises'
import { env } from '@fwai/config'
import {
  AppError, assertSeat, audit, badRequest, conflict, forbidden, getEntitlements, getSystemSettings, newToken, notFound, notifyOrg, publish, requireFeature, sendMail, sha256, usageSummary,
} from '@fwai/core'
import { createOrgRoles, db, isUniqueViolation, lockOrg, Prisma, withTenant } from '@fwai/database'
import { DEFAULT_HOURS, domainSchema, email, ORG_PERMISSIONS, orgSchema, slugify, whiteLabelSchema } from '@fwai/shared'
import express, { Router } from 'express'
import { z } from 'zod'
import { body, can, feature, page, uuid } from '../http.ts'

/** Creating a workspace needs a login but no membership yet. */
export async function createWorkspace(userId: string, actorName: string, input: { name: string; industry?: string }) {
  const { maxOwnedWorkspaces } = await getSystemSettings()
  const org = await db.$transaction(async (tx) => {
    await lockOrg(tx, userId, 'create-workspace')
    const owned = await tx.organizationMember.count({ where: { userId, role: { key: 'owner' } } })
    if (owned >= maxOwnedWorkspaces) throw conflict(`You can own up to ${maxOwnedWorkspaces} workspaces`)
    const slug = `${slugify(input.name) || 'workspace'}-${randomBytes(3).toString('hex')}`
    const org = await tx.organization.create({ data: { ...input, slug, createdById: userId } })
    const roles = await createOrgRoles(tx, org.id)
    await tx.organizationMember.create({ data: { organizationId: org.id, userId, roleId: roles.owner } })
    await tx.aiSettings.create({ data: { organizationId: org.id, businessName: input.name, workingHours: DEFAULT_HOURS } })
    await tx.whiteLabelSettings.create({ data: { organizationId: org.id } })
    const free = await tx.subscriptionPlan.findUniqueOrThrow({ where: { key: 'free' } })
    await tx.subscription.create({ data: { organizationId: org.id, planId: free.id } })
    return org
  })
  await audit({ organizationId: org.id, actorId: userId, actorName, action: 'workspace.created', targetType: 'organization', targetId: org.id })
  return org
}

export const workspace = Router()

workspace.get('/overview', can('overview.view'), async (req, res) => {
  const { db: t } = req.org
  const tz = (await t.aiSettings.findUnique({ where: { organizationId: req.org.id }, select: { timeZone: true } }))?.timeZone ?? 'UTC'
  const month = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1))
  const [conversations, waiting, bySource, activeConnections, connections, knowledge, faqs, usage, announcements, daily] = await Promise.all([
    t.conversation.count(), t.conversation.count({ where: { status: 'PENDING' } }),
    t.message.groupBy({ by: ['source'], where: { createdAt: { gte: month } }, _count: true }),
    t.whatsappAccount.count({ where: { status: 'CONNECTED' } }), t.whatsappAccount.count(),
    t.knowledgeEntry.count({ where: { enabled: true } }), t.faqEntry.count({ where: { enabled: true } }),
    usageSummary(req.org.id),
    db.announcement.findMany({ where: { active: true, OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }] }, orderBy: { createdAt: 'desc' }, take: 3 }),
    withTenant(req.org.id, (tx) => tx.$queryRaw<{ day: string; incoming: number; automatic: number; human: number }[]>`
      SELECT to_char(d, 'YYYY-MM-DD') AS day,
        count(m.id) FILTER (WHERE m.direction = 'IN')::int AS incoming,
        count(m.id) FILTER (WHERE m.direction = 'OUT' AND m.source <> 'HUMAN')::int AS automatic,
        count(m.id) FILTER (WHERE m.source = 'HUMAN')::int AS human
      FROM generate_series((now() AT TIME ZONE ${tz})::date - 13, (now() AT TIME ZONE ${tz})::date, '1 day') d
      LEFT JOIN messages m ON (m.created_at AT TIME ZONE ${tz})::date = d::date GROUP BY d ORDER BY d`),
  ])
  const n = (...s: string[]) => bySource.filter((r) => s.includes(r.source)).reduce((a, r) => a + r._count, 0)
  const { plan, subscription, features } = usage.entitlements
  res.json({
    stats: { conversations, waiting, incoming: n('CUSTOMER'), ai: n('AI'), automatic: n('FAQ', 'AUTOMATION', 'SYSTEM'), human: n('HUMAN'), activeConnections, connections },
    plan: { name: plan.name, key: plan.key, expiresAt: subscription?.expiresAt ?? null }, features, usage: usage.metrics, daily, announcements,
    setup: { connected: connections > 0, knowledge: knowledge > 0 || faqs > 0, received: conversations > 0 },
  })
})

workspace.get('/usage', async (req, res) => {
  const u = await usageSummary(req.org.id)
  const e = u.entitlements
  res.json({ plan: { id: e.plan.id, key: e.plan.key, name: e.plan.name }, expiresAt: e.subscription?.expiresAt ?? null, features: e.features, metrics: u.metrics })
})
workspace.patch('/workspace', can('workspace.manage'), async (req, res) => {
  await req.org.db.organization.update({ where: { id: req.org.id }, data: body(req, orgSchema) })
  await audit({ organizationId: req.org.id, actorId: req.auth.userId, actorName: req.auth.name, action: 'workspace.updated' })
  res.json({ ok: true })
})

// ---- Team ----
workspace.get('/team', async (req, res) => {
  // Everyone may see names, because the inbox shows who a chat is assigned to. Invitations need team.view.
  const members = await req.org.db.organizationMember.findMany({ include: { role: { select: { id: true, key: true, name: true } }, user: { select: { id: true, email: true, lastLoginAt: true, profile: { select: { fullName: true } } } } }, orderBy: { createdAt: 'asc' } })
  const full = req.org.permissions.has('team.view')
  const [invites, load] = full ? await Promise.all([
    req.org.db.invitation.findMany({ where: { acceptedAt: null }, select: { id: true, email: true, roleId: true, expiresAt: true } }),
    req.org.db.conversation.groupBy({ by: ['assignedToId'], where: { status: { not: 'RESOLVED' }, assignedToId: { not: null } }, _count: true }),
  ]) : [[], []]
  res.json({
    members: members.map((m) => ({ userId: m.userId, name: m.user.profile?.fullName || m.user.email, role: m.role, ...(full && { email: m.user.email, lastLoginAt: m.user.lastLoginAt, joinedAt: m.createdAt, openConversations: load.find((l) => l.assignedToId === m.userId)?._count ?? 0 }) })),
    invitations: invites,
  })
})
/** A role that you give may never hold a permission that you do not have yourself. */
async function assignableRole(req: express.Request, roleId: string) {
  const role = await req.org.db.role.findUnique({ where: { id: roleId }, include: { permissions: true } })
  if (!role) throw notFound('The role')
  if (role.key === 'owner' && req.org.role !== 'owner') throw forbidden('Only an owner can make someone an owner')
  if (role.permissions.some((p) => !req.org.permissions.has(p.permissionKey))) throw forbidden('This role has permissions that you do not have')
  return role
}
workspace.post('/team/invitations', can('team.manage'), async (req, res) => {
  const input = body(req, z.object({ email, roleId: z.uuid() }))
  const role = await assignableRole(req, input.roleId)
  await requireFeature(req.org.id, 'team')
  const token = newToken()
  const data = { roleId: role.id, tokenHash: sha256(token), invitedById: req.auth.userId, expiresAt: new Date(Date.now() + 7 * 86_400_000), acceptedAt: null }
  await withTenant(req.org.id, async (tx) => {
    if (await tx.organizationMember.findFirst({ where: { user: { email: input.email } } })) throw conflict('This person is already in the team')
    await tx.invitation.deleteMany({ where: { email: input.email } })
    await assertSeat(tx, req.org.id, 'TEAM_MEMBERS')
    await tx.invitation.create({ data: { organizationId: req.org.id, email: input.email, ...data } })
  })
  const org = await db.organization.findUniqueOrThrow({ where: { id: req.org.id } })
  const link = `${env.WEB_URL}/invite/${token}`
  const mail = await sendMail(input.email, `Join ${org.name} on Future Web AI`, `${req.auth.name} invited you to ${org.name} as ${role.name}.\n\nAccept: ${link}\n\nThe link works for 7 days.`)
  await audit({ organizationId: req.org.id, actorId: req.auth.userId, actorName: req.auth.name, action: 'team.invited', metadata: { email: input.email, role: role.name } })
  res.status(201).json({ link, emailed: mail === 'sent' })
})
workspace.delete('/team/invitations/:id', can('team.manage'), async (req, res) => {
  await req.org.db.invitation.delete({ where: { id: uuid(req.params.id) } })
  res.json({ ok: true })
})
async function targetMember(req: express.Request) {
  const m = await req.org.db.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: req.org.id, userId: uuid(req.params.userId) } }, include: { role: true } })
  if (!m) throw notFound('The team member')
  if (m.role.key === 'owner' && req.org.role !== 'owner') throw forbidden('Only an owner can change another owner')
  return m
}
const keepOneOwner = async (tx: Prisma.TransactionClient, orgId: string) => {
  if (!(await tx.organizationMember.count({ where: { organizationId: orgId, role: { key: 'owner' } } }))) throw conflict('A workspace needs at least one owner')
}
workspace.patch('/team/:userId', can('team.manage'), async (req, res) => {
  const m = await targetMember(req)
  const role = await assignableRole(req, body(req, z.object({ roleId: z.uuid() })).roleId)
  await withTenant(req.org.id, async (tx) => {
    await lockOrg(tx, req.org.id, 'owners')
    await tx.organizationMember.update({ where: { id: m.id }, data: { roleId: role.id } })
    await keepOneOwner(tx, req.org.id)
  })
  await audit({ organizationId: req.org.id, actorId: req.auth.userId, actorName: req.auth.name, action: 'team.role_changed', targetType: 'user', targetId: m.userId, metadata: { role: role.name } })
  res.json({ ok: true })
})
workspace.delete('/team/:userId', async (req, res) => {
  // Anyone may leave. Removing somebody else needs the permission.
  if (req.params.userId !== req.auth.userId && !req.org.permissions.has('team.manage')) throw forbidden()
  const m = await targetMember(req)
  await withTenant(req.org.id, async (tx) => {
    await lockOrg(tx, req.org.id, 'owners')
    await tx.organizationMember.delete({ where: { id: m.id } })
    await keepOneOwner(tx, req.org.id)
    await tx.conversation.updateMany({ where: { assignedToId: m.userId }, data: { assignedToId: null } })
  })
  await audit({ organizationId: req.org.id, actorId: req.auth.userId, actorName: req.auth.name, action: 'team.removed', targetType: 'user', targetId: m.userId })
  res.json({ ok: true })
})
workspace.get('/activity', can('team.view'), async (req, res) => {
  const p = page(req)
  const [items, total] = await Promise.all([req.org.db.activityLog.findMany({ ...p, orderBy: { createdAt: 'desc' }, omit: { ip: true } }), req.org.db.activityLog.count()])
  res.json({ items, total })
})

// ---- Roles ----
workspace.get('/roles', async (req, res) => {
  const roles = await req.org.db.role.findMany({ include: { permissions: true, _count: { select: { members: true } } }, orderBy: { name: 'asc' } })
  res.json({ roles: roles.map((r) => ({ id: r.id, key: r.key, name: r.name, description: r.description, locked: r.locked, members: r._count.members, permissions: r.permissions.map((p) => p.permissionKey) })), catalog: ORG_PERMISSIONS })
})
const roleInput = z.object({ name: z.string().trim().min(2).max(40), description: z.string().trim().max(200).default(''), permissions: z.array(z.enum(Object.keys(ORG_PERMISSIONS) as [keyof typeof ORG_PERMISSIONS])) })
workspace.post('/roles', can('roles.manage'), feature('team'), async (req, res) => {
  const { permissions, ...input } = body(req, roleInput)
  if (permissions.some((p) => !req.org.permissions.has(p))) throw forbidden('You can only give permissions that you have')
  const role = await withTenant(req.org.id, (tx) => tx.role.create({ data: { ...input, scope: 'ORGANIZATION', organizationId: req.org.id, key: `custom-${randomBytes(4).toString('hex')}`, permissions: { createMany: { data: permissions.map((permissionKey) => ({ permissionKey })) } } } }))
  await audit({ organizationId: req.org.id, actorId: req.auth.userId, actorName: req.auth.name, action: 'role.created', targetType: 'role', targetId: role.id, metadata: { name: input.name, permissions } })
  res.status(201).json({ id: role.id })
})
workspace.put('/roles/:id', can('roles.manage'), async (req, res) => {
  const { permissions, ...input } = body(req, roleInput)
  if (permissions.some((p) => !req.org.permissions.has(p))) throw forbidden('You can only give permissions that you have')
  const id = uuid(req.params.id)
  const role = await req.org.db.role.findUnique({ where: { id } })
  if (!role) throw notFound('The role')
  if (role.locked) throw conflict('The owner role always has every permission')
  await withTenant(req.org.id, async (tx) => {
    await tx.role.update({ where: { id }, data: input })
    await tx.rolePermission.deleteMany({ where: { roleId: id } })
    await tx.rolePermission.createMany({ data: permissions.map((permissionKey) => ({ roleId: id, permissionKey })) })
  })
  await audit({ organizationId: req.org.id, actorId: req.auth.userId, actorName: req.auth.name, action: 'role.updated', targetType: 'role', targetId: id, metadata: { permissions } })
  res.json({ ok: true })
})
workspace.delete('/roles/:id', can('roles.manage'), async (req, res) => {
  const id = uuid(req.params.id)
  const role = await req.org.db.role.findUnique({ where: { id }, include: { _count: { select: { members: true } } } })
  if (!role) throw notFound('The role')
  if (!role.key.startsWith('custom-')) throw conflict('Built-in roles cannot be deleted')
  if (role._count.members || (await req.org.db.invitation.count({ where: { roleId: id, acceptedAt: null } }))) throw conflict('Move the people with this role to another role first')
  await req.org.db.role.delete({ where: { id } })
  res.json({ ok: true })
})

// ---- Files. Images only, recognised by their first bytes and not by the name or header. SVG is refused because it can run scripts. ----
export function sniffImage(b: Buffer): string | null {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  if (b.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0]))) return 'image/x-icon'
  return null
}
workspace.post('/files', express.raw({ type: () => true, limit: '1mb' }), async (req, res) => {
  const purpose = req.query.purpose === 'branding' ? 'branding' : 'ticket'
  if (!req.org.permissions.has(purpose === 'branding' ? 'whitelabel.manage' : 'support.manage')) throw forbidden()
  const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
  const mime = sniffImage(data)
  if (!mime) throw badRequest('Upload a PNG, JPG, WebP or ICO image')
  if ((await req.org.db.file.count()) >= 200) throw conflict('This workspace has reached its upload limit')
  const file = await req.org.db.file.create({ data: { organizationId: req.org.id, uploadedById: req.auth.userId, mime, size: data.length, data: new Uint8Array(data), isPublic: purpose === 'branding' }, select: { id: true } })
  res.status(201).json(file)
})
workspace.get('/files/:id', async (req, res) => {
  const f = await req.org.db.file.findUnique({ where: { id: uuid(req.params.id) } })
  if (!f) throw notFound('The file')
  res.type(f.mime).set('cache-control', 'private, max-age=3600').send(Buffer.from(f.data))
})

// ---- White label ----
workspace.get('/white-label', can('whitelabel.manage'), async (req, res) => {
  const [settings, e] = await Promise.all([req.org.db.whiteLabelSettings.findUnique({ where: { organizationId: req.org.id } }), getEntitlements(req.org.id)])
  res.json({ settings, allowed: !!e.features.whiteLabel && !settings?.blocked, webHost: new URL(env.WEB_URL).host })
})
const notBlocked: express.RequestHandler = async (req, _res, next) => {
  if ((await req.org.db.whiteLabelSettings.findUnique({ where: { organizationId: req.org.id } }))?.blocked) throw forbidden('White label is switched off for this workspace. Please contact support.')
  next()
}
workspace.put('/white-label', can('whitelabel.manage'), feature('whiteLabel'), notBlocked, async (req, res) => {
  const input = body(req, whiteLabelSchema)
  for (const id of [input.logoFileId, input.faviconFileId]) if (id && !(await req.org.db.file.findFirst({ where: { id, isPublic: true } }))) throw notFound('The image')
  await req.org.db.whiteLabelSettings.upsert({ where: { organizationId: req.org.id }, create: { organizationId: req.org.id, ...input }, update: input })
  await audit({ organizationId: req.org.id, actorId: req.auth.userId, actorName: req.auth.name, action: 'whitelabel.updated' })
  res.json({ ok: true })
})
workspace.put('/white-label/domain', can('whitelabel.manage'), feature('whiteLabel'), notBlocked, async (req, res) => {
  const { domain } = body(req, domainSchema)
  if (domain === new URL(env.WEB_URL).hostname) throw badRequest('This domain belongs to the platform')
  // Unverified claims do not block the real owner of a domain.
  await db.whiteLabelSettings.updateMany({ where: { customDomain: domain, domainVerifiedAt: null, organizationId: { not: req.org.id } }, data: { customDomain: null, domainToken: null } })
  const token = `fwai-verify=${newToken(18)}`
  try { await req.org.db.whiteLabelSettings.update({ where: { organizationId: req.org.id }, data: { customDomain: domain, domainToken: token, domainVerifiedAt: null } }) } catch (e) { if (isUniqueViolation(e)) throw conflict('Another workspace already uses this domain'); throw e }
  res.json({ domain, token })
})
workspace.post('/white-label/domain/verify', can('whitelabel.manage'), feature('whiteLabel'), notBlocked, async (req, res) => {
  const s = await req.org.db.whiteLabelSettings.findUnique({ where: { organizationId: req.org.id } })
  if (!s?.customDomain || !s.domainToken) throw badRequest('Add a domain first')
  const records = await resolveTxt(`_fwai.${s.customDomain}`).catch(() => [] as string[][])
  if (!records.some((r) => r.join('') === s.domainToken)) throw new AppError(409, 'dns_not_ready', `The TXT record at _fwai.${s.customDomain} was not found yet. DNS changes can take a few hours.`)
  await req.org.db.whiteLabelSettings.update({ where: { organizationId: req.org.id }, data: { domainVerifiedAt: new Date() } })
  await notifyOrg(req.org.id, { type: 'domain.verified', title: 'Domain verified', body: `${s.customDomain} is yours. Support will finish connecting it.`, link: '/app/white-label', permission: 'whitelabel.manage' })
  res.json({ ok: true })
})
workspace.delete('/white-label/domain', can('whitelabel.manage'), async (req, res) => {
  await req.org.db.whiteLabelSettings.update({ where: { organizationId: req.org.id }, data: { customDomain: null, domainToken: null, domainVerifiedAt: null } })
  res.json({ ok: true })
})

// ---- Notifications ----
workspace.get('/notifications', async (req, res) => {
  const p = page(req)
  const where = { userId: req.auth.userId }
  const [items, total, unread] = await Promise.all([req.org.db.notification.findMany({ where, ...p, orderBy: { createdAt: 'desc' } }), req.org.db.notification.count({ where }), req.org.db.notification.count({ where: { ...where, readAt: null } })])
  res.json({ items, total, unread })
})
workspace.post('/notifications/read', async (req, res) => {
  const { id } = body(req, z.object({ id: z.uuid().optional() }))
  await req.org.db.notification.updateMany({ where: { userId: req.auth.userId, id, readAt: null }, data: { readAt: new Date() } })
  await publish('fwai_events', { org: req.org.id, type: 'notification' })
  res.json({ ok: true })
})

// ---- Permission for support staff to look inside, given by the workspace and limited in time ----
workspace.get('/support-access', can('workspace.manage'), async (req, res) => {
  res.json({ items: await req.org.db.supportAccessGrant.findMany({ orderBy: { createdAt: 'desc' }, take: 10 }) })
})
workspace.post('/support-access', can('workspace.manage'), async (req, res) => {
  const input = body(req, z.object({ hours: z.number().int().min(1).max(72), reason: z.string().trim().max(300).default('') }))
  await req.org.db.supportAccessGrant.create({ data: { organizationId: req.org.id, grantedById: req.auth.userId, reason: input.reason, expiresAt: new Date(Date.now() + input.hours * 3600_000) } })
  await audit({ organizationId: req.org.id, actorId: req.auth.userId, actorName: req.auth.name, action: 'support_access.granted', metadata: input })
  res.status(201).json({ ok: true })
})
workspace.delete('/support-access', can('workspace.manage'), async (req, res) => {
  await req.org.db.supportAccessGrant.updateMany({ where: { revokedAt: null, expiresAt: { gt: new Date() } }, data: { revokedAt: new Date() } })
  await audit({ organizationId: req.org.id, actorId: req.auth.userId, actorName: req.auth.name, action: 'support_access.revoked' })
  res.json({ ok: true })
})
