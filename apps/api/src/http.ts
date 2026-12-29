import { env } from '@fwai/config'
import { AppError, badRequest, forbidden, getEntitlements, getSystemSettings, hmac, newToken, requireFeature, safeEqual, sha256 } from '@fwai/core'
import { db, tenantDb, type TenantDb } from '@fwai/database'
import type { Feature, OrgPermission, PlatformPermission } from '@fwai/shared'
import { parse } from 'cookie'
import type { NextFunction, Request, RequestHandler, Response } from 'express'
import type { z } from 'zod'

export type Auth = { userId: string; email: string; name: string; sessionId: string; platformRole: { key: string; name: string } | null; platformPermissions: Set<string> }
export type OrgContext = { id: string; role: string; roleId: string; permissions: Set<string>; db: TenantDb }
declare module 'express-serve-static-core' {
  interface Request { auth: Auth; org: OrgContext; clientIp: string; apiKey: { id: string; scopes: string[]; rateLimitPerMin: number } }
}

const PROD = env.NODE_ENV === 'production'
/** The __Host- prefix makes browsers insist on Secure, Path=/ and no Domain. */
export const COOKIE = PROD ? '__Host-fwai_session' : 'fwai_session'
const DAY = 86_400_000

/** The visitor address, taken from the Pages proxy only when it proves itself with the shared secret. */
export const clientIp: RequestHandler = (req, _res, next) => {
  const proof = req.get('x-fwai-edge-secret')
  const viaEdge = env.EDGE_PROXY_SECRET && proof && safeEqual(proof, env.EDGE_PROXY_SECRET)
  req.clientIp = (viaEdge && req.get('x-fwai-client-ip')) || req.ip || 'unknown'
  next()
}

export async function createSession(req: Request, res: Response, userId: string, remember: boolean) {
  const token = newToken()
  const ttl = remember ? 30 * DAY : DAY
  const session = await db.session.create({ data: { userId, tokenHash: sha256(token), remember, ip: req.clientIp, userAgent: req.get('user-agent')?.slice(0, 300), expiresAt: new Date(Date.now() + ttl) } })
  res.cookie(COOKIE, token, { httpOnly: true, secure: PROD, sameSite: 'lax', path: '/', ...(remember && { maxAge: ttl }) })
  return session
}
export const clearSession = (res: Response) => res.clearCookie(COOKIE, { httpOnly: true, secure: PROD, sameSite: 'lax', path: '/' })
export const csrfToken = (sessionId: string) => hmac(env.APP_SECRET, `csrf:${sessionId}`)

export async function authenticate(cookieHeader: string | undefined): Promise<Auth | null> {
  const token = parse(cookieHeader ?? '')[COOKIE]
  if (!token) return null
  const s = await db.session.findUnique({
    where: { tokenHash: sha256(token) },
    include: { user: { include: { profile: true, platformRole: { include: { permissions: true } } } } },
  })
  if (!s || s.revokedAt || s.expiresAt < new Date() || s.user.status !== 'ACTIVE') return null
  if (Date.now() - s.lastSeenAt.getTime() > 5 * 60_000) await db.session.update({ where: { id: s.id }, data: { lastSeenAt: new Date() } })
  const role = s.user.platformRole
  return {
    userId: s.userId, email: s.user.email, name: s.user.profile?.fullName ?? s.user.email, sessionId: s.id,
    platformRole: role && { key: role.key, name: role.name }, platformPermissions: new Set(role?.permissions.map((p) => p.permissionKey)),
  }
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const auth = await authenticate(req.headers.cookie)
  if (!auth) throw new AppError(401, 'signed_out', 'Please log in')
  if (!SAFE.has(req.method) && !safeEqual(req.get('x-csrf-token') ?? '', csrfToken(auth.sessionId))) throw new AppError(403, 'csrf', 'Your session needs a refresh. Reload the page and try again.')
  if (!auth.platformRole && (await getSystemSettings()).maintenanceMode) throw new AppError(503, 'maintenance', (await getSystemSettings()).maintenanceMessage)
  req.auth = auth
  next()
}

