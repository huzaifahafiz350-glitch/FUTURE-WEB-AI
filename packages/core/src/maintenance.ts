import { db } from '@fwai/database'
import { subscriptionChanged } from './billing.ts'
import { recordError } from './log.ts'
import { notifyOrg } from './notify.ts'
import { getSystemSettings } from './settings.ts'
import { deliverDueWebhooks } from './webhooks.ts'

/** Ends subscriptions that ran out, and warns three days before. */
export async function sweepSubscriptions(now = new Date()) {
  const expired = await db.$queryRaw<{ organization_id: string }[]>`
    UPDATE subscriptions SET status = 'EXPIRED', ended_at = ${now} WHERE status = 'ACTIVE' AND expires_at <= ${now} RETURNING organization_id`
  for (const { organization_id } of expired) {
    await notifyOrg(organization_id, { type: 'subscription.expired', title: 'Your plan has ended', body: 'The workspace is now on the Free plan limits. Renew to get everything back.', link: '/app/billing', permission: 'billing.view' })
    await subscriptionChanged(organization_id)
  }
  const soon = await db.$queryRaw<{ organization_id: string; expires_at: Date }[]>`
    UPDATE subscriptions SET expiry_notice_at = ${now} WHERE status = 'ACTIVE' AND expiry_notice_at IS NULL AND expires_at <= ${new Date(now.getTime() + 3 * 86_400_000)} RETURNING organization_id, expires_at`
  for (const s of soon) await notifyOrg(s.organization_id, { type: 'subscription.expiring', title: 'Your plan ends soon', body: `It ends on ${s.expires_at.toISOString().slice(0, 10)}. Renew to keep your limits.`, link: '/app/billing', permission: 'billing.view' })
  return { expired: expired.length, warned: soon.length }
}

/** Data retention. Message retention is off (0) until a Super Admin turns it on. */
export async function sweepRetention(now = new Date()) {
  const { logRetentionDays, messageRetentionDays } = await getSystemSettings()
  const before = (days: number) => new Date(now.getTime() - days * 86_400_000)
  const old = { createdAt: { lt: before(logRetentionDays) } }
  await db.apiLog.deleteMany({ where: old })
  await db.systemError.deleteMany({ where: old })
  await db.emailMessage.deleteMany({ where: old })
  await db.webhookDelivery.deleteMany({ where: { ...old, status: { not: 'PENDING' } } })
  await db.automationExecution.deleteMany({ where: old })
  await db.aiResponseCache.deleteMany({ where: { expiresAt: { lt: now } } })
  await db.session.deleteMany({ where: { expiresAt: { lt: now } } })
  await db.authToken.deleteMany({ where: { expiresAt: { lt: now } } })
  await db.$transaction([db.$queryRaw`SELECT set_config('app.allow_purge', 'on', true)`, db.activityLog.deleteMany({ where: { createdAt: { lt: before(Math.max(365, logRetentionDays)) } } })])
  if (messageRetentionDays > 0) await db.message.deleteMany({ where: { createdAt: { lt: before(messageRetentionDays) } } })
}

export function startScheduler() {
  const timers: NodeJS.Timeout[] = []
  const every = (ms: number, name: string, fn: () => Promise<unknown>) => {
    let busy = false
    timers.push(setInterval(async () => {
      if (busy) return
      busy = true
      try { await fn() } catch (e) { await recordError(`scheduler:${name}`, e) } finally { busy = false }
    }, ms))
  }
  every(3_000, 'webhooks', () => deliverDueWebhooks())
  every(60_000, 'subscriptions', () => sweepSubscriptions())
  every(6 * 3600_000, 'retention', () => sweepRetention())
  return () => timers.forEach(clearInterval)
}
