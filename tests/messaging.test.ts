import { getAiProvider, MockAiProvider, processMessage, storeInbound, updateSystemSettings } from '@fwai/core'
import { db } from '@fwai/database'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { addKnowledge, inbound, newAccount, newOwner, say, setPlan, type Client } from './helpers.ts'

const ai = getAiProvider() as MockAiProvider
let o: Client, acc: string, phone = 8801800000000
const next = () => String(++phone)
beforeAll(async () => {
  o = await newOwner()
  acc = (await newAccount(o.orgId)).id
  await addKnowledge(o, 'T-shirt price', 'The cotton t-shirt costs 450 taka.')
  await addKnowledge(o, 'টি-শার্টের দাম', 'সুতি টি-শার্টের দাম ৪৫০ টাকা।')
  await o.call('post', '/faqs', { question: 'What is the delivery charge?', answer: 'Delivery is 60 taka in Dhaka.', keywords: ['delivery charge', 'ডেলিভারি চার্জ'] }).expect(201)
})
beforeEach(() => { ai.failWith = undefined; ai.replyWith = undefined })

describe('message processing', () => {
  it('stores a message once, even when WhatsApp delivers it twice at the same moment', async () => {
    const m = inbound('hello', next())
    const r = await Promise.all([1, 2, 3].map(() => storeInbound(acc, m).catch(() => null)))
    expect(r.filter(Boolean)).toHaveLength(1)
    expect(await db.message.count({ where: { externalId: m.externalId } })).toBe(1)
    const id = r.find(Boolean)!.message.id
    const outcomes = await Promise.all([processMessage(id), processMessage(id)])
    expect(outcomes.sort()).toEqual(['greeting', 'skipped'])
  })
  it('answers from FAQs without calling the AI', async () => {
    const before = ai.calls, p = next()
    await say(acc, 'hi', p)
    const r = await say(acc, 'vai delivery charge koto?', p)
    expect(r).toMatchObject({ outcome: 'faq', replies: ['Delivery is 60 taka in Dhaka.'] })
    expect(ai.calls).toBe(before)
  })
  it('answers from the knowledge base and reuses the answer for the same opening question', async () => {
    const before = ai.calls
    const r = await say(acc, 'How much is the cotton t-shirt?', next())
    expect(r.outcome).toBe('ai')
    expect(r.replies.at(-1)).toBe('The cotton t-shirt costs 450 taka.')
    await say(acc, 'how much is the cotton T-shirt', next())
    expect(ai.calls).toBe(before + 1)
    // New knowledge makes the old answer invalid.
    await addKnowledge(o, 'Cap', 'The cap costs 250 taka.')
    await say(acc, 'How much is the cotton t-shirt?', next())
    expect(ai.calls).toBe(before + 2)
  })
  it('answers in the language of the customer when it hands over', async () => {
    const r = await say(acc, 'আপনাদের কি গিফট র‍্যাপিং সার্ভিস চালু আছে?', next())
    expect(r.outcome).toBe('handover')
    expect(r.replies.at(-1)).toMatch(/টিমের একজন/)
  })
})

describe('human handover', () => {
  it('starts for unknown questions, stops the AI, and tells the team', async () => {
    const p = next(), r = await say(acc, 'Do you repair laptops overseas?', p)
    expect(r.outcome).toBe('handover')
    const c = await db.conversation.findUniqueOrThrow({ where: { id: r.conversationId } })
    expect(c).toMatchObject({ status: 'PENDING', aiPaused: true })
    expect(await db.notification.count({ where: { userId: o.userId, type: 'human.handover', link: `/app/inbox/${c.id}` } })).toBe(1)
    expect((await say(acc, 'hello??', p)).outcome).toBe('paused')
    await o.call('patch', `/conversations/${c.id}`, { aiPaused: false }).expect(200)
    expect((await say(acc, 'What is the delivery charge?', p)).outcome).toBe('faq')
  })
  it('starts when a person is asked for, and for photos without text', async () => {
    expect((await say(acc, 'I want to talk to a human', next())).outcome).toBe('handover')
    expect((await say(acc, '', next(), { type: 'image' })).outcome).toBe('handover')
  })
  it.each([['an invented price', 'It costs 999 taka.'], ['an invented payment confirmation', 'Your payment has been received, thank you!'], ['an invented discount', 'You get 20% off today.']])('replaces %s with a person', async (_n, text) => {
    ai.replyWith = text
    const r = await say(acc, `Tell me about t-shirt offer ${phone}`, next())
    expect(r.outcome).toBe('handover')
    expect(r.replies.join()).not.toContain(text)
  })
  it.each(['quota', 'timeout', 'error', 'config'] as const)('uses the safe fallback when Gemini fails (%s)', async (kind) => {
    ai.failWith = kind
    const r = await say(acc, `cotton question ${kind}`, next())
    expect(r.outcome).toBe('fallback')
    expect(r.replies.at(-1)).toMatch(/Someone from our team/)
    expect((await db.conversation.findUniqueOrThrow({ where: { id: r.conversationId } })).status).toBe('PENDING')
  })
  it('starts when a team member replies, and opens again after it was resolved', async () => {
    const p = next(), { conversationId: id } = await say(acc, 'hi', p)
    await o.call('post', `/conversations/${id}/messages`, { text: 'Hello, this is Karim' }).expect(201)
    expect((await say(acc, 'delivery charge?', p)).outcome).toBe('paused')
    await o.call('patch', `/conversations/${id}`, { status: 'RESOLVED' }).expect(200)
    expect((await say(acc, 'delivery charge?', p)).outcome).toBe('faq')
  })
})

