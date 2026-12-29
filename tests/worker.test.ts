import { randomUUID } from 'node:crypto'
import { db } from '@fwai/database'
import { afterEach, describe, expect, it } from 'vitest'
import { Manager } from '../apps/whatsapp-worker/src/manager.ts'
import type { MockAdapter } from '../apps/whatsapp-worker/src/mock.ts'
import { SessionStore } from '../apps/whatsapp-worker/src/session-store.ts'
import { newOwner, until, type Client } from './helpers.ts'

const managers: Manager[] = []
const worker = async (max?: number) => { const m = new Manager(`w-${randomUUID().slice(0, 8)}`, max); managers.push(m); await m.start({ tickMs: 200 }); return m }
afterEach(async () => { await Promise.all(managers.splice(0).map((m) => m.stop())); await db.whatsappAccount.deleteMany() })
const row = (id: string) => db.whatsappAccount.findUniqueOrThrow({ where: { id } })
const add = async (o: Client) => (await o.call('post', '/connections', { label: 'Shop', acceptRisk: true }).expect(201)).body.id as string
const status = (id: string, s: string) => until(async () => (await row(id)).status === s && row(id))
const scan = async (o: Client, id: string) => { await status(id, 'QR'); await o.call('post', `/connections/${id}/simulate`, { action: 'scan' }).expect(200); return status(id, 'CONNECTED') }
const adapter = (m: Manager, id: string) => m.running.get(id)!.adapter as MockAdapter

describe('WhatsApp worker', () => {
  it('shows a QR code, connects, receives, answers, and stores the login encrypted', async () => {
    const o = await newOwner(), m = await worker(), id = await add(o)
    await status(id, 'QR')
    const qr = (await o.call('get', `/connections/${id}/qr`)).body
    expect(qr.image).toMatch(/^data:image\/png/)
    expect(await scan(o, id)).toMatchObject({ qr: null, workerId: m.workerId })
    const s = await db.whatsappSession.findFirstOrThrow({ where: { accountId: id } })
    expect(Buffer.from(s.ciphertext).toString('latin1')).not.toContain('mock')

    await o.call('post', `/connections/${id}/simulate`, { action: 'message', text: 'hello', phone: '8801911111111' }).expect(200)
    const c = await until(() => db.conversation.findFirst({ where: { accountId: id }, include: { messages: true } }))
    await until(async () => (await db.message.count({ where: { conversationId: c.id, direction: 'OUT', status: 'SENT' } })) === 1)
    await o.call('post', `/conversations/${c.id}/messages`, { text: 'From the inbox' }).expect(201)
    await until(async () => adapter(m, id).sent.length === 2)
    expect(adapter(m, id).sent[1]).toMatchObject({ to: '8801911111111@s.whatsapp.net', text: 'From the inbox' })
  })
  it('reconnects after a restart without a new QR code', async () => {
    const o = await newOwner(), first = await worker(), id = await add(o)
    await scan(o, id)
    await first.stop()
    const second = await worker()
    await until(async () => { const r = await row(id); return r.status === 'CONNECTED' && r.workerId === second.workerId })
  })
  it('never runs one number on two workers, and takes over from a crashed one', async () => {
    const o = await newOwner(), a = await worker(), b = await worker(), id = await add(o)
    await scan(o, id)
    expect([a, b].filter((m) => m.running.has(id))).toHaveLength(1)
    const [holder, other] = a.running.has(id) ? [a, b] : [b, a]
    await db.whatsappAccount.update({ where: { id }, data: { workerId: 'dead', leaseExpiresAt: new Date(Date.now() - 1000) } })
    await until(async () => (await row(id)).workerId !== 'dead' && (await row(id)).status === 'CONNECTED')
    await until(async () => [holder, other].filter((m) => m.running.has(id)).length === 1)
  })
  it('disconnects with the login saved, and unlinks with everything deleted', async () => {
    const o = await newOwner(), m = await worker(), id = await add(o)
    await scan(o, id)
    await o.call('post', `/connections/${id}/disconnect`).expect(200)
    await status(id, 'DISCONNECTED')
    expect(await db.whatsappSession.count({ where: { accountId: id } })).toBe(1)
    await o.call('post', `/connections/${id}/connect`).expect(200)
    await status(id, 'CONNECTED')
    await o.call('post', `/connections/${id}/logout`).expect(200)
    await status(id, 'LOGGED_OUT')
    expect(await db.whatsappSession.count({ where: { accountId: id } })).toBe(0)
    expect(m.running.has(id)).toBe(false)
    await until(async () => (await row(id)).workerId === null)
    await o.call('delete', `/connections/${id}`).expect(200)
  })
  it('shows a failed message and sends it again on request, with the same id', async () => {
    const o = await newOwner(), m = await worker(), id = await add(o)
    await scan(o, id)
    adapter(m, id).receive({ phone: '8801922222222', name: 'A', text: 'hello' })
    const c = await until(() => db.conversation.findFirst({ where: { accountId: id } }))
    await until(async () => adapter(m, id).sent.length === 1)
    adapter(m, id).failNext = 1
    const msg = (await o.call('post', `/conversations/${c.id}/messages`, { text: 'again' }).expect(201)).body
    await until(async () => (await db.message.findUniqueOrThrow({ where: { id: msg.id } })).status === 'FAILED')
    await o.call('post', `/conversations/${c.id}/messages/${msg.id}/retry`).expect(200)
    await until(async () => adapter(m, id).sent.some((s) => s.externalId === msg.externalId))
  })
  it('stops numbers that the plan does not cover', async () => {
    const o = await newOwner('business')
    const [a, b] = [await add(o), await add(o)]
    await db.organization.update({ where: { id: o.orgId }, data: { customLimits: { limits: { WHATSAPP_CONNECTIONS: 1 } } } })
    await worker()
    await status(a, 'QR')
    expect((await status(b, 'ERROR')).lastError).toMatch(/plan does not cover/)
  })
  it('cannot read a login that was moved to another workspace', async () => {
    const o = await newOwner(), x = await newOwner()
    const [a, b] = [await db.whatsappAccount.create({ data: { organizationId: o.orgId, label: 'a', provider: 'MOCK' } }), await db.whatsappAccount.create({ data: { organizationId: x.orgId, label: 'b', provider: 'MOCK' } })]
    await new SessionStore(o.orgId, a.id).write([['creds', 'secret']])
    const { ciphertext } = await db.whatsappSession.findFirstOrThrow({ where: { accountId: a.id } })
    await db.whatsappSession.create({ data: { organizationId: x.orgId, accountId: b.id, dataKey: 'creds', ciphertext } })
    await expect(new SessionStore(x.orgId, b.id).read(['creds'])).rejects.toThrow()
  })
})
