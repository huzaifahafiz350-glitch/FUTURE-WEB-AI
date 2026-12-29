import type { OrgPermission, PlatformPermission } from '@fwai/shared'
import { cx, IconButton, Logo, Notice } from '@fwai/ui'
import {
  Activity, BarChart3, Bell, BookOpen, Bot, Building2, ChevronsUpDown, Contact, CreditCard, FlaskConical, Gauge, History, Inbox, KeyRound, Layers, LifeBuoy, LogOut, Megaphone, Menu, MessageCircleQuestion, Moon, Paintbrush, Receipt, Repeat, Settings, ShieldCheck, Smartphone, Sun, TriangleAlert, UserCheck, UserPlus, Users, UserX, Webhook, Workflow, X, type LucideIcon,
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { api } from '../lib/api.ts'
import { useApi, useFeatures, useSession } from '../lib/session.tsx'

type Item = { to: string; label: string; icon: LucideIcon; need?: OrgPermission | PlatformPermission }
type Group = { title?: string; items: Item[] }
export const APP_NAV: Group[] = [
  { items: [{ to: '/app', label: 'Overview', icon: Gauge, need: 'overview.view' }, { to: '/app/inbox', label: 'Inbox', icon: Inbox, need: 'inbox.view' }, { to: '/app/connections', label: 'WhatsApp', icon: Smartphone, need: 'connections.view' }] },
  { title: 'Assistant', items: [{ to: '/app/assistant', label: 'AI assistant', icon: Bot, need: 'ai.view' }, { to: '/app/knowledge', label: 'Knowledge base', icon: BookOpen, need: 'knowledge.view' }, { to: '/app/faqs', label: 'FAQs', icon: MessageCircleQuestion, need: 'knowledge.view' }, { to: '/app/automation', label: 'Automation', icon: Workflow, need: 'automation.view' }] },
  { title: 'Customers', items: [{ to: '/app/contacts', label: 'Contacts', icon: Contact, need: 'contacts.view' }, { to: '/app/history', label: 'History', icon: History, need: 'inbox.view' }, { to: '/app/analytics', label: 'Analytics', icon: BarChart3, need: 'analytics.view' }] },
  { title: 'Workspace', items: [{ to: '/app/team', label: 'Team', icon: Users, need: 'team.view' }, { to: '/app/billing', label: 'Plan and billing', icon: CreditCard, need: 'billing.view' }, { to: '/app/white-label', label: 'White label', icon: Paintbrush, need: 'whitelabel.manage' }, { to: '/app/api', label: 'API keys', icon: KeyRound, need: 'api.manage' }, { to: '/app/webhooks', label: 'Webhooks', icon: Webhook, need: 'webhooks.manage' }, { to: '/app/support', label: 'Help and support', icon: LifeBuoy, need: 'support.manage' }, { to: '/app/settings', label: 'Account settings', icon: Settings }] },
]
export const ADMIN_NAV: Group[] = [
  { items: [{ to: '/admin', label: 'Overview', icon: Gauge, need: 'admin.overview' }] },
  { title: 'People', items: [{ to: '/admin/users', label: 'All users', icon: Users, need: 'admin.users.view' }, { to: '/admin/users/active', label: 'Active users', icon: UserCheck, need: 'admin.users.view' }, { to: '/admin/users/new', label: 'New registrations', icon: UserPlus, need: 'admin.users.view' }, { to: '/admin/users/suspended', label: 'Suspended users', icon: UserX, need: 'admin.users.view' }, { to: '/admin/organizations', label: 'Organizations', icon: Building2, need: 'admin.users.view' }] },
  { title: 'Money', items: [{ to: '/admin/plans', label: 'Plans', icon: Layers, need: 'admin.plans.manage' }, { to: '/admin/subscriptions', label: 'Subscriptions', icon: Repeat, need: 'admin.subscriptions.view' }, { to: '/admin/payments', label: 'Billing and payments', icon: Receipt, need: 'admin.payments.view' }] },
  { title: 'System', items: [{ to: '/admin/connections', label: 'WhatsApp', icon: Smartphone, need: 'admin.connections.view' }, { to: '/admin/ai', label: 'AI usage', icon: Bot, need: 'admin.monitoring.view' }, { to: '/admin/api', label: 'API monitoring', icon: KeyRound, need: 'admin.monitoring.view' }, { to: '/admin/webhooks', label: 'Webhook monitoring', icon: Webhook, need: 'admin.monitoring.view' }, { to: '/admin/errors', label: 'Error log', icon: TriangleAlert, need: 'admin.errors.view' }] },
  { title: 'Platform', items: [{ to: '/admin/tickets', label: 'Support tickets', icon: LifeBuoy, need: 'admin.tickets.view' }, { to: '/admin/announcements', label: 'Announcements', icon: Megaphone, need: 'admin.announcements.manage' }, { to: '/admin/white-label', label: 'White label', icon: Paintbrush, need: 'admin.whitelabel.manage' }, { to: '/admin/roles', label: 'Administrators', icon: ShieldCheck, need: 'admin.roles.manage' }, { to: '/admin/activity', label: 'Activity log', icon: Activity, need: 'admin.audit.view' }, { to: '/admin/settings', label: 'System settings', icon: Settings, need: 'admin.settings.manage' }] },
]

export function ThemeButton({ className }: { className?: string }) {
  const [dark, setDark] = useState(document.documentElement.dataset.theme === 'dark')
  const flip = () => { const t = dark ? 'light' : 'dark'; document.documentElement.dataset.theme = t; try { localStorage.setItem('fwai-theme', t) } catch { /* private window */ } setDark(!dark) }
  return <IconButton icon={dark ? Sun : Moon} label={dark ? 'Use the light theme' : 'Use the dark theme'} onClick={flip} className={className} />
}

export function Shell({ nav, area, children }: { nav: Group[]; area: 'app' | 'admin'; children: ReactNode }) {
  const { me, org, branding, can, canAdmin, switchOrg } = useSession()
  const [open, setOpen] = useState(false), { pathname } = useLocation(), go = useNavigate()
  const admin = area === 'admin'
  const unread = useApi<{ unread: number }>(admin ? null : '/notifications?limit=1', { every: 60_000 })
  const usage = useFeatures()
  const mode = useApi<{ testMode: { auth: boolean; whatsapp: boolean; ai: boolean } }>('/public/config')
  useEffect(() => { setOpen(false); document.getElementById('main')?.scrollTo(0, 0); document.querySelector('nav [aria-current=page]')?.scrollIntoView({ block: 'nearest' }) }, [pathname])
  const allowed = (i: Item) => !i.need || (admin ? canAdmin(i.need as PlatformPermission) : can(i.need as OrgPermission))
  const logout = async () => { await api('POST', '/auth/logout').catch(() => {}); location.href = '/login' }
  const test = mode.data && [mode.data.testMode.whatsapp && 'WhatsApp', mode.data.testMode.ai && 'the AI'].filter(Boolean).join(' and ')
  const full = pathname.startsWith('/app/inbox') || /^\/app\/automation\/./.test(pathname)
  const exact = new Set(['/app', '/admin', '/admin/users'])
  return (
    <div className="grid h-dvh print:block print:h-auto lg:grid-cols-[248px_minmax(0,1fr)]">
      {open && <button type="button" aria-label="Close menu" onClick={() => setOpen(false)} className="fixed inset-0 z-30 bg-black/55 lg:hidden" />}
      <aside className={cx('on-dark no-print z-40 flex min-h-0 flex-col bg-side text-side-ink max-lg:fixed max-lg:inset-y-0 max-lg:left-0 max-lg:w-[268px] max-lg:transition-transform', !open && 'max-lg:invisible max-lg:-translate-x-full')}>
        <div className="flex h-16 items-center justify-between gap-2 px-5"><Link to={admin ? '/admin' : '/app'} className="min-w-0"><Logo size={30} name={admin ? 'Super Admin' : branding?.name} image={admin ? null : branding?.logo} /></Link><IconButton icon={X} label="Close menu" onClick={() => setOpen(false)} className="text-side-soft hover:bg-side-line hover:text-white lg:hidden" /></div>
        {!admin && org && (
          <div className="px-3 pb-2">
            {me!.organizations.length > 1
              ? <label className="relative flex items-center rounded-lg border border-side-line text-sm"><span className="sr-only">Workspace</span><select value={org.id} onChange={(e) => { switchOrg(e.target.value); go('/app') }} className="h-10 w-full appearance-none truncate bg-transparent pl-3 pr-8">{me!.organizations.map((o) => <option key={o.id} value={o.id} className="text-black">{o.name}</option>)}</select><ChevronsUpDown size={15} className="pointer-events-none absolute right-3 text-side-soft" /></label>
              : <p className="truncate rounded-lg border border-side-line px-3 py-2 text-sm">{org.name}</p>}
          </div>
        )}
        <nav aria-label="Main" className="min-h-0 flex-1 overflow-y-auto px-3 pb-4 [scrollbar-width:thin] [scrollbar-color:var(--side-line)_transparent]">
          {nav.map((g, n) => { const items = g.items.filter(allowed); return items.length > 0 && (
            <div key={n} className="mt-4 grid gap-0.5 first:mt-1">
              {g.title && <h2 className="px-3 pb-1 font-sans text-xs font-medium text-side-soft">{g.title}</h2>}
              {items.map((i) => <NavLink key={i.to} to={i.to} end={exact.has(i.to)} className={({ isActive }) => cx('flex h-9 items-center gap-3 rounded-lg px-3 text-sm transition', isActive ? 'bg-brand font-medium text-brand-ink' : 'text-side-ink/85 hover:bg-side-line')}><i.icon size={17} className="shrink-0" />{i.label}</NavLink>)}
            </div>) })}
        </nav>
        <div className="border-t border-side-line p-3">
          {me!.platform && (admin ? org && <Link to="/app" className="flex h-9 items-center gap-3 rounded-lg px-3 text-sm hover:bg-side-line"><Building2 size={17} />My workspace</Link> : <Link to="/admin" className="flex h-9 items-center gap-3 rounded-lg px-3 text-sm hover:bg-side-line"><ShieldCheck size={17} />Admin panel</Link>)}
          <div className="flex items-center gap-2 px-3 pt-2"><div className="min-w-0 flex-1"><p className="truncate text-sm">{me!.user.fullName}</p><p className="truncate text-xs text-side-soft">{admin ? me!.platform!.role.name : org?.roleName}</p></div><IconButton icon={LogOut} label="Log out" onClick={logout} className="text-side-soft hover:bg-side-line hover:text-white" /></div>
        </div>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-col">
        <header className="no-print flex h-14 shrink-0 items-center gap-2 border-b bg-paper px-4 lg:h-16 lg:px-8">
          <IconButton icon={Menu} label="Open menu" onClick={() => setOpen(true)} className="lg:hidden" />
          {test && <span className="flex min-w-0 items-center gap-1.5 truncate rounded-md bg-warn-wash px-2 py-1 text-xs font-medium text-warn"><FlaskConical size={14} className="shrink-0" /><span className="truncate">Test mode: {test} {test.includes(' and ') ? 'are' : 'is'} simulated</span></span>}
          <span className="flex-1" />
          {!admin && usage.data && can('billing.view') && <Link to="/app/billing" className="rounded-lg border px-3 py-1.5 text-[13px] hover:bg-sunken max-sm:hidden">{usage.data.plan.name} plan</Link>}
          {!admin && <Link to="/app/notifications" aria-label={`Notifications, ${unread.data?.unread ?? 0} unread`} className="relative inline-grid size-9 place-items-center rounded-lg text-soft hover:bg-sunken hover:text-ink"><Bell size={17} />{!!unread.data?.unread && <span className="absolute right-0.5 top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-brand px-1 text-[10px] font-bold text-brand-ink">{unread.data.unread > 99 ? '99+' : unread.data.unread}</span>}</Link>}
          <ThemeButton />
        </header>
        <main id="main" className={cx('min-h-0 flex-1', full ? 'overflow-hidden' : 'overflow-y-auto print:overflow-visible')}>
          {full ? children : <div className="mx-auto max-w-[1240px] animate-rise px-4 py-6 lg:px-8 lg:py-8">{org?.status === 'SUSPENDED' && !admin && <div className="mb-6"><Notice tone="bad" title="This workspace is suspended">You can look at your data, but nothing can be changed or sent. Please contact support.</Notice></div>}{children}</div>}
        </main>
      </div>
    </div>
  )
}
