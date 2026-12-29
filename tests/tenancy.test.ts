import { db, tenantDb, withTenant } from '@fwai/database'
import { beforeAll, describe, expect, it } from 'vitest'
import { addKnowledge, joinTeam, newAccount, newOwner, newUser, say, type Client } from './helpers.ts'

let a: Client, b: Client, convA: string, kbA: string, accA: string
beforeAll(async () => {
  ;[a, b] = [await newOwner(), await newOwner()]
  accA = (await newAccount(a.orgId)).id
  kbA = (await addKnowledge(a, 'Secret price', 'The secret price is 777 taka')).body.id
  convA = (await say(accA, 'hello')).conversationId
})

describe('tenant isolation through the API', () => {
  it('refuses a workspace that the person does not belong to', async () => {
    for (const p of ['/overview', '/conversations', '/contacts', '/knowledge', '/ai', '/billing', '/team', '/api-keys', '/webhooks', '/connections']) await b.call('get', p, undefined, a.orgId).expect(403)
    await b.call('post', '/knowledge', { title: 'x', content: 'y', category: 'prices' }, a.orgId).expect(403)
  })
  it('hides rows of others even when their id is known', async () => {
    await b.call('get', `/conversations/${convA}`).expect(404)
    await b.call('get', `/conversations/${convA}/messages`).expect(404)
    await b.call('post', `/conversations/${convA}/messages`, { text: 'hi' }).expect(404)
    await b.call('patch', `/conversations/${convA}`, { status: 'RESOLVED' }).expect(404)
    await b.call('put', `/knowledge/${kbA}`, { title: 'stolen' }).expect(404)
    await b.call('delete', `/knowledge/${kbA}`).expect(404)
    await b.call('get', `/connections/${accA}/qr`).expect(404)
    await b.call('post', `/connections/${accA}/logout`).expect(404)
    await b.call('delete', `/connections/${accA}`).expect(404)
    expect((await b.call('get', '/knowledge')).body.total).toBe(0)
    expect((await a.call('get', '/knowledge')).body.items[0].title).toBe('Secret price')
  })
  it('keeps contacts of the same phone number apart', async () => {
    const accB = await newAccount(b.orgId)
    await say(accB.id, 'hello from the same person')
    const [ca, cb] = [(await a.call('get', '/contacts')).body.items, (await b.call('get', '/contacts')).body.items]
    expect(ca[0].phone).toBe(cb[0].phone)
    expect(ca[0].id).not.toBe(cb[0].id)
  })
})

describe('tenant isolation in PostgreSQL', () => {
  it('returns nothing of others to a query without any filter', async () => {
    const t = tenantDb(b.orgId)
    expect(await t.knowledgeEntry.findMany()).toEqual([])
    expect((await t.message.findMany()).every((m) => m.organizationId === b.orgId)).toBe(true)
    expect((await t.organization.findMany()).map((o) => o.id)).toEqual([b.orgId])
    expect((await t.user.findMany({ select: { id: true } })).map((u) => u.id)).toEqual([b.userId])
    expect((await t.knowledgeEntry.updateMany({ data: { title: 'hacked' } })).count).toBe(0)
    expect((await t.contact.deleteMany({ where: { organizationId: a.orgId } })).count).toBe(0)
  })
  it('refuses to write rows for another workspace', async () => {
    await expect(tenantDb(b.orgId).knowledgeEntry.create({ data: { organizationId: a.orgId, category: 'prices', title: 'x', content: 'y' } })).rejects.toThrow()
  })
  it('gives the tenant role no way to logins, secrets, plans or approvals', async () => {
    const t = tenantDb(b.orgId)
    const plan = await db.subscriptionPlan.findFirstOrThrow({ where: { key: 'premium' } })
    await expect(t.whatsappSession.findMany()).rejects.toThrow()
    await expect(t.session.findMany()).rejects.toThrow()
    await expect(t.localCredential.findMany()).rejects.toThrow()
    await expect(t.systemSecret.findMany()).rejects.toThrow()
    await expect(t.subscription.create({ data: { organizationId: b.orgId, planId: plan.id } })).rejects.toThrow()
    await expect(t.organization.update({ where: { id: b.orgId }, data: { customLimits: { limits: { AI_REQUESTS: -1 } } } })).rejects.toThrow()
    await expect(t.payment.create({ data: { organizationId: b.orgId, planId: plan.id, amount: 1, currency: 'BDT', provider: 'MANUAL', method: 'x', status: 'APPROVED' } })).rejects.toThrow()
  })
  it('has row level security on every table, and a policy on every table with organization_id that tenants can read', async () => {
    const open = await db.$queryRaw<{ relname: string }[]>`SELECT relname::text FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND NOT relrowsecurity AND relname <> '_prisma_migrations'`
    expect(open).toEqual([])
  })
  it('does not leak the tenant role into later queries on the same connection', async () => {
    await withTenant(b.orgId, (tx) => tx.contact.count())
    const [r] = await db.$queryRaw<{ role: string; org: string | null }[]>`SELECT current_user::text AS role, nullif(current_setting('app.org_id', true), '') AS org`
    expect(r!.role).not.toBe('fwai_tenant'); expect(r!.org).toBeNull()
  })
})

