import { env } from '@fwai/config'
import { db } from '@fwai/database'
import pino from 'pino'

export const log = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  redact: ['password', '*.password', '*.token', '*.apiKey', '*.secret', 'req.headers.cookie', 'req.headers.authorization'],
})

/** Logs a server fault and keeps it for the admin error log. Never pass message bodies or credentials. */
export async function recordError(source: string, error: unknown, organizationId?: string) {
  const e = error instanceof Error ? error : new Error(String(error))
  log.error({ source, organizationId, err: e }, e.message)
  await db.systemError.create({ data: { source, message: e.message.slice(0, 500), detail: env.NODE_ENV === 'test' ? null : (e.stack ?? '').slice(0, 4000), organizationId } }).catch(() => {})
}

export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message) }
}
export const notFound = (what = 'This item') => new AppError(404, 'not_found', `${what} was not found`)
export const forbidden = (message = 'You do not have permission to do this') => new AppError(403, 'forbidden', message)
export const badRequest = (message: string, details?: unknown) => new AppError(400, 'bad_request', message, details)
export const conflict = (message: string) => new AppError(409, 'conflict', message)

export async function audit(entry: { organizationId?: string | null; actorId?: string | null; actorName: string; action: string; targetType?: string; targetId?: string; metadata?: Record<string, unknown>; ip?: string | null }) {
  const { metadata, ...rest } = entry
  await db.activityLog.create({ data: { ...rest, metadata: JSON.parse(JSON.stringify(metadata ?? {})) } })
}
