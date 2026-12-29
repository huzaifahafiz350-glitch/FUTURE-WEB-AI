import { randomUUID } from 'node:crypto'
import { env } from '@fwai/config'
import { AppError, badRequest, hashPassword, newToken, sendMail, sha256, verifyPassword } from '@fwai/core'
import { db } from '@fwai/database'
import { createClient } from '@supabase/supabase-js'

export type Identity = { id: string; email: string }
type SignUp = Identity & { isNew: boolean }

/** Who a person is. Sessions, roles and workspaces are ours, whichever provider checks the password. */
export interface AuthProvider {
  signUp(email: string, password: string): Promise<SignUp>
  /** Throws `email_not_verified` when the email still has to be confirmed. */
  signIn(email: string, password: string): Promise<Identity>
  resendVerification(email: string): Promise<void>
  sendReset(email: string): Promise<void>
  /** Turns what an email link carries into an identity. */
  redeem(input: { token?: string; tokenHash?: string; accessToken?: string; type: 'signup' | 'recovery' }): Promise<Identity>
  setPassword(userId: string, password: string): Promise<void>
  remove(userId: string): Promise<void>
}

const wrongLogin = () => new AppError(401, 'invalid_login', 'The email or password is not correct')
const notVerified = () => new AppError(403, 'email_not_verified', 'Confirm your email first. Check your inbox for the link.')
const badLink = () => new AppError(400, 'invalid_link', 'This link has expired or was already used. Ask for a new one.')

class SupabaseProvider implements AuthProvider {
  private opts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }
  /** A new public client for each call, so one person's session can never be reused for another. */
  private pub = () => createClient(env.SUPABASE_URL!, env.SUPABASE_PUBLISHABLE_KEY!, this.opts)
  private admin = createClient(env.SUPABASE_URL!, env.SUPABASE_SECRET_KEY!, this.opts)
  private redirect = (type: string) => `${env.WEB_URL}/auth/callback?type=${type}`

  async signUp(email: string, password: string) {
    const { data, error } = await this.pub().auth.signUp({ email, password, options: { emailRedirectTo: this.redirect('signup') } })
    if (error || !data.user) throw error?.status === 429 ? new AppError(429, 'rate_limited', 'Too many attempts. Please wait a few minutes.') : badRequest(error?.message ?? 'Could not create the account')
    // Supabase answers with an empty identity list when the email is already registered.
    return { id: data.user.id, email, isNew: (data.user.identities?.length ?? 0) > 0 }
  }
  async signIn(email: string, password: string) {
    const { data, error } = await this.pub().auth.signInWithPassword({ email, password })
    if (error?.code === 'email_not_confirmed') throw notVerified()
    if (error?.status === 429) throw new AppError(429, 'rate_limited', 'Too many attempts. Please wait a few minutes.')
    if (error || !data.user) throw wrongLogin()
    if (!data.user.email_confirmed_at) throw notVerified()
    return { id: data.user.id, email }
  }
  async resendVerification(email: string) { await this.pub().auth.resend({ type: 'signup', email, options: { emailRedirectTo: this.redirect('signup') } }) }
  async sendReset(email: string) { await this.pub().auth.resetPasswordForEmail(email, { redirectTo: this.redirect('recovery') }) }
  async redeem({ tokenHash, accessToken, type }: { tokenHash?: string; accessToken?: string; type: 'signup' | 'recovery' }) {
    if (tokenHash) {
      const { data, error } = await this.pub().auth.verifyOtp({ token_hash: tokenHash, type: type === 'signup' ? 'email' : 'recovery' })
      if (error || !data.user?.email) throw badLink()
      return { id: data.user.id, email: data.user.email.toLowerCase() }
    }
    if (!accessToken) throw badLink()
    const { data, error } = await this.admin.auth.getUser(accessToken)
    if (error || !data.user?.email_confirmed_at || !data.user.email) throw badLink()
    if (type === 'recovery') {
      // An ordinary login token must not be able to change the password.
      const claims = JSON.parse(Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString() || '{}') as { amr?: { method: string }[] }
      if (!claims.amr?.some((a) => ['otp', 'recovery', 'magiclink'].includes(a.method))) throw badLink()
    }
    return { id: data.user.id, email: data.user.email.toLowerCase() }
  }
  async setPassword(userId: string, password: string) {
    const { error } = await this.admin.auth.admin.updateUserById(userId, { password })
    if (error) throw badRequest(error.message)
  }
  async remove(userId: string) {
    const { error } = await this.admin.auth.admin.deleteUser(userId)
    if (error && error.status !== 404) throw new Error(`Supabase could not delete the user: ${error.message}`)
  }
}

/** For development and tests. The config loader refuses it in production. */
class LocalProvider implements AuthProvider {
  private async mail(userId: string, email: string, type: 'signup' | 'recovery') {
    const token = newToken()
    await db.authToken.create({ data: { userId, type, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3600_000) } })
    const link = `${env.WEB_URL}/auth/callback?type=${type}&token=${token}`
    await sendMail(email, type === 'signup' ? 'Confirm your email' : 'Reset your password', link)
    if (env.NODE_ENV === 'development') console.log(`\n[local auth] ${type} link for ${email}:\n${link}\n`)
  }
  async signUp(email: string, password: string) {
    const old = await db.user.findUnique({ where: { email } })
    if (old) return { id: old.id, email, isNew: false }
    const id = randomUUID()
    await db.localCredential.create({ data: { userId: id, passwordHash: await hashPassword(password) } })
    await this.mail(id, email, 'signup')
    return { id, email, isNew: true }
  }
  async signIn(email: string, password: string) {
    const user = await db.user.findUnique({ where: { email } })
    const cred = user && (await db.localCredential.findUnique({ where: { userId: user.id } }))
    // Hash even for an unknown email, so the answer takes equally long.
    const ok = await verifyPassword(password, cred?.passwordHash ?? 'AAAAAAAAAAAAAAAAAAAAAA==:AAAA')
    if (!user || !cred || !ok) throw wrongLogin()
    if (!user.emailVerifiedAt) throw notVerified()
    return { id: user.id, email }
  }
  async resendVerification(email: string) { const u = await db.user.findUnique({ where: { email } }); if (u && !u.emailVerifiedAt) await this.mail(u.id, email, 'signup') }
  async sendReset(email: string) { const u = await db.user.findUnique({ where: { email } }); if (u) await this.mail(u.id, email, 'recovery') }
  async redeem({ token, type }: { token?: string; type: 'signup' | 'recovery' }) {
    const [row] = token ? await db.authToken.updateManyAndReturn({ where: { tokenHash: sha256(token), type, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } }) : []
    const user = row && (await db.user.findUnique({ where: { id: row.userId } }))
    if (!user) throw badLink()
    return { id: user.id, email: user.email }
  }
  async setPassword(userId: string, password: string) { const passwordHash = await hashPassword(password); await db.localCredential.upsert({ where: { userId }, create: { userId, passwordHash }, update: { passwordHash } }) }
  async remove(userId: string) { await db.localCredential.deleteMany({ where: { userId } }) }
}

export const authProvider: AuthProvider = env.AUTH_PROVIDER === 'supabase' ? new SupabaseProvider() : new LocalProvider()