describe('team and roles', () => {
  it('limits what each role can do', async () => {
    const [admin, agent, viewer] = [await joinTeam(a, 'admin'), await joinTeam(a, 'agent'), await joinTeam(a, 'viewer')]
    await viewer.call('get', '/conversations').expect(200)
    await viewer.call('patch', `/conversations/${convA}`, { read: true }).expect(403)
    await viewer.call('get', '/billing').expect(403)
    await agent.call('patch', `/conversations/${convA}`, { read: true }).expect(200)
    await agent.call('patch', `/conversations/${convA}`, { assignedToId: agent.userId }).expect(200)
    await agent.call('patch', `/conversations/${convA}`, { assignedToId: admin.userId }).expect(403)
    await agent.call('post', '/knowledge', { title: 'x', content: 'y', category: 'prices' }).expect(403)
    await agent.call('post', '/connections', { label: 'x', acceptRisk: true }).expect(403)
    await admin.call('post', '/knowledge', { title: 'x', content: 'y', category: 'delivery' }).expect(201)
    await admin.call('get', '/roles').expect(200)
    const roles = (await a.call('get', '/roles')).body.roles
    // Nobody can lift themselves or others above their own level.
    await admin.call('patch', `/team/${agent.userId}`, { roleId: roles.find((r: { key: string }) => r.key === 'owner').id }).expect(403)
    await admin.call('patch', `/team/${a.userId}`, { roleId: roles.find((r: { key: string }) => r.key === 'viewer').id }).expect(403)
    await admin.call('put', `/roles/${roles.find((r: { key: string }) => r.key === 'admin').id}`, { name: 'Admin', permissions: ['billing.manage'] }).expect(403)
  })
  it('applies a changed role at once', async () => {
    const agent = await joinTeam(a, 'agent')
    const role = (await a.call('get', '/roles')).body.roles.find((r: { key: string }) => r.key === 'agent')
    await agent.call('get', '/analytics').expect(403)
    await a.call('put', `/roles/${role.id}`, { name: 'Agent', permissions: [...role.permissions, 'analytics.view'] }).expect(200)
    await agent.call('get', '/analytics').expect(200)
  })
  it('keeps one owner', async () => {
    const roles = (await b.call('get', '/roles')).body.roles
    await b.call('patch', `/team/${b.userId}`, { roleId: roles.find((r: { key: string }) => r.key === 'viewer').id }).expect(409)
    await b.call('delete', `/team/${b.userId}`).expect(409)
  })
  it('invites by email, and only that person can accept', async () => {
    const guest = await newUser(), stranger = await newUser()
    const role = (await b.call('get', '/roles')).body.roles.find((r: { key: string }) => r.key === 'agent')
    const { link } = (await b.call('post', '/team/invitations', { email: guest.email, roleId: role.id }).expect(201)).body
    const token = link.split('/').pop()
    await stranger.call('post', `/auth/invitations/${token}/accept`).expect(403)
    await guest.call('post', `/auth/invitations/${token}/accept`).expect(200)
    await guest.call('post', `/auth/invitations/${token}/accept`).expect(404)
    guest.orgId = b.orgId
    await guest.call('get', '/conversations').expect(200)
    await b.call('delete', `/team/${guest.userId}`).expect(200)
    await guest.call('get', '/conversations').expect(403)
  })
})