describe('switches and hours', () => {
  it('respects the platform switch and the assistant switch', async () => {
    await updateSystemSettings({ autoReplyEnabled: false })
    expect(await say(acc, 'hi', next())).toMatchObject({ outcome: 'platform_paused', replies: [] })
    await updateSystemSettings({ autoReplyEnabled: true })
    await o.call('put', '/ai', { enabled: false }).expect(200)
    expect(await say(acc, 'hi', next())).toMatchObject({ outcome: 'ai_off', replies: [] })
    await o.call('put', '/ai', { enabled: true }).expect(200)
  })
  it('sends one away message outside business hours', async () => {
    const closed = Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((d) => [d, { open: false, from: '09:00', to: '17:00' }])), p = next()
    await o.call('put', '/ai', { workingHours: { enabled: true, days: closed }, outsideHours: 'AWAY_MESSAGE', awayMessage: 'We open at 9, {{contact.name}}.' }).expect(200)
    expect(await say(acc, 'delivery charge?', p)).toMatchObject({ outcome: 'closed', replies: ['We open at 9, Rahim.'] })
    expect(await say(acc, 'hello?', p)).toMatchObject({ outcome: 'closed', replies: [] })
    await o.call('put', '/ai', { workingHours: { enabled: false, days: closed }, outsideHours: 'CONTINUE' }).expect(200)
  })
})

describe('automation rules', () => {
  const node = (id: string, type: string, data = {}) => ({ id, type, data, position: { x: 0, y: 0 } })
  const edge = (source: string, target: string, sourceHandle = 'out') => ({ id: `${source}-${target}`, source, target, sourceHandle })
  const add = async (name: string, nodes: object[], edges: object[]) => {
    const { id } = (await o.call('post', '/rules', { name, priority: 10, graph: { nodes, edges } }).expect(201)).body
    return { id, on: () => o.call('post', `/rules/${id}/toggle`, { enabled: true }) }
  }
  it('cannot be switched on while incomplete', async () => {
    const r = await add('Broken', [node('t', 'trigger.any_message')], [])
    expect((await r.on().expect(400)).body.error.details.issues.length).toBeGreaterThan(0)
  })
  it('runs conditions, tags, assigns and answers', async () => {
    const r = await add('Wholesale', [
      node('t', 'trigger.keyword', { keywords: ['wholesale'] }), node('tag', 'action.add_tag', { tag: 'lead' }), node('who', 'action.assign', { userId: o.userId }),
      node('c', 'condition.contains', { keywords: ['urgent'] }), node('yes', 'action.handover', { message: 'A manager will call you.' }), node('no', 'action.send_message', { text: 'Thanks {{contact.name}}!' }),
    ], [edge('t', 'tag'), edge('tag', 'who'), edge('who', 'c'), edge('c', 'yes', 'true'), edge('c', 'no', 'false')])
    await r.on().expect(200)
    const a = await say(acc, 'wholesale price please', next()), b = await say(acc, 'wholesale, urgent!', next())
    expect(a).toMatchObject({ outcome: 'automation', replies: ['Thanks Rahim!'] })
    expect(b).toMatchObject({ outcome: 'handover', replies: ['A manager will call you.'] })
    expect(await db.conversation.findUniqueOrThrow({ where: { id: a.conversationId } })).toMatchObject({ tags: ['lead'], assignedToId: o.userId })
    expect((await o.call('get', `/rules/${r.id}`)).body.executions[0].path).toEqual(['t', 'tag', 'who', 'c', 'yes'])
  })
  it('refuses to assign to somebody outside the team', async () => {
    const other = await newOwner()
    const r = await add('Bad', [node('t', 'trigger.any_message'), node('a', 'action.assign', { userId: other.userId })], [edge('t', 'a')])
    await r.on().expect(400)
  })
})

