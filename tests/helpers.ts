import { randomUUID } from 'node:crypto'
import { processMessage, storeInbound } from '@fwai/core'
import { db } from '@fwai/database'
import request from 'supertest'
import { createApp } from '../apps/api/src/app.ts'
import { activatePlan } from '../packages/core/src/index.ts'

export const app = createApp()
export const PASSWORD = 'correct-horse-9'
let n = 0
export const freshEmail = () => `user${++n}-${randomUUID().slice(0, 8)}@example.com`

export const lastLink = async (email: string) => {
  const m = await db.emailMessage.findFirstOrThrow({ where: { toAddress: email }, orderBy: { createdAt: 'desc' } })
  return new URL(m.body)
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete'
export type Client = { email: string; userId: string; orgId: string; cookie: string; csrf: string; call: (method: Method, path: string, body?: object, org?: string) => request.Test }

export async function login(email: string, password = PASSWORD) {
  const res = await request(app).post('/api/auth/login').send({ email, password }).expect(200)
  const cookie = String(res.headers['set-cookie']![0]).split(';')[0]!
  const c = { email, cookie, csrf: res.body.csrf as string, orgId: '', userId: (await db.user.findUniqueOrThrow({ where: { email } })).id } as Client
  c.call = (method, path, body, org = c.orgId) => {
    let r = request(app)[method](`/api${path}`).set('cookie', c.cookie).set('x-csrf-token', c.csrf)
    if (org) r = r.set('x-org-id', org)
    return body ? r.send(body) : r
  }
  return c
}
export async function newUser() {
  const email = freshEmail()
  await request(app).post('/api/auth/register').send({ fullName: 'Test Person', email, phone: '+8801700000000', password: PASSWORD, confirmPassword: PASSWORD, acceptTerms: true }).expect(201)
  await request(app).post('/api/auth/verify').send({ token: (await lastLink(email)).searchParams.get('token') }).expect(200)
  return login(email)
}
export async function newOwner(plan = 'premium') {
  const c = await newUser()
  const res = await c.call('post', '/organizations', { name: `Shop ${n}` }).expect(201)
  c.orgId = res.body.id
  if (plan !== 'free') await setPlan(c.orgId, plan)
  return c
}
export const setPlan = async (orgId: string, key: string) => { const p = await db.subscriptionPlan.findUniqueOrThrow({ where: { key } }); await db.$transaction((tx) => activatePlan(tx, orgId, p.id)) }
export async function newAdmin(role = 'super_admin') {
  const c = await newUser()
  const r = await db.role.findFirstOrThrow({ where: { scope: 'PLATFORM', key: role } })
  await db.user.update({ where: { id: c.userId }, data: { platformRoleId: r.id } })
  return c
}
export async function joinTeam(owner: Client, roleKey: string) {
  const c = await newUser()
  const role = await db.role.findFirstOrThrow({ where: { organizationId: owner.orgId, key: roleKey } })
  await db.organizationMember.create({ data: { organizationId: owner.orgId, userId: c.userId, roleId: role.id } })
  c.orgId = owner.orgId
  return c
}
export const newAccount = (orgId: string, status: 'CONNECTED' | 'DISCONNECTED' = 'CONNECTED') => db.whatsappAccount.create({ data: { organizationId: orgId, label: 'Main', provider: 'MOCK', status } })

export const inbound = (text: string, phone = '8801711111111', more = {}) => ({ externalId: randomUUID(), waId: `${phone}@s.whatsapp.net`, replyTo: `${phone}@s.whatsapp.net`, phone, pushName: 'Rahim', text, type: 'text', at: new Date(), ...more })
/** One customer message through the whole pipeline. Returns what was decided and what was answered. */
export async function say(accountId: string, text: string, phone?: string, more = {}) {
  const stored = await storeInbound(accountId, inbound(text, phone, more))
  if (!stored) return { outcome: 'duplicate', replies: [] as string[], conversationId: '' }
  const outcome = await processMessage(stored.message.id)
  const out = await db.message.findMany({ where: { conversationId: stored.conversation.id, direction: 'OUT', createdAt: { gte: stored.message.createdAt } }, orderBy: { createdAt: 'asc' } })
  return { outcome, replies: out.map((m) => m.body), conversationId: stored.conversation.id }
}
export const addKnowledge = (c: Client, title: string, content: string, category = 'prices') => c.call('post', '/knowledge', { title, content, category }).expect(201)
export async function until<T>(fn: () => Promise<T | null | undefined | false>, ms = 8000): Promise<T> {
  const end = Date.now() + ms
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('Timed out waiting'); await new Promise((r) => setTimeout(r, 50)) }
}