/** Picks the workspace from X-Org-Id and proves membership. Every tenant route runs behind this. */
export const requireOrg: RequestHandler = async (req, _res, next) => {
  const id = req.get('x-org-id') ?? ''
  const member = /^[0-9a-f-]{36}$/i.test(id) ? await db.organizationMember.findUnique({
    where: { organizationId_userId: { organizationId: id, userId: req.auth.userId } },
    include: { organization: { select: { status: true } }, role: { include: { permissions: true } } },
  }) : null
  if (!member) throw forbidden('You are not a member of this workspace')
  if (member.organization.status === 'SUSPENDED' && !SAFE.has(req.method)) throw new AppError(403, 'workspace_suspended', 'This workspace is suspended. Please contact support.')
  req.org = { id, role: member.role.key, roleId: member.roleId, permissions: new Set(member.role.permissions.map((p) => p.permissionKey)), db: tenantDb(id) }
  next()
}

export const can = (permission: OrgPermission): RequestHandler => (req, _res, next) => { if (!req.org.permissions.has(permission)) throw forbidden(); next() }
export const canAdmin = (...any: PlatformPermission[]): RequestHandler => (req, _res, next) => { if (!any.some((p) => req.auth.platformPermissions.has(p))) throw forbidden(); next() }
export const feature = (f: Feature): RequestHandler => async (req, _res, next) => { await requireFeature(req.org.id, f); next() }
export { getEntitlements }

export function body<S extends z.ZodType>(req: Request, schema: S): z.output<S> {
  const r = schema.safeParse(req.body ?? {})
  if (!r.success) throw badRequest(r.error.issues[0]!.message, Object.fromEntries(r.error.issues.map((i) => [i.path.join('.'), i.message])))
  return r.data
}
export const uuid = (v: unknown): string => {
  if (typeof v !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) throw new AppError(404, 'not_found', 'This item was not found')
  return v
}
export const str = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
export function page(req: Request, max = 100) {
  const take = Math.min(Math.max(Number(req.query.limit) || 25, 1), max)
  const p = Math.min(Math.max(Number(req.query.page) || 1, 1), 10_000)
  return { take, skip: (p - 1) * take }
}
/** Today's date where the business is. In Dhaka a day starts six hours before it does in UTC. */
export const todayIn = (timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date())
export function dateRange(req: Request, defaultDays = 30, maxDays = 366, timeZone = 'UTC') {
  const parse = (v: unknown) => { const d = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : null; return d && !Number.isNaN(+d) ? d : null }
  const to = new Date((parse(req.query.to) ?? new Date(todayIn(timeZone))).getTime() + DAY)
  const from = parse(req.query.from) ?? new Date(to.getTime() - defaultDays * DAY)
  if (from >= to || to.getTime() - from.getTime() > maxDays * DAY) throw badRequest(`Choose a range of up to ${maxDays} days`)
  return { from, to }
}
export function sendCsv(res: Response, name: string, csv: string) {
  res.type('text/csv; charset=utf-8').set('content-disposition', `attachment; filename="${name}.csv"`).send(`\uFEFF${csv}`)
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (res.headersSent) return res.destroy()
  const e = err as Error & { type?: string; code?: string; status?: number }
  if (e instanceof AppError) return res.status(e.status).json({ error: { code: e.code, message: e.message, details: e.details } })
  if (e.type === 'entity.too.large') return res.status(413).json({ error: { code: 'too_large', message: 'The upload is too large' } })
  if (e.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'bad_json', message: 'The request is not valid JSON' } })
  if (e.code === 'P2025') return res.status(404).json({ error: { code: 'not_found', message: 'This item was not found' } })
  if (e.code === 'P2002') return res.status(409).json({ error: { code: 'conflict', message: 'This already exists' } })
  import('@fwai/core').then((c) => c.recordError(`api ${req.method} ${req.route?.path ?? ''}`, err, req.org?.id))
  res.status(500).json({ error: { code: 'server_error', message: 'Something went wrong on our side. Please try again.' } })
}
