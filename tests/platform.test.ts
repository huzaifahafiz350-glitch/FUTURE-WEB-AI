import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { assertWebhookUrl, deliverDueWebhooks, MAX_ATTEMPTS, sweepRetention, sweepSubscriptions, verifyWebhook } from '@fwai/core'
import { db } from '@fwai/database'
import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { app, joinTeam, newAccount, newAdmin, newOwner, newUser, say, type Client } from './helpers.ts'

const planId = async (key: string) => (await db.subscriptionPlan.findUniqueOrThrow({ where: { key } })).id
const planOf = async (c: Client) => (await c.call('get', '/usage')).body.plan.key

describe('manual payments', () => {
  it('activates a plan only after an administrator approves', async () => {
    const o = await newOwner('free'), admin = await newAdmin('billing_admin'), ref = `TX${randomUUID().slice(0, 8)}`
    const { id } = (await o.call('post', '/payments/manual', { planId: await planId('business'), periods: 2, method: 'bKash', reference: ref, amount: 1 }).expect(201)).body
    expect(await planOf(o)).toBe('free')
    expect(Number((await db.payment.findUniqueOrThrow({ where: { id } })).amount)).toBe(4980) // Not the amount that the browser sent.
    await o.call('post', `/admin/payments/${id}/approve`).expect(403)
    // Two clicks at once give one subscription and one invoice.
    await Promise.all([admin.call('post', `/admin/payments/${id}/approve`, {}), admin.call('post', `/admin/payments/${id}/approve`, {})])
    expect(await planOf(o)).toBe('business')
    const b = (await o.call('get', '/billing')).body
    expect(b.invoices).toHaveLength(1)
    const days = (new Date(b.subscriptions[0].expiresAt).getTime() - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(59.9); expect(days).toBeLessThan(60.1)
    expect(await db.activityLog.count({ where: { action: 'admin.payment.approved', targetId: id } })).toBeGreaterThan(0)
    // The same transaction cannot pay twice, not even for another workspace.
    const other = await newOwner('free')
    await other.call('post', '/payments/manual', { planId: await planId('starter'), method: 'bkash', reference: ref.toLowerCase() }).expect(409)
  })
  it('can be rejected with a reason', async () => {
    const o = await newOwner('free'), admin = await newAdmin()
    const { id } = (await o.call('post', '/payments/manual', { planId: await planId('starter'), method: 'nagad', reference: `N${randomUUID().slice(0, 8)}` }).expect(201)).body
    await admin.call('post', `/admin/payments/${id}/reject`, {}).expect(400)
    await admin.call('post', `/admin/payments/${id}/reject`, { note: 'No such transaction' }).expect(200)
    await admin.call('post', `/admin/payments/${id}/approve`, {}).expect(409)
    expect(await planOf(o)).toBe('free')
    expect((await o.call('get', '/notifications')).body.items[0]).toMatchObject({ type: 'payment.rejected', body: 'No such transaction' })
  })
})

describe('UddoktaPay', () => {
  let gateway: Server, answer: Record<string, unknown> = {}, asked = 0
  beforeAll(async () => {
    gateway = createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => (raw += c)).on('end', () => {
        const ok = req.headers['rt-uddoktapay-api-key'] === 'gateway-test-key'
        const body = JSON.parse(raw)
        if (req.url === '/api/checkout-v2') answer = { ...answer, metadata: body.metadata, amount: body.amount }
        else asked++
        res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' }).end(JSON.stringify(req.url === '/api/checkout-v2' ? { status: true, payment_url: 'https://pay.example/x' } : { ...answer, invoice_id: body.invoice_id }))
      })
    })
    await new Promise<void>((r) => gateway.listen(4599, '127.0.0.1', r))
  })
  afterAll(() => { gateway.close() })
  const start = async () => { const o = await newOwner('free'); await o.call('post', '/payments/checkout', { planId: await planId('starter') }).expect(201); return o }

  it('never trusts the browser: an unpaid invoice changes nothing', async () => {
    const o = await start()
    answer.status = 'PENDING'
    expect((await o.call('post', '/payments/verify', { invoiceId: 'INV-1', status: 'COMPLETED' }).expect(200)).body.status).toBe('PENDING')
    expect(await planOf(o)).toBe('free')
  })
  it('refuses a lower amount and an invoice of somebody else', async () => {
    const o = await start()
    Object.assign(answer, { status: 'COMPLETED', transaction_id: randomUUID() })
    const other = await newOwner('free')
    await other.call('post', '/payments/verify', { invoiceId: 'INV-2' }).expect(404)
    const amount = answer.amount
    answer.amount = '1.00'
    await o.call('post', '/payments/verify', { invoiceId: 'INV-2' }).expect(409)
    expect(await planOf(o)).toBe('free')
    answer.amount = amount
    await o.call('post', '/payments/verify', { invoiceId: 'INV-2' }).expect(200)
    expect(await planOf(o)).toBe('starter')
  })
  it('accepts the server call only with the right key, and asks the gateway itself', async () => {
    const o = await start()
    Object.assign(answer, { status: 'COMPLETED', transaction_id: randomUUID() })
    const hook = (key: string) => request(app).post('/api/payments/uddoktapay/webhook').set('RT-UDDOKTAPAY-API-KEY', key).send({ invoice_id: 'INV-3', status: 'COMPLETED' })
    await hook('wrong').expect(401)
    expect(await planOf(o)).toBe('free')
    const before = asked
    await hook('gateway-test-key').expect(200)
    await hook('gateway-test-key').expect(200)
    expect(asked).toBe(before + 2)
    expect(await planOf(o)).toBe('starter')
    expect(await db.invoice.count({ where: { organizationId: o.orgId } })).toBe(1)
  })
})

