import { env } from '@fwai/config'
import { db, isUniqueViolation, type Tx } from '@fwai/database'
import { publish } from './bus.ts'
import { safeEqual } from './crypto.ts'
import { AppError, conflict, notFound } from './log.ts'
import { notifyOrg } from './notify.ts'
import { getSecret } from './settings.ts'
import { emitWebhook } from './webhooks.ts'

const DAY = 86_400_000

/** Same plan: the new time is added after the current end. Different plan: starts now and replaces the old one. */
export async function activatePlan(tx: Tx, organizationId: string, planId: string, periods = 1) {
  await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR UPDATE`
  const plan = await tx.subscriptionPlan.findUniqueOrThrow({ where: { id: planId } })
  const current = await tx.subscription.findFirst({ where: { organizationId, status: 'ACTIVE' }, orderBy: { startsAt: 'desc' } })
  const now = new Date()
  const free = Number(plan.price) === 0
  const extra = plan.billingDays * periods * DAY
  if (current && current.planId === planId && !free && current.expiresAt && current.expiresAt > now) {
    return tx.subscription.update({ where: { id: current.id }, data: { expiresAt: new Date(current.expiresAt.getTime() + extra), expiryNoticeAt: null } })
  }
  await tx.subscription.updateMany({ where: { organizationId, status: 'ACTIVE' }, data: { status: 'CANCELED', endedAt: now } })
  return tx.subscription.create({ data: { organizationId, planId, startsAt: now, expiresAt: free ? null : new Date(now.getTime() + extra) } })
}

/** The only way a payment becomes money: locks the row, so two approvals at once give one subscription and one invoice. */
export async function approvePayment(paymentId: string, by: { userId?: string; note?: string; method?: string; reference?: string }) {
  const done = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`
    const p = await tx.payment.findUnique({ where: { id: paymentId }, include: { plan: true, organization: true } })
    if (!p) throw notFound('The payment')
    if (p.status === 'APPROVED') return null
    if (p.status !== 'PENDING') throw conflict(`This payment is already ${p.status.toLowerCase()}`)
    await tx.payment.update({ where: { id: p.id }, data: { status: 'APPROVED', reviewedAt: new Date(), reviewedById: by.userId, reviewNote: by.note, ...(by.method && { method: by.method }), ...(by.reference && { reference: by.reference }) } })
    const subscription = await activatePlan(tx, p.organizationId, p.planId, p.periods)
    const payer = p.userId ? await tx.user.findUnique({ where: { id: p.userId }, include: { profile: true } }) : null
    const invoice = await tx.invoice.create({
      data: {
        organizationId: p.organizationId, paymentId: p.id, amount: p.amount, currency: p.currency,
        description: `${p.plan.name} plan, ${p.plan.billingDays * p.periods} days`,
        billedTo: { workspace: p.organization.name, name: payer?.profile?.fullName ?? '', email: payer?.email ?? '' },
      },
    })
    return { p, subscription, invoice }
  })
  if (!done) return
  const { p, subscription, invoice } = done
  await notifyOrg(p.organizationId, { type: 'payment.approved', title: 'Payment approved', body: `Your ${p.plan.name} plan is active${subscription.expiresAt ? ` until ${subscription.expiresAt.toISOString().slice(0, 10)}` : ''}.`, link: '/app/billing', permission: 'billing.view' })
  await emitWebhook(p.organizationId, 'payment.approved', { paymentId: p.id, invoiceNumber: invoice.number, amount: Number(p.amount), currency: p.currency })
  await subscriptionChanged(p.organizationId)
}

export async function subscriptionChanged(organizationId: string) {
  const s = await db.subscription.findFirst({ where: { organizationId, status: 'ACTIVE' }, orderBy: { startsAt: 'desc' }, include: { plan: true } })
  await emitWebhook(organizationId, 'subscription.updated', { plan: s?.plan.key ?? 'free', expiresAt: s?.expiresAt ?? null })
  await publish('fwai_events', { org: organizationId, type: 'usage' })
}

export async function rejectPayment(paymentId: string, userId: string, note: string) {
  const changed = await db.payment.updateMany({ where: { id: paymentId, status: 'PENDING' }, data: { status: 'REJECTED', reviewedAt: new Date(), reviewedById: userId, reviewNote: note } })
  if (!changed.count) throw conflict('Only a pending payment can be rejected')
  const p = await db.payment.findUniqueOrThrow({ where: { id: paymentId } })
  await notifyOrg(p.organizationId, { type: 'payment.rejected', title: 'Payment rejected', body: note || 'Please check the transaction ID and send it again.', link: '/app/billing', permission: 'billing.view' })
}

