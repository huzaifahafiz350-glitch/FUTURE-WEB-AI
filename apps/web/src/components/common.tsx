import { FEATURES, type Feature } from '@fwai/shared'
import { Button, buttonClass, Card, Empty, Input, Notice, Spinner, type Tone } from '@fwai/ui'
import { Lock, Search } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useFeatures, useSession } from '../lib/session.tsx'

/** Shows a page only when the plan has the feature. The API refuses on its own as well. */
export function Gate({ feature, children }: { feature: Feature; children: ReactNode }) {
  const f = useFeatures(), { can } = useSession()
  if (!f.data) return f.isError ? <Failed error={f.error} retry={f.refetch} /> : <Spinner />
  if (f.data.features[feature]) return children
  return <Card><Empty icon={Lock} title={`${FEATURES[feature]} is not in the ${f.data.plan.name} plan`} action={can('billing.view') && <Link to="/app/billing" className={buttonClass('primary')}>See plans</Link>}>Upgrade the workspace to use it. What you already saved stays as it is.</Empty></Card>
}
export const Failed = ({ error, retry }: { error: Error | null; retry?: () => void }) => <Notice tone="bad" title="This did not load" actions={retry && <Button size="sm" onClick={() => retry()}>Try again</Button>}>{error?.message}</Notice>
export function SearchBox({ value, onChange, placeholder = 'Search' }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const [v, set] = useState(value)
  useEffect(() => { const t = setTimeout(() => { if (v !== value) onChange(v) }, 300); return () => clearTimeout(t) }, [v]) // eslint-disable-line
  return <div className="relative min-w-40 flex-1 sm:max-w-xs"><Search size={16} className="absolute left-3 top-1/2 z-10 -translate-y-1/2 text-faint" /><Input type="search" aria-label={placeholder} placeholder={placeholder} value={v} onChange={(e) => set(e.target.value)} className="pl-9" /></div>
}
export const TONE: Record<string, Tone> = {
  ACTIVE: 'good', CONNECTED: 'good', APPROVED: 'good', SUCCESS: 'good', SENT: 'good', RESOLVED: 'good', PENDING: 'warn', QR: 'warn', CONNECTING: 'warn', RECONNECTING: 'warn', OPEN: 'info',
  SUSPENDED: 'bad', REJECTED: 'bad', FAILED: 'bad', ERROR: 'bad', EXPIRED: 'bad', LOGGED_OUT: 'bad', DISCONNECTED: 'neutral', CANCELED: 'neutral', CLOSED: 'neutral',
}
export const WA_STATUS: Record<string, string> = { QR: 'Waiting for scan', CONNECTED: 'Connected', CONNECTING: 'Connecting', RECONNECTING: 'Reconnecting', DISCONNECTED: 'Disconnected', LOGGED_OUT: 'Unlinked', ERROR: 'Needs attention' }
export const RangePicker = ({ from, to, onChange }: { from: string; to: string; onChange: (r: { from: string; to: string }) => void }) => (
  <div className="flex items-center gap-2 text-sm"><Input type="date" aria-label="From" value={from} max={to} onChange={(e) => e.target.value && onChange({ from: e.target.value, to })} /><span className="text-soft">to</span><Input type="date" aria-label="To" value={to} min={from} onChange={(e) => e.target.value && onChange({ from, to: e.target.value })} /></div>
)
