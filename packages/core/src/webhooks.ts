import { lookup as dnsLookup } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'
import { env } from '@fwai/config'
import { db } from '@fwai/database'
import type { WebhookEvent } from '@fwai/shared'
import { decryptText, hmac, safeEqual } from './crypto.ts'
import { badRequest, recordError } from './log.ts'
import { consume, getEntitlements } from './usage.ts'

const blocked = new BlockList()
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]] as const) blocked.addSubnet(net, bits, 'ipv4')
for (const [net, bits] of [['::', 96], ['64:ff9b::', 96], ['100::', 64], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) blocked.addSubnet(net, bits, 'ipv6')

export function isPrivateAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1]
  if (mapped) return isPrivateAddress(mapped)
  const v = isIP(ip)
  // IPv4 hidden in hexadecimal form (::ffff:7f00:1) has no reason to be here.
  if (v === 6 && /^::ffff:/i.test(ip)) return true
  return v === 0 || blocked.check(ip, v === 6 ? 'ipv6' : 'ipv4')
}

export function assertWebhookUrl(raw: string, allowPrivate = env.WEBHOOK_ALLOW_PRIVATE) {
  const url = new URL(raw)
  if (allowPrivate) return
  if (url.protocol !== 'https:') throw badRequest('Webhook URLs must start with https://')
  if (url.username || url.password) throw badRequest('Remove the username and password from the URL')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (host === 'localhost' || /\.(localhost|local|internal)$/.test(host) || (isIP(host) && isPrivateAddress(host))) throw badRequest('This address is not reachable from the internet')
}

/** The address is checked at connect time, so a DNS answer that changes after validation is still refused. */
const guardedLookup: typeof dnsLookup = ((host: string, options: object, cb: (e: Error | null, ...r: unknown[]) => void) => {
  dnsLookup(host, { ...options, all: true }, (err, addresses) => {
    if (err) return cb(err)
    if (!env.WEBHOOK_ALLOW_PRIVATE && addresses.some((a) => isPrivateAddress(a.address))) return cb(new Error('Blocked: the host resolves to a private address'))
    if ((options as { all?: boolean }).all) return cb(null, addresses)
    cb(null, addresses[0]!.address, addresses[0]!.family)
  })
}) as never

export const signWebhook = (secret: string, timestamp: number, body: string) => `t=${timestamp},v1=${hmac(secret, `${timestamp}.${body}`)}`
/** What a receiver does. Exported for tests and for the documentation. */
export function verifyWebhook(secret: string, header: string, body: string, toleranceSec = 300, now = Date.now()) {
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=') as [string, string]))
  const t = Number(parts.t)
  return Number.isFinite(t) && Math.abs(now / 1000 - t) <= toleranceSec && safeEqual(parts.v1 ?? '', hmac(secret, `${t}.${body}`))
}

function post(url: string, body: string, headers: Record<string, string>, timeoutMs = 10_000): Promise<number> {
  assertWebhookUrl(url)
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const req = (u.protocol === 'https:' ? https : http).request(u, { method: 'POST', headers: { ...headers, 'content-length': Buffer.byteLength(body) }, lookup: guardedLookup, agent: false }, (res) => {
      res.destroy() // Only the status matters. Redirects are not followed.
      clearTimeout(timer)
      resolve(res.statusCode ?? 0)
    })
    const timer = setTimeout(() => req.destroy(new Error(`No answer within ${timeoutMs / 1000} seconds`)), timeoutMs)
    req.on('error', (e) => { clearTimeout(timer); reject(e) })
    req.end(body)
  })
}

/** Queues an event for every matching webhook. Delivery happens in the background. */
export async function emitWebhook(organizationId: string, event: WebhookEvent, data: Record<string, unknown>) {
  const hooks = await db.webhook.findMany({ where: { organizationId, enabled: true, events: { has: event } }, select: { id: true } })
  if (!hooks.length) return
  const e = await getEntitlements(organizationId)
  if (!e.features.webhooks) return
  for (const hook of hooks) {
    if (!(await consume(organizationId, 'WEBHOOK_EVENTS', 1, { limit: e.limits.WEBHOOK_EVENTS }))) return
    await db.webhookDelivery.create({ data: { organizationId, webhookId: hook.id, event, payload: JSON.parse(JSON.stringify(data)) } })
  }
}

const BACKOFF_MIN = [1, 5, 30, 120, 720]
export const MAX_ATTEMPTS = BACKOFF_MIN.length + 1

/** Sends due deliveries. The claim skips locked rows, so several API instances can run it together. */
export async function deliverDueWebhooks(batch = 20): Promise<number> {
  const claimed = await db.$queryRaw<{ id: string }[]>`
    UPDATE webhook_deliveries SET attempts = attempts + 1, next_attempt_at = now() + interval '2 minutes'
    WHERE id IN (SELECT id FROM webhook_deliveries WHERE status = 'PENDING' AND next_attempt_at <= now() ORDER BY next_attempt_at LIMIT ${batch} FOR UPDATE SKIP LOCKED)
    RETURNING id`
  await Promise.all(claimed.map(async ({ id }) => {
    const d = await db.webhookDelivery.findUnique({ where: { id }, include: { webhook: true } })
    if (!d) return
    const started = Date.now()
    let responseStatus: number | null = null, error: string | null = null
    try {
      if (!d.webhook.enabled) throw new Error('The webhook is switched off')
      const body = JSON.stringify({ id: d.id, event: d.event, createdAt: d.createdAt, data: d.payload })
      const secret = decryptText(d.webhook.secretCipher, `webhook:${d.organizationId}`)
      responseStatus = await post(d.webhook.url, body, {
        'content-type': 'application/json', 'user-agent': 'FutureWebAI-Webhooks/1.0', 'x-fwai-event': d.event, 'x-fwai-delivery': d.id,
        'x-fwai-signature': signWebhook(secret, Math.floor(Date.now() / 1000), body),
      })
      if (responseStatus < 200 || responseStatus > 299) error = `The server answered ${responseStatus}`
    } catch (e) { error = (e as Error).message }
    const wait = BACKOFF_MIN[d.attempts - 1]
    await db.webhookDelivery.update({
      where: { id },
      data: {
        status: !error ? 'SUCCESS' : wait ? 'PENDING' : 'FAILED', responseStatus, error, durationMs: Date.now() - started,
        nextAttemptAt: error && wait ? new Date(Date.now() + wait * 60_000) : null,
      },
    }).catch((e) => recordError('webhook', e, d.organizationId))
  }))
  return claimed.length
}
