import { env } from '@fwai/config'
import { AppError, audit, getSystemSettings, notFound, sha256 } from '@fwai/core'
import { db, withTenant } from '@fwai/database'
import { email as emailSchema, loginSchema, password, profileSchema, registerSchema, resetSchema } from '@fwai/shared'
import { Router, type Request } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { authProvider } from '../auth-provider.ts'
import { body, clearSession, createSession, csrfToken, requireAuth, uuid } from '../http.ts'

export const auth = Router()
const limiter = (limit: number, minutes: number, key: (r: Request) => string) =>
  rateLimit({ windowMs: minutes * 60_000, limit, keyGenerator: key, standardHeaders: true, legacyHeaders: false, skip: () => env.NODE_ENV === 'test' && !process.env.TEST_RATE_LIMITS, message: { error: { code: 'rate_limited', message: 'Too many attempts. Please wait a few minutes.' } } })
const byIp = (n: number) => limiter(n, 15, (r) => `ip:${r.clientIp}`)
const byEmail = (n: number) => limiter(n, 15, (r) => `email:${sha256(String((r.body as { email?: string })?.email ?? '').toLowerCase().trim())}`)

auth.post('/register', byIp(20), byEmail(5), async (req, res) => {
  const input = body(req, registerSchema)
  if (!(await getSystemSettings()).registrationsEnabled) throw new AppError(403, 'registrations_closed', 'New registrations are closed right now')
  const id = await authProvider.signUp(input.email, input.password)
  if (id.isNew) {
    const profile = { fullName: input.fullName, phone: input.phone }
    // No role is ever read from the request, so registration cannot create an administrator.
    await db.user.upsert({ where: { id: id.id }, create: { id: id.id, email: id.email, profile: { create: profile } }, update: { profile: { upsert: { create: profile, update: profile } } } })
    await audit({ actorId: id.id, actorName: input.fullName, action: 'user.registered', ip: req.clientIp })
  }
  // The same answer either way, so nobody can test which emails have accounts.
  res.status(201).json({ message: 'Check your email for a link to confirm your account.' })
})

auth.post('/login', byIp(50), byEmail(10), async (req, res) => {
  const input = body(req, loginSchema)
  const id = await authProvider.signIn(input.email, input.password)
  const user = await db.user.findUnique({ where: { id: id.id } })
  if (!user) throw new AppError(403, 'no_account', 'This account is not registered here')
  if (user.status === 'SUSPENDED') throw new AppError(403, 'suspended', 'This account is suspended. Please contact support.')
  await db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date(), status: 'ACTIVE', emailVerifiedAt: user.emailVerifiedAt ?? new Date() } })
  const session = await createSession(req, res, user.id, input.remember)
  await audit({ actorId: user.id, actorName: user.email, action: 'user.login', ip: req.clientIp })
  res.json({ csrf: csrfToken(session.id) })
})

auth.post('/resend', byIp(20), byEmail(3), async (req, res) => {
  await authProvider.resendVerification(body(req, z.object({ email: emailSchema })).email)
  res.json({ message: 'If this email needs confirming, a new link is on its way.' })
})
auth.post('/forgot', byIp(20), byEmail(3), async (req, res) => {
  await authProvider.sendReset(body(req, z.object({ email: emailSchema })).email)
  res.json({ message: 'If this email has an account, a reset link is on its way.' })
})

const linkSchema = z.object({ token: z.string().max(200).optional(), tokenHash: z.string().max(300).optional(), accessToken: z.string().max(8000).optional() })
auth.post('/verify', byIp(30), async (req, res) => {
  const id = await authProvider.redeem({ ...body(req, linkSchema), type: 'signup' })
  const user = await db.user.findUnique({ where: { id: id.id } })
  if (!user) throw notFound('The account')
  if (user.status === 'SUSPENDED') throw new AppError(403, 'suspended', 'This account is suspended. Please contact support.')
  await db.user.update({ where: { id: user.id }, data: { status: 'ACTIVE', emailVerifiedAt: new Date(), lastLoginAt: new Date() } })
  await createSession(req, res, user.id, false)
  res.json({ ok: true })
})
auth.post('/reset', byIp(20), async (req, res) => {
  const input = body(req, z.intersection(resetSchema, linkSchema))
  const id = await authProvider.redeem({ ...input, type: 'recovery' })
  await authProvider.setPassword(id.id, input.password)
  await db.session.updateMany({ where: { userId: id.id, revokedAt: null }, data: { revokedAt: new Date() } })
  await audit({ actorId: id.id, actorName: id.email, action: 'user.password_reset', ip: req.clientIp })
  res.json({ message: 'Your password is changed. Log in with the new one.' })
})

