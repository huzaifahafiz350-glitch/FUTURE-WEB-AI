import { updateSystemSettings } from '@fwai/core'
import { db } from '@fwai/database'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { loadEnv } from '../packages/config/src/index.ts'
import { app, freshEmail, lastLink, login, newOwner, newUser, PASSWORD } from './helpers.ts'

const form = (email: string, more = {}) => ({ fullName: 'Karim', email, phone: '01700000000', password: PASSWORD, confirmPassword: PASSWORD, acceptTerms: true, ...more })
const post = (path: string, body: object) => request(app).post(`/api/auth${path}`).send(body)

describe('registration', () => {
  it('needs a confirmed email before the first login', async () => {
    const email = freshEmail()
    await post('/register', form(email)).expect(201)
    expect((await post('/login', { email, password: PASSWORD }).expect(403)).body.error.code).toBe('email_not_verified')
    const token = (await lastLink(email)).searchParams.get('token')
    await post('/verify', { token }).expect(200)
    await post('/verify', { token }).expect(400) // One use only.
    await login(email)
  })
  it('checks every field', async () => {
    for (const bad of [{ confirmPassword: 'different-1234' }, { acceptTerms: false }, { password: 'short', confirmPassword: 'short' }, { email: 'nope' }, { phone: 'abc' }, { fullName: '' }]) await post('/register', form(freshEmail(), bad)).expect(400)
  })
  it('never creates an administrator, whatever is sent', async () => {
    const email = freshEmail(), role = await db.role.findFirstOrThrow({ where: { key: 'super_admin' } })
    await post('/register', form(email, { platformRoleId: role.id, role: 'super_admin', status: 'ACTIVE' })).expect(201)
    expect(await db.user.findUniqueOrThrow({ where: { email } })).toMatchObject({ platformRoleId: null, status: 'PENDING' })
  })
  it('does not reveal that an email is taken', async () => {
    const u = await newUser()
    const a = await post('/register', form(u.email)), b = await post('/register', form(freshEmail()))
    expect([a.status, a.body]).toEqual([b.status, b.body])
  })
  it('can be closed by the platform', async () => {
    await updateSystemSettings({ registrationsEnabled: false })
    try { await post('/register', form(freshEmail())).expect(403) } finally { await updateSystemSettings({ registrationsEnabled: true }) }
  })
})

describe('login and sessions', () => {
  it('refuses a wrong password and an unknown email in the same way', async () => {
    const u = await newUser()
    const a = await post('/login', { email: u.email, password: 'wrong-password-1' }), b = await post('/login', { email: freshEmail(), password: 'wrong-password-1' })
    expect([a.status, a.body]).toEqual([401, b.body])
  })
  it('keeps the token out of reach of scripts and of the database', async () => {
    const u = await newUser()
    const res = await post('/login', { email: u.email, password: PASSWORD, remember: true }).expect(200)
    const cookie = String(res.headers['set-cookie']![0])
    expect(cookie).toMatch(/HttpOnly/i); expect(cookie).toMatch(/SameSite=Lax/i); expect(cookie).toMatch(/Max-Age=2592000/)
    expect(await db.session.findFirst({ where: { tokenHash: cookie.split(';')[0]!.split('=')[1]! } })).toBeNull()
  })
  it('needs the CSRF token for changes and refuses other sites', async () => {
    const u = await newUser()
    await request(app).patch('/api/auth/profile').set('cookie', u.cookie).send({ fullName: 'Evil', phone: '01700000000' }).expect(403)
    await u.call('patch', '/auth/profile', { fullName: 'New Name', phone: '01700000000' }).set('origin', 'https://evil.example').expect(403)
    await u.call('patch', '/auth/profile', { fullName: 'New Name', phone: '01700000000' }).expect(200)
  })
  it('ends at logout', async () => { const u = await newUser(); await u.call('post', '/auth/logout').expect(200); await u.call('get', '/auth/me').expect(401) })
  it('lets people end only their own sessions', async () => {
    const a = await newUser(), b = await newUser()
    const { items } = (await b.call('get', '/auth/sessions')).body
    await a.call('delete', `/auth/sessions/${items[0].id}`).expect(200)
    await b.call('get', '/auth/me').expect(200)
  })
  it('resets a password and closes every session', async () => {
    const u = await newUser()
    await post('/forgot', { email: u.email }).expect(200)
    const token = (await lastLink(u.email)).searchParams.get('token'), pw = 'another-pass-77'
    await post('/verify', { token }).expect(400) // A reset link is not a login link.
    await post('/reset', { token, password: pw, confirmPassword: pw }).expect(200)
    await u.call('get', '/auth/me').expect(401)
    await post('/login', { email: u.email, password: PASSWORD }).expect(401)
    await login(u.email, pw)
  })
  it('believes the visitor address only from the real proxy', async () => {
    const u = await newUser()
    const last = () => db.session.findFirstOrThrow({ where: { userId: u.userId }, orderBy: { createdAt: 'desc' } })
    await post('/login', { email: u.email, password: PASSWORD }).set('x-fwai-client-ip', '1.2.3.4').set('x-fwai-edge-secret', 'guess')
    expect((await last()).ip).not.toBe('1.2.3.4')
    await post('/login', { email: u.email, password: PASSWORD }).set('x-fwai-client-ip', '1.2.3.4').set('x-fwai-edge-secret', 'edge-secret')
    expect((await last()).ip).toBe('1.2.3.4')
  })
})

it('production refuses the test login provider and weak keys', () => {
  const base = { DATABASE_URL: 'x', ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'), APP_SECRET: 'a'.repeat(40) }
  expect(() => loadEnv({ ...base, NODE_ENV: 'production', AUTH_PROVIDER: 'local' })).toThrow(/AUTH_PROVIDER/)
  expect(() => loadEnv({ ...base, ENCRYPTION_KEY: 'c2hvcnQ=' })).toThrow(/ENCRYPTION_KEY/)
})

it('a suspended workspace can look but not change', async () => {
  const o = await newOwner()
  await db.organization.update({ where: { id: o.orgId }, data: { status: 'SUSPENDED' } })
  await o.call('get', '/overview').expect(200)
  await o.call('post', '/knowledge', { title: 'a', content: 'b', category: 'prices' }).expect(403)
})
