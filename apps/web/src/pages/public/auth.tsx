import { BRAND, loginSchema, orgSchema, registerSchema, resetSchema } from '@fwai/shared'
import { Button, buttonClass, Checkbox, Input, LoadingScreen, Logo, Notice } from '@fwai/ui'
import { MailCheck } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import type { z } from 'zod'
import { ThemeButton } from '../../components/shell.tsx'
import { api, ApiError } from '../../lib/api.ts'
import { useApi, useSession } from '../../lib/session.tsx'

/** Checks a form with the same rules as the server, then sends it. */
function useForm<S extends z.ZodType, V extends Record<string, unknown>>(schema: S, initial: V, submit: (v: z.output<S>) => Promise<void>) {
  const [v, setV] = useState(initial), [errors, setErrors] = useState<Record<string, string>>({}), [failed, setFailed] = useState<ApiError | null>(null), [busy, setBusy] = useState(false)
  const bind = (name: keyof V & string) => ({ name, value: String(v[name] ?? ''), error: errors[name], onChange: (e: { target: { value: string } }) => { setV({ ...v, [name]: e.target.value }); setErrors({ ...errors, [name]: '' }) } })
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const r = schema.safeParse(v)
    if (!r.success) { const m: Record<string, string> = {}; for (const i of r.error.issues) m[i.path.join('.')] ??= i.message; return setErrors(m) }
    setBusy(true); setFailed(null); setErrors({})
    try { await submit(r.data) } catch (err) { setFailed(err as ApiError) } finally { setBusy(false) }
  }
  return { v, setV, errors, failed, busy, bind, onSubmit }
}

/** Yellow half with the brand, white half with the form. A white-label workspace brings its own colour and words. */
function Frame({ title, text, children }: { title: string; text?: ReactNode; children: ReactNode }) {
  const { branding } = useSession()
  return (
    <div className="grid min-h-dvh bg-paper lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <div className="flex flex-col justify-between gap-10 bg-brand p-6 text-brand-ink lg:p-12">
        <Link to="/" className="w-fit"><Logo size={34} inverted name={branding?.name} image={branding?.logo} /></Link>
        <div className="grid gap-4 max-lg:hidden"><p className="max-w-md font-display text-[44px] font-bold leading-[1.05]">{branding?.loginHeadline ?? 'Every customer gets an answer. Even at 2 a.m.'}</p><p className="max-w-sm">{branding?.loginText ?? 'Answers come from your own business information. When the assistant is not sure, it calls you.'}</p></div>
        <p className="text-sm max-lg:hidden">{branding ? branding.supportEmail : `A product of ${BRAND.company}`}</p>
      </div>
      <div className="flex flex-col px-5 py-6 lg:px-12"><div className="flex justify-end"><ThemeButton /></div><main className="m-auto grid w-full max-w-[400px] gap-6 py-6"><header className="grid gap-1.5"><h1 className="text-[32px] leading-tight">{title}</h1>{text && <p className="text-sm text-soft">{text}</p>}</header>{children}</main></div>
    </div>
  )
}
const Problem = ({ e }: { e: ApiError | null }) => e && <Notice tone="bad">{e.message}</Notice>
const link = 'font-medium underline underline-offset-4 decoration-2 decoration-brand hover:decoration-ink'
const safeNext = (s: string | null) => (s && /^\/(?![/\\])/.test(s) ? s : '/app')

export function Login() {
  const { me, signedIn } = useSession(), [q] = useSearchParams(), next = safeNext(q.get('next')), [sent, setSent] = useState('')
  const f = useForm(loginSchema, { email: q.get('email') ?? '', password: '', remember: false }, async (v) => { await api('POST', '/auth/login', v); await signedIn() })
  if (me) return <Navigate to={next} replace />
  return (
    <Frame title="Log in" text={<>New here? <Link to={`/register${location.search}`} className={link}>Create an account</Link></>}>
      <form onSubmit={f.onSubmit} noValidate className="grid gap-4">
        <Problem e={f.failed} />
        {f.failed?.code === 'email_not_verified' && (sent ? <Notice tone="good">{sent}</Notice> : <Button onClick={async () => setSent((await api<{ message: string }>('POST', '/auth/resend', { email: f.v.email })).message)}>Send the link again</Button>)}
        <Input label="Email" type="email" autoComplete="email" {...f.bind('email')} />
        <Input label="Password" type="password" autoComplete="current-password" {...f.bind('password')} />
        <div className="flex items-center justify-between gap-4"><Checkbox label="Remember me" checked={f.v.remember} onChange={(e) => f.setV({ ...f.v, remember: e.target.checked })} /><Link to="/forgot" className={`text-sm ${link}`}>Forgot password?</Link></div>
        <Button type="submit" variant="primary" size="lg" busy={f.busy}>Log in</Button>
      </form>
    </Frame>
  )
}
const CheckMail = ({ email, text }: { email: string; text: string }) => <div className="grid gap-4"><span className="grid size-14 place-items-center rounded-2xl bg-brand text-brand-ink"><MailCheck size={26} /></span><p>{text}</p><p className="text-sm text-soft">We used <strong className="text-ink">{email}</strong>. Look in the spam folder too.</p><Link to="/login" className={buttonClass()}>Back to login</Link></div>