// ---- UddoktaPay. The browser's word is never used: money counts only after verify-payment answers COMPLETED. ----

type Verified = { status?: string; amount?: string | number; invoice_id?: string; transaction_id?: string; payment_method?: string; metadata?: { payment_id?: string } }

async function uddokta<T>(path: string, body: unknown): Promise<T> {
  const apiKey = await getSecret('UDDOKTAPAY_API_KEY')
  if (!apiKey || !env.UDDOKTAPAY_BASE_URL) throw new AppError(503, 'gateway_off', 'Online payment is not set up yet. Use manual payment.')
  const res = await fetch(new URL(path, env.UDDOKTAPAY_BASE_URL), {
    method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    headers: { 'content-type': 'application/json', accept: 'application/json', 'RT-UDDOKTAPAY-API-KEY': apiKey },
  }).catch(() => null)
  if (!res?.ok) throw new AppError(502, 'gateway_error', 'The payment gateway did not answer. Please try again.')
  return res.json() as Promise<T>
}
export const gatewayReady = async () => !!env.UDDOKTAPAY_BASE_URL && !!(await getSecret('UDDOKTAPAY_API_KEY'))

export async function startCheckout(input: { organizationId: string; userId: string; planId: string; periods: number }) {
  const [plan, user] = await Promise.all([
    db.subscriptionPlan.findFirst({ where: { id: input.planId, active: true, public: true } }),
    db.user.findUniqueOrThrow({ where: { id: input.userId }, include: { profile: true } }),
  ])
  if (!plan || Number(plan.price) <= 0) throw notFound('This plan')
  const payment = await db.payment.create({ data: { ...input, amount: Number(plan.price) * input.periods, currency: plan.currency, provider: 'UDDOKTAPAY', method: 'uddoktapay' } })
  const res = await uddokta<{ status: boolean; payment_url?: string; message?: string }>('/api/checkout-v2', {
    full_name: user.profile?.fullName ?? user.email, email: user.email, amount: payment.amount.toFixed(2), metadata: { payment_id: payment.id },
    redirect_url: `${env.WEB_URL}/app/billing/return`, return_type: 'GET', cancel_url: `${env.WEB_URL}/app/billing`, webhook_url: `${env.PUBLIC_API_URL}/payments/uddoktapay/webhook`,
  }).catch(async (e) => { await db.payment.update({ where: { id: payment.id }, data: { status: 'FAILED' } }); throw e })
  if (!res.payment_url || !/^https:\/\//.test(res.payment_url)) throw new AppError(502, 'gateway_error', res.message ?? 'The payment gateway refused the request')
  return { paymentId: payment.id, paymentUrl: res.payment_url }
}

export const validGatewayWebhook = async (header: string | undefined) => {
  const key = await getSecret('UDDOKTAPAY_API_KEY')
  return !!key && !!header && safeEqual(header, key)
}

/** Asks the gateway about one invoice and applies the answer. Safe to call any number of times. */
export async function verifyGatewayPayment(invoiceId: string, organizationId?: string): Promise<'APPROVED' | 'PENDING' | 'FAILED'> {
  const v = await uddokta<Verified>('/api/verify-payment', { invoice_id: invoiceId })
  const id = v.metadata?.payment_id
  const payment = id && /^[0-9a-f-]{36}$/i.test(id) ? await db.payment.findFirst({ where: { id, provider: 'UDDOKTAPAY', organizationId } }) : null
  if (!payment) throw notFound('The payment')
  if (payment.status === 'APPROVED') return 'APPROVED'
  if (v.status !== 'COMPLETED') return v.status === 'PENDING' ? 'PENDING' : 'FAILED'
  if (Number(v.amount) + 0.001 < Number(payment.amount)) throw conflict('The paid amount is lower than the price. Please contact support.')
  try {
    await db.payment.update({ where: { id: payment.id }, data: { providerInvoiceId: invoiceId } })
    await approvePayment(payment.id, { note: 'Verified with UddoktaPay', method: v.payment_method ? `uddoktapay:${v.payment_method}` : undefined, reference: v.transaction_id })
  } catch (e) { if (isUniqueViolation(e)) throw conflict('This transaction was already used'); throw e }
  return 'APPROVED'
}