describe('plan limits', () => {
  it('stops AI answers at the limit, exactly, also with parallel requests', async () => {
    const c = await newOwner('starter'), a = (await newAccount(c.orgId)).id
    await addKnowledge(c, 'Soap', 'Soap costs 50 taka.')
    await db.organization.update({ where: { id: c.orgId }, data: { customLimits: { limits: { AI_REQUESTS: 3 } } } })
    const r = await Promise.all(Array.from({ length: 8 }, (_, i) => say(a, `soap question number ${'abcdefgh'[i]}`, next())))
    expect(r.filter((x) => x.outcome === 'ai')).toHaveLength(3)
    expect(r.filter((x) => x.outcome === 'fallback')).toHaveLength(5)
    const usage = (await c.call('get', '/usage')).body.metrics.find((m: { metric: string }) => m.metric === 'AI_REQUESTS')
    expect(usage).toMatchObject({ used: 3, limit: 3 })
    expect(await db.notification.count({ where: { userId: c.userId, type: 'usage.warning', title: 'AI requests limit reached' } })).toBe(1)
  })
  it('warns once at 70 and once at 90 percent', async () => {
    const c = await newOwner('starter'), a = (await newAccount(c.orgId)).id
    await db.organization.update({ where: { id: c.orgId }, data: { customLimits: { limits: { PROCESSED_MESSAGES: 10 } } } })
    for (let i = 0; i < 9; i++) await say(a, 'hi', next())
    const notes = await db.notification.findMany({ where: { userId: c.userId, type: 'usage.warning' }, orderBy: { createdAt: 'asc' } })
    expect(notes.map((n) => n.title)).toEqual(['70% of processed messages used', '90% of processed messages used'])
  })
  it('counts an expired plan as Free at once', async () => {
    const c = await newOwner('premium')
    await db.subscription.updateMany({ where: { organizationId: c.orgId, status: 'ACTIVE' }, data: { expiresAt: new Date(Date.now() - 1000) } })
    expect((await c.call('get', '/usage')).body.plan.key).toBe('free')
    await c.call('get', '/faqs').expect(402)
    await setPlan(c.orgId, 'starter')
    await c.call('get', '/faqs').expect(200)
  })
  it('limits connections and seats on the server', async () => {
    const c = await newOwner('starter')
    const r = await Promise.all([1, 2, 3].map((i) => c.call('post', '/connections', { label: `N${i}`, acceptRisk: true })))
    expect(r.map((x) => x.status).sort()).toEqual([201, 402, 402])
    await c.call('post', '/connections', { label: 'x' }).expect(400) // The warning has to be accepted.
    const role = (await c.call('get', '/roles')).body.roles.find((x: { key: string }) => x.key === 'agent')
    await c.call('post', '/team/invitations', { email: 'a@example.com', roleId: role.id }).expect(402)
  })
})

describe('knowledge base', () => {
  it('keeps versions and restores them', async () => {
    const { id } = (await addKnowledge(o, 'Refunds', 'Within 7 days', 'refund')).body
    await o.call('put', `/knowledge/${id}`, { content: 'Within 3 days' }).expect(200)
    await o.call('put', `/knowledge/${id}`, { enabled: false }).expect(200) // Not a new version.
    const v = (await o.call('get', `/knowledge/${id}/versions`)).body.items
    expect(v).toHaveLength(1)
    await o.call('post', `/knowledge/${id}/restore`, { version: 1 }).expect(200)
    expect(await db.knowledgeEntry.findUniqueOrThrow({ where: { id } })).toMatchObject({ content: 'Within 7 days', version: 3, enabled: false })
  })
  it('imports a whole file or nothing', async () => {
    const before = (await o.call('get', '/knowledge')).body.total
    const bad = await o.call('post', '/knowledge/import', { csv: 'category,title,content\nprices,A,ok\nwrong,B,ok' }).expect(400)
    expect(bad.body.error.message).toMatch(/^Row 3/)
    expect((await o.call('get', '/knowledge')).body.total).toBe(before)
    await o.call('post', '/knowledge/import', { csv: 'category,title,content\nprices,A,"one, two"\ndelivery,B,ok' }).expect(200)
    expect((await o.call('get', '/knowledge/export')).text).toContain('"one, two"')
  })
})
