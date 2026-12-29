import { env } from '@fwai/config'
import { AppError, badRequest } from '@fwai/core'
import { db } from '@fwai/database'
import { orgSchema } from '@fwai/shared'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import helmet from 'helmet'
import { body, clientIp, errorHandler, requireAuth, requireOrg } from './http.ts'
import { admin } from './routes/admin.ts'
import { assistant } from './routes/assistant.ts'
import { auth } from './routes/auth.ts'
import { business } from './routes/business.ts'
import { messaging } from './routes/messaging.ts'
import { gatewayWebhook, open, v1 } from './routes/public.ts'
import { createWorkspace, workspace } from './routes/workspace.ts'

export const allowedOrigins = () => new Set([new URL(env.WEB_URL).origin, ...env.CORS_ORIGINS])
/** A browser request must come from our own pages. Verified customer domains are ours too. */
export async function originAllowed(origin: string | undefined) {
  if (!origin || allowedOrigins().has(origin)) return true
  try {
    const u = new URL(origin)
    return u.protocol === 'https:' && !!(await db.whiteLabelSettings.findFirst({ where: { customDomain: u.host, domainVerifiedAt: { not: null }, blocked: false }, select: { organizationId: true } }))
  } catch { return false }
}

export function createApp() {
  const app = express()
  app.set('trust proxy', env.TRUST_PROXY)
  app.set('etag', false)
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } }, crossOriginResourcePolicy: { policy: 'same-site' }, referrerPolicy: { policy: 'no-referrer' } }))
  app.use(clientIp)
  app.use('/api', (_req, res, next) => { res.set('cache-control', 'no-store'); next() })

  app.get('/health', (_req, res) => { res.json({ ok: true }) })
  app.get('/ready', async (_req, res) => { try { await db.$queryRaw`SELECT 1`; res.json({ ok: true }) } catch { res.status(503).json({ ok: false }) } })

  const json = express.json({ limit: '1mb' })
  // Server to server. No cookies, so no origin check.
  app.post('/api/payments/uddoktapay/webhook', json, gatewayWebhook)
  app.use('/api/v1', json, v1)

  app.use('/api', async (req, _res, next) => { if (!(await originAllowed(req.get('origin')))) throw new AppError(403, 'bad_origin', 'This site may not use the API'); next() })
  app.use('/api', rateLimit({ windowMs: 60_000, limit: 600, keyGenerator: (r) => r.clientIp, standardHeaders: true, legacyHeaders: false, skip: () => env.NODE_ENV === 'test' }))
  app.use('/api', json)
  app.use('/api/public', open)
  app.use('/api/auth', auth)
  app.use('/api', requireAuth)
  app.post('/api/organizations', async (req, res) => { const o = await createWorkspace(req.auth.userId, req.auth.name, body(req, orgSchema)); res.status(201).json({ id: o.id, slug: o.slug }) })
  app.use('/api/admin', admin)
  app.use('/api', (req, _res, next) => { if (!req.get('x-org-id')) throw badRequest('Choose a workspace'); next() }, requireOrg, workspace, messaging, assistant, business)
  app.use((_req, _res) => { throw new AppError(404, 'not_found', 'This page was not found') })
  app.use(errorHandler)
  return app
}