it('ends subscriptions on time and warns before', async () => {
  const o = await newOwner('starter')
  const set = (ms: number) => db.subscription.updateMany({ where: { organizationId: o.orgId, status: 'ACTIVE' }, data: { expiresAt: new Date(Date.now() + ms) } })
  await set(2 * 86_400_000)
  await sweepSubscriptions(); await sweepSubscriptions()
  expect(await db.notification.count({ where: { userId: o.userId, type: 'subscription.expiring' } })).toBe(1)
  await set(-1000)
  await sweepSubscriptions()
  expect(await db.subscription.count({ where: { organizationId: o.orgId, status: 'EXPIRED' } })).toBe(1)
  await sweepRetention()
})

describe('API keys', () => {
  let o: Client, key: string, id: string, conv: string
  const api = (method: 'get' | 'post', path: string, k = key) => request(app)[method](`/api/v1${path}`).set('authorization', `Bearer ${k}`)
  beforeAll(async () => {
    o = await newOwner()
    conv = (await say((await newAccount(o.orgId)).id, 'hello')).conversationId
    ;({ key, id } = (await o.call('post', '/api-keys', { name: 'CRM', scopes: ['conversations:read', 'messages:send'], expiresInDays: 30 }).expect(201)).body)
  })
  it('is stored as a hash and shown once', async () => {
    const row = await db.apiKey.findUniqueOrThrow({ where: { id } })
    expect(JSON.stringify(row)).not.toContain(key)
    expect(JSON.stringify((await o.call('get', '/api-keys')).body)).not.toMatch(new RegExp(`${key}|${row.keyHash}`))
  })
  it('works within its permissions and its workspace', async () => {
    expect((await api('get', '/conversations').expect(200)).body.data[0].id).toBe(conv)
    await api('get', '/contacts').expect(403)
    await api('post', `/conversations/${conv}/messages`).send({ text: 'From the API' }).expect(202)
    const other = await newOwner(), theirs = (await say((await newAccount(other.orgId)).id, 'hello')).conversationId
    await api('post', `/conversations/${theirs}/messages`).send({ text: 'x' }).expect(404)
    await api('get', '/conversations', 'fwai_live_wrongwrongwrongwrongwrong').expect(401)
    await db.conversation.update({ where: { id: conv }, data: { lastIncomingAt: new Date(Date.now() - 2 * 86_400_000) } })
    await api('post', `/conversations/${conv}/messages`).send({ text: 'late' }).expect(409)
  })
  it('writes logs, and has a rate limit, an expiry and a stop button', async () => {
    const k = (await o.call('post', '/api-keys', { name: 'Slow', scopes: ['usage:read'], expiresInDays: null, rateLimitPerMin: 2 }).expect(201)).body
    await api('get', '/usage', k.key).expect(200); await api('get', '/usage', k.key).expect(200); await api('get', '/usage', k.key).expect(429)
    await vi.waitFor(async () => expect(await db.apiLog.count({ where: { apiKeyId: k.id } })).toBe(3))
    await db.apiKey.update({ where: { id: k.id }, data: { expiresAt: new Date(0) } })
    await api('get', '/usage', k.key).expect(401)
    await o.call('delete', `/api-keys/${id}`).expect(200)
    await api('get', '/conversations').expect(401)
  })
  it('needs a plan with API access', async () => { const s = await newOwner('starter'); await s.call('post', '/api-keys', { name: 'x', scopes: ['usage:read'], expiresInDays: null }).expect(402) })
})