auth.get('/me', requireAuth, async (req, res) => {
  const user = await db.user.findUniqueOrThrow({
    where: { id: req.auth.userId },
    include: { profile: true, memberships: { include: { organization: { include: { whiteLabel: true } }, role: { include: { permissions: true } } }, orderBy: { createdAt: 'asc' } } },
  })
  res.json({
    csrf: csrfToken(req.auth.sessionId),
    user: { id: user.id, email: user.email, fullName: user.profile?.fullName ?? '', phone: user.profile?.phone ?? '', deletionRequestedAt: user.deletionRequestedAt },
    platform: req.auth.platformRole && { role: req.auth.platformRole, permissions: [...req.auth.platformPermissions] },
    organizations: user.memberships.map((m) => ({ id: m.organization.id, name: m.organization.name, slug: m.organization.slug, status: m.organization.status, role: m.role.key, roleName: m.role.name, permissions: m.role.permissions.map((p) => p.permissionKey) })),
  })
})
auth.post('/logout', requireAuth, async (req, res) => {
  await db.session.update({ where: { id: req.auth.sessionId }, data: { revokedAt: new Date() } })
  clearSession(res)
  res.json({ ok: true })
})

auth.patch('/profile', requireAuth, async (req, res) => {
  const data = body(req, profileSchema)
  await db.profile.upsert({ where: { userId: req.auth.userId }, create: { userId: req.auth.userId, ...data }, update: data })
  res.json({ ok: true })
})
auth.post('/password', requireAuth, byIp(20), async (req, res) => {
  const input = body(req, z.object({ current: z.string().min(1, 'Enter your current password').max(128), password }))
  await authProvider.signIn(req.auth.email, input.current).catch((e: AppError) => { throw e.code === 'invalid_login' ? new AppError(400, 'bad_request', 'The current password is not correct') : e })
  await authProvider.setPassword(req.auth.userId, input.password)
  await db.session.updateMany({ where: { userId: req.auth.userId, id: { not: req.auth.sessionId }, revokedAt: null }, data: { revokedAt: new Date() } })
  await audit({ actorId: req.auth.userId, actorName: req.auth.name, action: 'user.password_changed', ip: req.clientIp })
  res.json({ ok: true })
})
auth.get('/sessions', requireAuth, async (req, res) => {
  const rows = await db.session.findMany({ where: { userId: req.auth.userId, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { lastSeenAt: 'desc' }, select: { id: true, ip: true, userAgent: true, createdAt: true, lastSeenAt: true } })
  res.json({ items: rows.map((r) => ({ ...r, current: r.id === req.auth.sessionId })) })
})
auth.delete('/sessions/:id', requireAuth, async (req, res) => {
  await db.session.updateMany({ where: { id: uuid(req.params.id), userId: req.auth.userId }, data: { revokedAt: new Date() } })
  res.json({ ok: true })
})
auth.post('/deletion-request', requireAuth, async (req, res) => {
  const { cancel } = body(req, z.object({ cancel: z.boolean().default(false) }))
  await db.user.update({ where: { id: req.auth.userId }, data: { deletionRequestedAt: cancel ? null : new Date() } })
  await audit({ actorId: req.auth.userId, actorName: req.auth.name, action: cancel ? 'user.deletion_cancelled' : 'user.deletion_requested', ip: req.clientIp })
  res.json({ ok: true })
})

// ---- Invitations ----
const findInvite = async (token: string) => {
  const invite = await db.invitation.findUnique({ where: { tokenHash: sha256(token) } })
  if (!invite || invite.acceptedAt || invite.expiresAt < new Date()) throw new AppError(404, 'invalid_link', 'This invitation has expired or was already used')
  return invite
}
auth.get('/invitations/:token', byIp(60), async (req, res) => {
  const invite = await findInvite(String(req.params.token))
  const [org, role] = await Promise.all([db.organization.findUniqueOrThrow({ where: { id: invite.organizationId } }), db.role.findUniqueOrThrow({ where: { id: invite.roleId } })])
  res.json({ organization: org.name, role: role.name, email: invite.email })
})
auth.post('/invitations/:token/accept', requireAuth, async (req, res) => {
  const invite = await findInvite(String(req.params.token))
  if (invite.email !== req.auth.email) throw new AppError(403, 'wrong_account', `This invitation is for ${invite.email}. Log in with that email.`)
  await withTenant(invite.organizationId, async (tx) => {
    // The seat was already counted when the invitation was sent.
    await tx.organizationMember.upsert({ where: { organizationId_userId: { organizationId: invite.organizationId, userId: req.auth.userId } }, create: { organizationId: invite.organizationId, userId: req.auth.userId, roleId: invite.roleId }, update: {} })
    await tx.invitation.update({ where: { id: invite.id }, data: { acceptedAt: new Date() } })
  })
  await audit({ organizationId: invite.organizationId, actorId: req.auth.userId, actorName: req.auth.name, action: 'team.joined' })
  res.json({ organizationId: invite.organizationId })
})
