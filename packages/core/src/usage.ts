import { db, lockOrg, type Tx } from '@fwai/database'
import { COUNTER_METRICS, METRIC_LABELS, type CounterMetric, type Feature, type Features, type Limits, type Metric } from '@fwai/shared'
import { publish } from './bus.ts'
import { AppError } from './log.ts'
import { notifyOrg } from './notify.ts'

export const periodStart = (at = new Date()) => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1))

/** The plan in force now. An expired paid plan counts as Free from the second it expires. */
export async function getEntitlements(organizationId: string, client: Tx = db) {
  const [org, current] = await Promise.all([
    client.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { customLimits: true, status: true } }),
    client.subscription.findFirst({
      where: { organizationId, status: 'ACTIVE', OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      orderBy: [{ startsAt: 'desc' }, { createdAt: 'desc' }], include: { plan: true },
    }),
  ])
  const plan = current?.plan ?? (await client.subscriptionPlan.findUniqueOrThrow({ where: { key: 'free' } }))
  const custom = org.customLimits as { limits?: Partial<Limits>; features?: Features }
  return {
    status: org.status, plan, subscription: current ?? null,
    limits: { ...(plan.limits as Limits), ...custom.limits },
    features: { ...(plan.features as Features), ...custom.features },
  }
}
export type Entitlements = Awaited<ReturnType<typeof getEntitlements>>

export async function requireFeature(organizationId: string, feature: Feature) {
  const e = await getEntitlements(organizationId)
  if (!e.features[feature]) throw new AppError(402, 'plan_feature', `The ${e.plan.name} plan does not include this feature. Upgrade to use it.`, { feature })
  return e
}

/**
 * Adds to a monthly counter in one atomic statement. Returns false, and adds nothing, when that would pass
 * the plan limit, so parallel requests cannot overshoot. With `force` the amount is always recorded.
 */
export async function consume(organizationId: string, metric: CounterMetric, amount = 1, opts: { force?: boolean; limit?: number } = {}): Promise<boolean> {
  const limit = opts.limit ?? (await getEntitlements(organizationId)).limits[metric]
  const capped = limit >= 0 && !opts.force
  if (capped && amount > limit) { await warn(organizationId, metric, 1, 1); return false }
  const cap = capped ? BigInt(limit) : 9_000_000_000_000_000n
  const rows = await db.$queryRaw<{ value: bigint }[]>`
    INSERT INTO usage_counters AS u (organization_id, metric, period_start, value)
    VALUES (${organizationId}::uuid, ${metric}, ${periodStart()}::date, ${BigInt(amount)})
    ON CONFLICT (organization_id, metric, period_start) DO UPDATE SET value = u.value + EXCLUDED.value
    WHERE u.value + EXCLUDED.value <= ${cap}
    RETURNING value`
  const value = rows[0]?.value
  if (limit > 0) await warn(organizationId, metric, value === undefined ? limit : Number(value), limit)
  return value !== undefined
}

/** Tells the workspace once per month and level at 70, 90 and 100 percent. */
async function warn(organizationId: string, metric: CounterMetric, value: number, limit: number) {
  const level = [100, 90, 70].find((l) => value * 100 >= l * limit)
  if (!level || limit <= 0) return
  const changed = await db.$executeRaw`
    UPDATE usage_counters SET notified_level = ${level}
    WHERE organization_id = ${organizationId}::uuid AND metric = ${metric} AND period_start = ${periodStart()}::date AND notified_level < ${level}`
  if (!changed) return
  await notifyOrg(organizationId, {
    type: 'usage.warning', permission: 'billing.view', link: '/app/billing',
    title: level === 100 ? `${METRIC_LABELS[metric]} limit reached` : `${level}% of ${METRIC_LABELS[metric].toLowerCase()} used`,
    body: level === 100 ? 'This feature stops until next month or until you upgrade.' : `${value.toLocaleString('en')} of ${limit.toLocaleString('en')} used this month.`,
  })
  await publish('fwai_events', { org: organizationId, type: 'usage' })
}

export async function hasRoom(organizationId: string, metric: CounterMetric, e?: Entitlements) {
  const limit = (e ?? (await getEntitlements(organizationId))).limits[metric]
  if (limit < 0) return true
  const row = await db.usageCounter.findUnique({ where: { organizationId_metric_periodStart: { organizationId, metric, periodStart: periodStart() } } })
  return Number(row?.value ?? 0) < limit
}

export async function countOf(tx: Tx, organizationId: string, metric: 'WHATSAPP_CONNECTIONS' | 'TEAM_MEMBERS') {
  if (metric === 'WHATSAPP_CONNECTIONS') return tx.whatsappAccount.count({ where: { organizationId } })
  const [members, invites] = await Promise.all([
    tx.organizationMember.count({ where: { organizationId } }),
    tx.invitation.count({ where: { organizationId, acceptedAt: null, expiresAt: { gt: new Date() } } }),
  ])
  return members + invites
}

/** Call inside the transaction that inserts the row. The lock makes "count, then insert" safe. */
export async function assertSeat(tx: Tx, organizationId: string, metric: 'WHATSAPP_CONNECTIONS' | 'TEAM_MEMBERS') {
  await lockOrg(tx, organizationId, metric)
  const { limits, plan } = await getEntitlements(organizationId, tx)
  if (limits[metric] >= 0 && (await countOf(tx, organizationId, metric)) >= limits[metric]) {
    throw new AppError(402, 'plan_limit', `The ${plan.name} plan allows ${limits[metric]} ${METRIC_LABELS[metric].toLowerCase()}. Upgrade to add more.`, { metric })
  }
}

export async function usageSummary(organizationId: string) {
  const e = await getEntitlements(organizationId)
  const [counters, connections, team] = await Promise.all([
    db.usageCounter.findMany({ where: { organizationId, periodStart: periodStart() } }),
    countOf(db, organizationId, 'WHATSAPP_CONNECTIONS'), countOf(db, organizationId, 'TEAM_MEMBERS'),
  ])
  const used: Record<Metric, number> = { WHATSAPP_CONNECTIONS: connections, TEAM_MEMBERS: team } as never
  for (const m of COUNTER_METRICS) used[m] = Number(counters.find((c) => c.metric === m)?.value ?? 0)
  const metrics = (Object.keys(METRIC_LABELS) as Metric[]).map((metric) => ({ metric, label: METRIC_LABELS[metric], used: used[metric], limit: e.limits[metric] }))
  return { entitlements: e, metrics }
}