describe('webhooks', () => {
  let server: Server, url: string, status = 200
  const got: { headers: Record<string, unknown>; body: string }[] = []
  beforeAll(async () => {
    server = createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)).on('end', () => { got.push({ headers: req.headers, body: b }); res.writeHead(status).end() }) })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`
  })
  afterAll(() => { server.close() })
  it('delivers signed events of the chosen kinds and retries failures', async () => {
    const o = await newOwner(), acc = (await newAccount(o.orgId)).id
    const { id, secret } = (await o.call('post', '/webhooks', { url, events: ['message.received', 'human.handover'] }).expect(201)).body
    expect(JSON.stringify((await o.call('get', '/webhooks')).body)).not.toContain(secret)
    await say(acc, 'I want to talk to a human')
    await deliverDueWebhooks()
    expect(got.map((g) => g.headers['x-fwai-event']).sort()).toEqual(['human.handover', 'message.received'])
    for (const g of got) expect(verifyWebhook(secret, String(g.headers['x-fwai-signature']), g.body)).toBe(true)

    status = 500
    await say(acc, 'second message')
    for (let i = 0; i < MAX_ATTEMPTS; i++) { await db.webhookDelivery.updateMany({ where: { webhookId: id, status: 'PENDING' }, data: { nextAttemptAt: new Date(0) } }); await deliverDueWebhooks() }
    const [failed] = (await o.call('get', '/webhook-deliveries')).body.items
    expect(failed).toMatchObject({ status: 'FAILED', attempts: MAX_ATTEMPTS, responseStatus: 500 })
    status = 200
    await o.call('post', `/webhook-deliveries/${failed.id}/retry`).expect(200)
    await deliverDueWebhooks()
    expect((await o.call('get', '/webhook-deliveries')).body.items[0].status).toBe('SUCCESS')
  })
  it('cannot be aimed at the inside of our network in production', () => {
    for (const u of ['http://example.com', 'https://127.0.0.1/x', 'https://localhost', 'https://169.254.169.254/latest', 'https://[::1]/', 'https://[::ffff:127.0.0.1]/', 'https://db.internal', 'https://u:p@example.com']) expect(() => assertWebhookUrl(u, false), u).toThrow()
    expect(() => assertWebhookUrl('https://example.com/hook', false)).not.toThrow()
  })
})

describe('white label and uploads', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)])
  const upload = (c: Client, data: Buffer, type: string) => request(app).post('/api/files?purpose=branding').set({ cookie: c.cookie, 'x-csrf-token': c.csrf, 'x-org-id': c.orgId, 'content-type': type }).send(data)
  it('shows branding on the login page only while the plan allows it', async () => {
    const o = await newOwner(), admin = await newAdmin()
    const file = (await upload(o, png, 'image/png').expect(201)).body.id
    await o.call('put', '/white-label', { workspaceName: 'Karim Agency', primaryColor: '#123456', logoFileId: file }).expect(200)
    const slug = (await db.organization.findUniqueOrThrow({ where: { id: o.orgId } })).slug
    const brand = async () => (await request(app).get(`/api/public/branding?workspace=${slug}`)).body.branding
    expect(await brand()).toMatchObject({ name: 'Karim Agency', logo: `/api/public/files/${file}` })
    expect(JSON.stringify(await brand())).not.toContain(o.orgId)
    await request(app).get(`/api/public/files/${file}`).expect(200).expect('content-type', /image\/png/)
    await admin.call('post', `/admin/white-label/${o.orgId}`, { blocked: true }).expect(200)
    expect(await brand()).toBeNull()
    await o.call('put', '/white-label', { workspaceName: 'x' }).expect(403)
    await (await newOwner('starter')).call('put', '/white-label', { workspaceName: 'x' }).expect(402)
  })
  it('accepts real images only, whatever the header says', async () => {
    const o = await newOwner()
    await upload(o, Buffer.from('<svg onload="alert(1)">'), 'image/png').expect(400)
    await upload(o, Buffer.from('<html>'), 'image/jpeg').expect(400)
    await upload(o, Buffer.concat([png, Buffer.alloc(1_100_000)]), 'image/png').expect(413)
  })
  it('does not switch on a domain without the DNS record', async () => {
    const o = await newOwner()
    const { token } = (await o.call('put', '/white-label/domain', { domain: 'app.example.invalid' }).expect(200)).body
    expect(token).toMatch(/^fwai-verify=/)
    await o.call('post', '/white-label/domain/verify').expect(409)
    expect((await request(app).get('/api/public/branding?host=app.example.invalid')).body.branding).toBeNull()
  })
})

describe('Super Admin panel', () => {
  let root: Client, o: Client
  beforeAll(async () => { root = await newAdmin(); o = await newOwner('free') })
  it('is closed to everybody else', async () => {
    for (const p of ['/overview', '/users', '/organizations', '/payments', '/settings', '/activity', '/monitoring/errors', '/roles']) await o.call('get', `/admin${p}`).expect(403)
    await request(app).get('/api/admin/users').expect(401)
  })
  it('gives each administrator role its own part only', async () => {
    const [support, billing, tech] = [await newAdmin('support_admin'), await newAdmin('billing_admin'), await newAdmin('technical_admin')]
    const see = async (c: Client) => Object.fromEntries(await Promise.all(['tickets', 'payments', 'monitoring/errors', 'settings', 'roles', 'users'].map(async (p) => [p, (await c.call('get', `/admin/${p}`)).status])))
    expect(await see(support)).toEqual({ tickets: 200, payments: 403, 'monitoring/errors': 403, settings: 403, roles: 403, users: 200 })
    expect(await see(billing)).toEqual({ tickets: 403, payments: 200, 'monitoring/errors': 403, settings: 403, roles: 403, users: 403 })
    expect(await see(tech)).toEqual({ tickets: 403, payments: 403, 'monitoring/errors': 200, settings: 200, roles: 403, users: 403 })
    await tech.call('put', '/admin/settings/secrets/UDDOKTAPAY_API_KEY', { value: 'my-own-gateway' }).expect(403)
  })
  it('lets only a Super Admin make a Super Admin', async () => {
    const roles = (await root.call('get', '/admin/roles')).body.roles as { id: string; key: string }[]
    const superId = roles.find((r) => r.key === 'super_admin')!.id
    const { id } = (await root.call('post', '/admin/roles', { name: 'HR', permissions: ['admin.roles.manage', 'admin.overview'] }).expect(201)).body
    const hr = await newUser(), someone = await newUser()
    await root.call('post', '/admin/admins', { email: hr.email, roleId: id }).expect(200)
    await hr.call('post', '/admin/admins', { email: someone.email, roleId: superId }).expect(403)
    await hr.call('post', '/admin/admins', { email: root.email, roleId: null }).expect(403)
    await hr.call('post', '/admin/roles', { name: 'Boss', permissions: ['admin.users.delete'] }).expect(403)
    await hr.call('post', '/admin/admins', { email: hr.email, roleId: superId }).expect(409)
    await root.call('post', '/admin/admins', { email: someone.email, roleId: superId }).expect(200)
    await someone.call('get', '/admin/settings').expect(200)
  })
  it('suspends, activates and deletes users', async () => {
    const u = await newOwner('free')
    await root.call('post', `/admin/users/${u.userId}/status`, { status: 'SUSPENDED' }).expect(200)
    await u.call('get', '/overview').expect(401)
    await request(app).post('/api/auth/login').send({ email: u.email, password: 'correct-horse-9' }).expect(403)
    await root.call('post', `/admin/users/${u.userId}/status`, { status: 'ACTIVE' }).expect(200)
    await say((await newAccount(u.orgId)).id, 'hello')
    await root.call('delete', `/admin/users/${u.userId}`, { confirm: 'wrong' }).expect(400)
    await root.call('delete', `/admin/users/${u.userId}`, { confirm: u.email }).expect(200)
    expect(await db.organization.count({ where: { id: u.orgId } })).toBe(0)
    expect(await db.message.count({ where: { organizationId: u.orgId } })).toBe(0)
    await root.call('delete', `/admin/users/${root.userId}`, { confirm: root.email }).expect(409)
  })
  it('manages plans, custom limits and extensions', async () => {
    const plan = { key: `gold-${randomUUID().slice(0, 6)}`, name: 'Gold', description: '', price: 100, limits: { AI_REQUESTS: 5, AI_TOKENS: -1, INCOMING_MESSAGES: 5, PROCESSED_MESSAGES: 5, WHATSAPP_CONNECTIONS: 1, TEAM_MEMBERS: 1, API_REQUESTS: 0, WEBHOOK_EVENTS: 0 }, features: { faq: true } }
    const { id } = (await root.call('post', '/admin/plans', plan).expect(201)).body
    await root.call('post', `/admin/organizations/${o.orgId}/plan`, { planId: id }).expect(200)
    await root.call('put', `/admin/plans/${id}`, { ...plan, limits: { ...plan.limits, AI_REQUESTS: 9 } }).expect(200)
    const limit = async () => (await o.call('get', '/usage')).body.metrics.find((m: { metric: string }) => m.metric === 'AI_REQUESTS').limit
    expect(await limit()).toBe(9)
    await root.call('put', `/admin/organizations/${o.orgId}/limits`, { limits: { AI_REQUESTS: 77 }, features: { whiteLabel: true } }).expect(200)
    expect(await limit()).toBe(77)
    expect((await o.call('get', '/usage')).body.features.whiteLabel).toBe(true)
    await root.call('post', `/admin/organizations/${o.orgId}/extend`, { days: 10 }).expect(200)
    await root.call('delete', `/admin/plans/${id}`).expect(409)
    await root.call('delete', `/admin/plans/${await planId('free')}`).expect(409)
  })
  it('hides customer messages unless the workspace allows a look, and records each look', async () => {
    const c = await newOwner(), support = await newAdmin('support_admin')
    const { conversationId } = await say((await newAccount(c.orgId)).id, 'my private question')
    const path = `/admin/organizations/${c.orgId}/support-conversations`
    await support.call('get', path).expect(403)
    await root.call('get', path).expect(403)
    await c.call('post', '/support-access', { hours: 1 }).expect(201)
    expect((await support.call('get', `${path}?conversation=${conversationId}`).expect(200)).text).toContain('my private question')
    expect((await c.call('get', '/activity')).text).toContain('admin.support_access.viewed')
    await c.call('delete', '/support-access').expect(200)
    await support.call('get', path).expect(403)
  })
  it('stores provider keys encrypted and never returns them', async () => {
    await root.call('put', '/admin/settings/secrets/GEMINI_API_KEY', { value: 'AIza-super-secret-1234' }).expect(200)
    const res = await root.call('get', '/admin/settings')
    expect(res.text).not.toContain('super-secret')
    expect(res.body.secrets.GEMINI_API_KEY).toMatchObject({ configured: true, source: 'panel', hint: '…1234' })
    expect(JSON.stringify(await db.systemSecret.findMany())).not.toContain('super-secret')
    await root.call('put', '/admin/settings/secrets/GEMINI_API_KEY', { value: null }).expect(200)
  })
  it('pauses everybody except administrators during maintenance', async () => {
    await root.call('patch', '/admin/settings', { maintenanceMode: true }).expect(200)
    try { await o.call('get', '/overview').expect(503) } finally { await root.call('patch', '/admin/settings', { maintenanceMode: false }).expect(200) }
    await o.call('get', '/overview').expect(200)
  })
  it('cannot rewrite the audit log', async () => {
    await expect(db.activityLog.updateMany({ data: { actorName: 'x' } })).rejects.toThrow(/append-only/)
    await expect(db.activityLog.deleteMany()).rejects.toThrow(/append-only/)
  })
  it('counts real numbers', async () => {
    const a = (await root.call('get', '/admin/overview').expect(200)).body
    expect(a.totalUsers).toBe(await db.user.count())
    expect(a.organizations).toBe(await db.organization.count())
    const s = (await root.call('get', '/admin/analytics').expect(200)).body.series
    expect(s.at(-1).total_users).toBe(a.totalUsers)
    expect(s.at(-1).revenue).toBeGreaterThan(0)
    await root.call('get', '/admin/analytics/export').expect(200).expect('content-type', /csv/)
  })
})

it('analytics count what really happened', async () => {
  const o = await newOwner(), acc = (await newAccount(o.orgId)).id
  await say(acc, 'hi', '8801700000011'); await say(acc, 'I want to talk to a human', '8801700000012')
  const t = (await o.call('get', '/analytics').expect(200)).body
  expect(t.totals).toMatchObject({ conversations: 2, incoming: 2, automatic: 2, human: 0, handovers: 1 })
  expect(t.series.at(-1)).toMatchObject({ incoming: 2, conversations: 2, new_conversations: 2 })
  await o.call('get', '/analytics?group=month').expect(200)
  await o.call('get', '/analytics?group=week&from=2026-01-01&to=2026-03-01').expect(200)
  await o.call('get', '/analytics?from=2020-01-01&to=2026-01-01').expect(400)
})

it('support tickets go back and forth', async () => {
  const o = await newOwner(), staff = await newAdmin('support_admin'), viewer = await joinTeam(o, 'viewer')
  await viewer.call('get', '/tickets').expect(403)
  const { id } = (await o.call('post', '/tickets', { subject: 'QR problem', category: 'WhatsApp connection', body: 'The code does not load' }).expect(201)).body
  await staff.call('post', `/admin/tickets/${id}/messages`, { body: 'Please try again' }).expect(201)
  expect((await o.call('get', `/tickets/${id}`)).body).toMatchObject({ status: 'PENDING', priority: 'HIGH', messages: [{ isStaff: false }, { isStaff: true }] })
  await staff.call('patch', `/admin/tickets/${id}`, { status: 'CLOSED' }).expect(200)
  await o.call('post', `/tickets/${id}/messages`, { body: 'Thanks' }).expect(409)
})
