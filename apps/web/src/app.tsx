import type { OrgPermission, PlatformPermission } from '@fwai/shared'
import { buttonClass, Empty, LoadingScreen } from '@fwai/ui'
import { Component, lazy, Suspense, type ComponentType, type ReactNode } from 'react'
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { ADMIN_NAV, APP_NAV, Shell } from './components/shell.tsx'
import { useSession } from './lib/session.tsx'

const page = <M,>(load: () => Promise<M>, name: keyof M) => lazy(async () => ({ default: (await load())[name] as ComponentType }))
const auth = () => import('./pages/public/auth.tsx'), wa = () => import('./pages/app/messaging.tsx'), brain = () => import('./pages/app/brain.tsx'), biz = () => import('./pages/app/business.tsx'), ws = () => import('./pages/app/workspace.tsx'), adm = () => import('./pages/admin/people.tsx'), ops = () => import('./pages/admin/operations.tsx')
const Landing = page(() => import('./pages/public/landing.tsx'), 'Landing'), Legal = page(() => import('./pages/public/landing.tsx'), 'Legal')
const Login = page(auth, 'Login'), Register = page(auth, 'Register'), Forgot = page(auth, 'Forgot'), Callback = page(auth, 'Callback'), Invite = page(auth, 'Invite'), Onboarding = page(auth, 'Onboarding')

const APP: [string, ComponentType, OrgPermission | null][] = [
  ['', page(() => import('./pages/app/overview.tsx'), 'Overview'), 'overview.view'], ['connections', page(wa, 'Connections'), 'connections.view'], ['inbox', page(wa, 'Inbox'), 'inbox.view'], ['inbox/:id', page(wa, 'Inbox'), 'inbox.view'],
  ['contacts', page(wa, 'Contacts'), 'contacts.view'], ['history', page(wa, 'History'), 'inbox.view'], ['assistant', page(brain, 'Assistant'), 'ai.view'], ['knowledge', page(brain, 'Knowledge'), 'knowledge.view'], ['faqs', page(brain, 'Faqs'), 'knowledge.view'],
  ['automation', page(() => import('./pages/app/automation.tsx'), 'Rules'), 'automation.view'], ['automation/:id', page(() => import('./pages/app/automation.tsx'), 'RuleEditor'), 'automation.view'], ['analytics', page(() => import('./pages/app/overview.tsx'), 'Analytics'), 'analytics.view'],
  ['team', page(ws, 'Team'), 'team.view'], ['white-label', page(ws, 'WhiteLabel'), 'whitelabel.manage'], ['notifications', page(ws, 'Notifications'), null], ['settings', page(ws, 'Settings'), null],
  ['api', page(biz, 'ApiKeys'), 'api.manage'], ['webhooks', page(biz, 'Webhooks'), 'webhooks.manage'], ['billing', page(biz, 'Billing'), 'billing.view'], ['billing/return', page(biz, 'PaymentReturn'), 'billing.view'], ['billing/invoice/:id', page(biz, 'Invoice'), 'billing.view'],
  ['support', page(biz, 'Support'), 'support.manage'], ['support/:id', page(biz, 'Ticket'), 'support.manage'],
]
const ADMIN: [string, ComponentType, PlatformPermission[]][] = [
  ['', page(ops, 'AdminOverview'), ['admin.overview']], ['users', page(adm, 'Users'), ['admin.users.view']], ['users/:view', page(adm, 'Users'), ['admin.users.view']], ['organizations', page(adm, 'Organizations'), ['admin.users.view']], ['organizations/:id', page(adm, 'Organization'), ['admin.users.view']],
  ['connections', page(ops, 'AdminConnections'), ['admin.connections.view']], ['plans', page(adm, 'Plans'), ['admin.plans.manage']], ['subscriptions', page(adm, 'Subscriptions'), ['admin.subscriptions.view']], ['payments', page(adm, 'Payments'), ['admin.payments.view']], ['invoice/:id', page(biz, 'Invoice'), ['admin.payments.view']],
  ['ai', page(ops, 'AiUsage'), ['admin.monitoring.view']], ['api', page(ops, 'ApiMonitoring'), ['admin.monitoring.view']], ['webhooks', page(ops, 'WebhookMonitoring'), ['admin.monitoring.view']], ['white-label', page(ops, 'AdminWhiteLabel'), ['admin.whitelabel.manage']],
  ['tickets', page(ops, 'Tickets'), ['admin.tickets.view']], ['tickets/:id', page(ops, 'AdminTicket'), ['admin.tickets.view']], ['announcements', page(ops, 'Announcements'), ['admin.announcements.manage']], ['activity', page(ops, 'Activity'), ['admin.audit.view']], ['errors', page(ops, 'Errors'), ['admin.errors.view']],
  ['roles', page(adm, 'AdminRoles'), ['admin.roles.manage']], ['settings', page(ops, 'SystemSettings'), ['admin.settings.manage']],
]

