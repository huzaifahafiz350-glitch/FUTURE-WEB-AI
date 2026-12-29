import { Badge, Button, buttonClass, Card, cx, Meter, Notice, PageHeader, Select, Spinner, Stat, StatGrid, useUi } from '@fwai/ui'
import { Check, Download } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Bars, Chart } from '../../components/charts.tsx'
import { Failed, Gate, RangePicker } from '../../components/common.tsx'
import { download, query } from '../../lib/api.ts'
import { date, daysAgo, duration, num, sentence } from '../../lib/format.ts'
import { useApi, useFeatures, useSession } from '../../lib/session.tsx'

type Metric = { metric: string; label: string; used: number; limit: number }
type Data = {
  stats: { conversations: number; waiting: number; incoming: number; ai: number; automatic: number; human: number; activeConnections: number; connections: number }
  plan: { name: string; key: string; expiresAt: string | null }; usage: Metric[]; daily: { day: string; incoming: number; automatic: number; human: number }[]
  announcements: { id: string; title: string; body: string; level: string }[]; setup: { connected: boolean; knowledge: boolean; received: boolean }
}
export function Overview() {
  const { can } = useSession(), q = useApi<Data>('/overview')
  if (q.isError) return <Failed error={q.error} retry={q.refetch} />
  if (!q.data) return <Spinner />
  const { stats: s, plan, usage, daily, setup, announcements } = q.data
  const left = plan.expiresAt ? Math.ceil((+new Date(plan.expiresAt) - Date.now()) / 86_400_000) : null
  const steps = [
    { done: setup.connected, title: 'Connect a WhatsApp number', text: 'Scan a QR code with your phone.', to: '/app/connections' },
    { done: setup.knowledge, title: 'Add what your business sells and promises', text: 'The assistant answers only from this.', to: '/app/knowledge' },
    { done: setup.received, title: 'Get your first conversation', text: 'Ask a friend to write to your number.', to: '/app/inbox' },
  ]
  return (
    <>
      <PageHeader title="Overview" text="Messages are counted from the first day of this month." actions={s.waiting > 0 && can('inbox.view') && <Link to="/app/inbox?status=PENDING" className={buttonClass('primary')}>{s.waiting} waiting for a person</Link>} />
      <div className="grid gap-6">
        {announcements.map((a) => <Notice key={a.id} tone={a.level === 'WARNING' ? 'warn' : a.level === 'SUCCESS' ? 'good' : 'info'} title={a.title}>{a.body}</Notice>)}
        {left !== null && left <= 7 && <Notice tone="warn" title={left <= 0 ? 'Your plan ends today' : `Your plan ends in ${left} ${left === 1 ? 'day' : 'days'}`} actions={can('billing.manage') && <Link to="/app/billing" className={buttonClass('dark', 'sm')}>Renew</Link>}>After that the workspace moves to the Free limits. Your data stays.</Notice>}
        {!steps.every((x) => x.done) && <Card title="Get started"><ol className="grid gap-px overflow-hidden rounded-lg border bg-line md:grid-cols-3">{steps.map((x, i) => <li key={x.to} className="bg-paper"><Link to={x.to} className="flex h-full gap-3 p-4 hover:bg-ground"><span className={cx('grid size-7 shrink-0 place-items-center rounded-full font-display text-sm font-bold', x.done ? 'bg-ink text-paper' : 'bg-brand text-brand-ink')}>{x.done ? <Check size={15} /> : i + 1}</span><span className="grid content-start gap-0.5 text-sm"><strong className={cx('font-medium', x.done && 'text-soft line-through')}>{x.title}</strong><span className="text-soft">{x.text}</span></span></Link></li>)}</ol></Card>}
        <StatGrid>
          <Stat strong label="Incoming messages" value={num(s.incoming)} note="this month" />
          <Stat label="AI answers" value={num(s.ai)} note={s.automatic ? `and ${num(s.automatic)} from FAQs and rules` : 'this month'} />
          <Stat label="Human replies" value={num(s.human)} note="this month" />
          <Stat label="Conversations" value={num(s.conversations)} note="in total" />
          <Stat label="Active connections" value={`${s.activeConnections} / ${s.connections}`} note="WhatsApp numbers" />
          <Stat label="AI requests used" value={num(usage.find((u) => u.metric === 'AI_REQUESTS')?.used)} note="this month" />
          <Stat label="Current plan" value={plan.name} />
          <Stat label="Plan ends" value={<span className="text-[22px]">{plan.expiresAt ? date(plan.expiresAt) : 'No end date'}</span>} />
        </StatGrid>
        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Chart title="Last 14 days" rows={daily.map((d) => ({ ...d, period: d.day }))} series={[{ key: 'incoming', label: 'Incoming', color: 1 }, { key: 'automatic', label: 'AI and automatic', color: 2 }, { key: 'human', label: 'Human', color: 3 }]} />
          <Card title="Usage" actions={<Badge>resets monthly</Badge>}><div className="grid gap-4">{usage.filter((u) => u.limit !== 0).map((u) => <Meter key={u.metric} label={u.label} used={u.used} limit={u.limit} />)}</div></Card>
        </div>
      </div>
    </>
  )
}