export function Register() {
  const cfg = useApi<{ registrationsEnabled: boolean; testMode: { auth: boolean } }>('/public/config'), [done, setDone] = useState(''), [q] = useSearchParams()
  const f = useForm(registerSchema, { fullName: '', email: q.get('email') ?? '', phone: '', password: '', confirmPassword: '', acceptTerms: false }, async (v) => { await api('POST', '/auth/register', v); setDone(v.email) })
  if (done) return <Frame title="Check your email"><CheckMail email={done} text="Open the link that we sent you to confirm your account. Then you can log in." />{cfg.data?.testMode.auth && <Notice tone="warn" title="Test mode">No email is sent. The link is printed in the terminal of the API.</Notice>}</Frame>
  if (cfg.data && !cfg.data.registrationsEnabled) return <Frame title="Registration is closed"><p>New accounts are not open right now. If you have an account, you can still log in.</p><Link to="/login" className={buttonClass('primary')}>Log in</Link></Frame>
  return (
    <Frame title="Create your account" text={<>Already have one? <Link to={`/login${location.search}`} className={link}>Log in</Link></>}>
      <form onSubmit={f.onSubmit} noValidate className="grid gap-4">
        <Problem e={f.failed} />
        <Input label="Full name" autoComplete="name" {...f.bind('fullName')} />
        <Input label="Email" type="email" autoComplete="email" {...f.bind('email')} />
        <Input label="Phone number" type="tel" autoComplete="tel" placeholder="01XXXXXXXXX" {...f.bind('phone')} />
        <Input label="Password" type="password" autoComplete="new-password" hint="At least 10 characters, with a number or symbol" {...f.bind('password')} />
        <Input label="Confirm password" type="password" autoComplete="new-password" {...f.bind('confirmPassword')} />
        <div className="grid gap-1"><Checkbox label={<>I accept the <Link to="/terms" target="_blank" className={link}>terms</Link> and the <Link to="/privacy" target="_blank" className={link}>privacy policy</Link></>} checked={f.v.acceptTerms} onChange={(e) => f.setV({ ...f.v, acceptTerms: e.target.checked })} />{f.errors.acceptTerms && <p className="text-[13px] text-bad">{f.errors.acceptTerms}</p>}</div>
        <Button type="submit" variant="primary" size="lg" busy={f.busy}>Create account</Button>
      </form>
    </Frame>
  )
}
export function Forgot() {
  const [done, setDone] = useState('')
  const f = useForm(loginSchema.pick({ email: true }), { email: '' }, async (v) => { await api('POST', '/auth/forgot', v); setDone(v.email) })
  return done ? <Frame title="Check your email"><CheckMail email={done} text="If this email has an account, a link to set a new password is on its way." /></Frame> : (
    <Frame title="Reset your password" text="We will send you a link to set a new one."><form onSubmit={f.onSubmit} noValidate className="grid gap-4"><Problem e={f.failed} /><Input label="Email" type="email" autoComplete="email" {...f.bind('email')} /><Button type="submit" variant="primary" size="lg" busy={f.busy}>Send link</Button><Link to="/login" className={`text-sm ${link}`}>Back to login</Link></form></Frame>
  )
}
/** Where links from emails land, from Supabase (hash or token_hash) and from the test provider (token). */
export function Callback() {
  const [params] = useState(() => { const q = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.slice(1)); return { type: h.get('type') ?? q.get('type'), token: q.get('token') ?? undefined, tokenHash: q.get('token_hash') ?? undefined, accessToken: h.get('access_token') ?? undefined, error: h.get('error_description') ?? q.get('error_description') } })
  const { signedIn } = useSession(), go = useNavigate(), [failed, setFailed] = useState(params.error ? new ApiError(400, 'x', params.error) : null), [done, setDone] = useState(false), once = useRef(false)
  const { type: _t, error: _e, ...proof } = params
  // The token should not stay in the address bar or in the history.
  useEffect(() => { history.replaceState(null, '', `/auth/callback?type=${params.type ?? ''}`) }, [params.type])
  const recovery = params.type === 'recovery'
  useEffect(() => {
    if (recovery || failed || once.current) return
    once.current = true
    api('POST', '/auth/verify', proof).then(async () => { await signedIn(); go('/app', { replace: true }) }, setFailed)
  }, []) // eslint-disable-line
  const f = useForm(resetSchema, { password: '', confirmPassword: '' }, async (v) => { await api('POST', '/auth/reset', { ...v, ...proof }); setDone(true) })
  if (done) return <Frame title="Password changed"><p>You were logged out everywhere. Log in with the new password.</p><Link to="/login" className={buttonClass('primary', 'lg')}>Log in</Link></Frame>
  if (failed) return <Frame title="This link does not work"><Problem e={failed} /><Link to={recovery ? '/forgot' : '/login'} className={buttonClass('primary')}>{recovery ? 'Ask for a new link' : 'Go to login'}</Link></Frame>
  if (!recovery) return <LoadingScreen label="Confirming your email" />
  return <Frame title="Set a new password"><form onSubmit={f.onSubmit} noValidate className="grid gap-4"><Problem e={f.failed} /><Input label="New password" type="password" autoComplete="new-password" hint="At least 10 characters, with a number or symbol" {...f.bind('password')} /><Input label="Confirm password" type="password" autoComplete="new-password" {...f.bind('confirmPassword')} /><Button type="submit" variant="primary" size="lg" busy={f.busy}>Save password</Button></form></Frame>
}
export function Invite() {
  const { token } = useParams(), { me, switchOrg, reload } = useSession(), go = useNavigate(), { pathname } = useLocation(), [failed, setFailed] = useState<ApiError | null>(null), [busy, setBusy] = useState(false)
  const inv = useApi<{ organization: string; role: string; email: string }>(`/auth/invitations/${token}`)
  if (inv.isError) return <Frame title="This invitation does not work"><Problem e={inv.error as ApiError} /><Link to="/" className={buttonClass()}>Go to the start</Link></Frame>
  if (!inv.data) return <LoadingScreen />
  const accept = async () => { setBusy(true); try { const r = await api<{ organizationId: string }>('POST', `/auth/invitations/${token}/accept`); switchOrg(r.organizationId); await reload(); go('/app') } catch (e) { setFailed(e as ApiError) } finally { setBusy(false) } }
  const q = `?next=${encodeURIComponent(pathname)}&email=${encodeURIComponent(inv.data.email)}`
  return <Frame title={`Join ${inv.data.organization}`} text={`You are invited as ${inv.data.role}, with the email ${inv.data.email}.`}><Problem e={failed} />{me ? <Button variant="primary" size="lg" busy={busy} onClick={accept}>Accept as {me.user.email}</Button> : <div className="grid gap-3"><Link to={`/register${q}`} className={buttonClass('primary', 'lg')}>Create an account</Link><Link to={`/login${q}`} className={buttonClass('plain', 'lg')}>I have an account</Link><p className="text-sm text-soft">After you confirm your email, open this invitation link again.</p></div>}</Frame>
}
export function Onboarding() {
  const { me, org, switchOrg, reload } = useSession(), go = useNavigate(), again = new URLSearchParams(location.search).has('new')
  const f = useForm(orgSchema, { name: '', industry: '' }, async (v) => { const o = await api<{ id: string }>('POST', '/organizations', v); switchOrg(o.id); await reload(); go('/app') })
  if (org && !again && !f.busy) return <Navigate to="/app" replace />
  return <Frame title="Name your workspace" text={`Welcome, ${me!.user.fullName}. Your customers, chats and AI settings live here, separate from everybody else's.`}><form onSubmit={f.onSubmit} noValidate className="grid gap-4"><Problem e={f.failed} /><Input label="Business name" autoFocus placeholder="Rahim Fashion" {...f.bind('name')} /><Input label="What do you do? (optional)" placeholder="Clothing shop" {...f.bind('industry')} /><Button type="submit" variant="primary" size="lg" busy={f.busy}>Create workspace</Button></form></Frame>
}