class Boundary extends Component<{ children: ReactNode; path: string }, { failed: boolean; path: string }> {
  state = { failed: false, path: this.props.path }
  static getDerivedStateFromError = () => ({ failed: true })
  static getDerivedStateFromProps = (p: { path: string }, s: { failed: boolean; path: string }) => (p.path === s.path ? null : { failed: false, path: p.path })
  render() { return this.state.failed ? <Empty title="This page stopped working" action={<button type="button" className={buttonClass('primary')} onClick={() => location.reload()}>Reload</button>}>Reload to get the latest version. If it happens again, please tell support.</Empty> : this.props.children }
}
const NoAccess = () => <Empty title="You cannot open this page">Ask the owner of the workspace if you need it.</Empty>
function OrgPage({ need, children }: { need: OrgPermission | null; children: ReactNode }) { const { can } = useSession(); return need && !can(need) ? <NoAccess /> : children }
function AdminPage({ need, children }: { need: PlatformPermission[]; children: ReactNode }) { const { canAdmin } = useSession(); return canAdmin(...need) ? children : <NoAccess /> }

function Private({ children }: { children: ReactNode }) {
  const { me } = useSession(), loc = useLocation()
  return me ? children : <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />
}
function AppShell() {
  const { me, org, can } = useSession()
  if (!org) return <Navigate to={me?.platform ? '/admin' : '/welcome'} replace />
  // People without the overview start at the first page that they may open.
  const home = can('overview.view') ? null : APP_NAV.flatMap((g) => g.items).find((i) => i.to !== '/app' && (!i.need || can(i.need as OrgPermission)))
  return <Shell nav={APP_NAV} area="app">{home ? <Routes><Route index element={<Navigate to={home.to} replace />} /><Route path="*" element={<Pages />} /></Routes> : <Pages />}</Shell>
}
const Pages = () => <Suspense fallback={<LoadingScreen />}><Routes>{APP.map(([path, C, need]) => <Route key={path} path={path} index={false} element={<OrgPage need={need}><C /></OrgPage>} />)}<Route path="*" element={<Missing />} /></Routes></Suspense>
function AdminShell() {
  const { me } = useSession()
  if (!me?.platform) return <Navigate to="/app" replace />
  return <Shell nav={ADMIN_NAV} area="admin"><Suspense fallback={<LoadingScreen />}><Routes>{ADMIN.map(([path, C, need]) => <Route key={path} path={path} element={<AdminPage need={need}><C /></AdminPage>} />)}<Route path="*" element={<Missing />} /></Routes></Suspense></Shell>
}
const Missing = () => <Empty title="This page does not exist" action={<Link to="/" className={buttonClass('primary')}>Go to the start</Link>}>The address may be old or mistyped.</Empty>

export function App() {
  const { pathname } = useLocation()
  return (
    <Boundary path={pathname}>
      <Suspense fallback={<LoadingScreen />}>
        <Routes>
          <Route path="/" element={<Landing />} /><Route path="/terms" element={<Legal />} /><Route path="/privacy" element={<Legal />} />
          <Route path="/login" element={<Login />} /><Route path="/register" element={<Register />} /><Route path="/forgot" element={<Forgot />} /><Route path="/auth/callback" element={<Callback />} /><Route path="/invite/:token" element={<Invite />} />
          <Route path="/welcome" element={<Private><Onboarding /></Private>} /><Route path="/app/*" element={<Private><AppShell /></Private>} /><Route path="/admin/*" element={<Private><AdminShell /></Private>} />
          <Route path="*" element={<div className="grid min-h-dvh place-items-center"><Missing /></div>} />
        </Routes>
      </Suspense>
    </Boundary>
  )
}