type Report = { timeZone: string; series: ({ period: string } & Record<string, number | null>)[]; totals: { conversations: number; incoming: number; ai: number; automatic: number; human: number; avg_response_ms: number | null; avg_ai_ms: number | null; avg_human_ms: number | null; handovers: number; aiTokens: number }; aiOutcomes: { outcome: string; count: number }[] }
export const OUTCOMES: Record<string, string> = { answered: 'Answered', cached: 'Answered from an earlier reply', handover: 'Handed over to a person', quota: 'Stopped by the Gemini quota', timeout: 'Took too long', config: 'Gemini not set up', blocked: 'Refused by Gemini', error: 'Gemini error' }
export const Analytics = () => <Gate feature="analytics"><Report /></Gate>
function Report() {
  const [range, setRange] = useState({ from: daysAgo(29), to: daysAgo(0) }), [group, setGroup] = useState('day'), { can } = useSession(), { toast } = useUi(), f = useFeatures()
  const params = query({ ...range, group }), q = useApi<Report>(`/analytics${params}`, { keep: true }), t = q.data?.totals
  const replies = t ? t.ai + t.automatic + t.human : 0
  return (
    <>
      <PageHeader title="Analytics" text={q.data && `Days follow the time zone of your assistant, ${q.data.timeZone}.`} actions={can('analytics.export') && f.data?.features.advancedAnalytics && <Button icon={Download} onClick={() => download(`/analytics/export${params}`).catch((e) => toast(e.message, 'bad'))}>Export CSV</Button>} />
      <div className="mb-6 flex flex-wrap items-center gap-3"><RangePicker {...range} onChange={setRange} /><Select aria-label="Group by" value={group} onChange={(e) => setGroup(e.target.value)} options={{ day: 'By day', week: 'By week', month: 'By month' }} /></div>
      {q.isError ? <Failed error={q.error} retry={q.refetch} /> : !q.data || !t ? <Spinner /> : (
        <div className="grid gap-6">
          <StatGrid>
            <Stat strong label="Conversations" value={num(t.conversations)} />
            <Stat label="Incoming messages" value={num(t.incoming)} />
            <Stat label="Replies without a person" value={replies ? `${Math.round(((t.ai + t.automatic) / replies) * 100)}%` : '–'} note={`${num(t.ai + t.automatic)} of ${num(replies)}`} />
            <Stat label="Handed over" value={num(t.handovers)} note="conversations" />
            <Stat label="Average reply time" value={duration(t.avg_response_ms)} />
            <Stat label="AI and automatic" value={duration(t.avg_ai_ms)} note="average reply time" />
            <Stat label="Team" value={duration(t.avg_human_ms)} note="average reply time" />
            <Stat label="AI tokens" value={num(t.aiTokens)} />
          </StatGrid>
          <Chart title="Messages" rows={q.data.series.map((s) => ({ ...s, auto: (s.ai ?? 0) + (s.automatic ?? 0) }))} series={[{ key: 'incoming', label: 'Incoming', color: 1 }, { key: 'auto', label: 'AI and automatic', color: 2 }, { key: 'human', label: 'Human', color: 3 }]} />
          <div className="grid items-start gap-6 lg:grid-cols-2">
            <Chart title="New conversations" kind="bar" rows={q.data.series} series={[{ key: 'new_conversations', label: 'New conversations', color: 1 }]} />
            <Bars title="What the AI did" items={q.data.aiOutcomes.map((o) => ({ label: OUTCOMES[o.outcome] ?? sentence(o.outcome), value: o.count }))} />
          </div>
        </div>
      )}
    </>
  )
}
