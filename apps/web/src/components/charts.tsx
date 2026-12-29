import { Button, Card, Empty } from '@fwai/ui'
import { useState, type ReactNode } from 'react'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { compact, num } from '../lib/format.ts'

export type Series = { key: string; label: string; color: 1 | 2 | 3 }
type Row = Record<string, unknown> & { period: string }
const short = (p: string) => new Date(`${p}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

/** One axis, up to three fixed colours, a legend from two series up, and always a table of the same numbers. */
export function Chart({ title, rows, series, kind = 'area', stacked, format = num, actions, height = 250 }: { title: ReactNode; rows: Row[]; series: Series[]; kind?: 'area' | 'bar'; stacked?: boolean; format?: (n: number) => string; actions?: ReactNode; height?: number }) {
  const [table, setTable] = useState(false)
  const none = !rows.some((r) => series.some((s) => Number(r[s.key])))
  const axes = [
    <CartesianGrid key="g" vertical={false} stroke="var(--line)" />,
    <XAxis key="x" dataKey="period" tickFormatter={short} tickLine={false} axisLine={{ stroke: 'var(--line-strong)' }} tick={{ fill: 'var(--soft)', fontSize: 12 }} minTickGap={28} />,
    <YAxis key="y" tickFormatter={(v) => (v < 10_000 ? num(v) : compact(v))} tickLine={false} axisLine={false} allowDecimals={false} width={44} tick={{ fill: 'var(--soft)', fontSize: 12 }} />,
    <Tooltip key="t" cursor={kind === 'bar' ? { fill: 'var(--sunken)' } : { stroke: 'var(--line-strong)' }} isAnimationActive={false}
      content={({ active, payload, label }) => active && payload?.length ? <div className="grid gap-1 rounded-lg border bg-paper px-3 py-2 text-[13px] shadow-lg"><span className="text-soft">{short(String(label))}</span>{series.map((s) => <span key={s.key} className="flex items-center gap-2"><i className="size-2.5 rounded-sm" style={{ background: `var(--chart-${s.color})` }} />{s.label}<strong className="ml-auto pl-4 tabular-nums">{format(Number((payload[0]!.payload as Row)[s.key] ?? 0))}</strong></span>)}</div> : null} />,
  ]
  return (
    <Card title={title} actions={<>{actions}<Button size="sm" variant="ghost" onClick={() => setTable(!table)}>{table ? 'Show chart' : 'Show table'}</Button></>}>
      {series.length > 1 && !table && <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-[13px]">{series.map((s) => <li key={s.key} className="flex items-center gap-1.5"><i className="size-2.5 rounded-sm" style={{ background: `var(--chart-${s.color})` }} />{s.label}</li>)}</ul>}
      {table ? (
        <div className="max-h-72 overflow-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-[13px] text-soft"><th className="py-1.5 pr-3 font-medium">Date</th>{series.map((s) => <th key={s.key} className="py-1.5 pl-3 text-right font-medium">{s.label}</th>)}</tr></thead><tbody>{rows.map((r) => <tr key={r.period} className="border-b last:border-0"><td className="py-1.5 pr-3 whitespace-nowrap">{short(r.period)}</td>{series.map((s) => <td key={s.key} className="py-1.5 pl-3 text-right tabular-nums">{format(Number(r[s.key] ?? 0))}</td>)}</tr>)}</tbody></table></div>
      ) : none ? <Empty title="No activity in this period" /> : (
        <div style={{ height }}>
          <ResponsiveContainer width="100%" height="100%">
            {kind === 'bar'
              ? <BarChart data={rows} margin={{ top: 6, right: 4, left: 0, bottom: 0 }} barGap={2} maxBarSize={24}>{axes}{series.map((s, i) => <Bar key={s.key} dataKey={s.key} name={s.label} stackId={stacked ? 'a' : undefined} fill={`var(--chart-${s.color})`} stroke="var(--paper)" strokeWidth={stacked ? 2 : 0} radius={!stacked || i === series.length - 1 ? [4, 4, 0, 0] : 0} isAnimationActive={false} />)}</BarChart>
              : <AreaChart data={rows} margin={{ top: 6, right: 4, left: 0, bottom: 0 }}>{axes}{series.map((s) => <Area key={s.key} dataKey={s.key} name={s.label} type="linear" stroke={`var(--chart-${s.color})`} strokeWidth={2} strokeLinejoin="round" fill={`var(--chart-${s.color})`} fillOpacity={0.1} activeDot={{ r: 5, stroke: 'var(--paper)', strokeWidth: 2 }} isAnimationActive={false} />)}</AreaChart>}
          </ResponsiveContainer>
        </div>
      )}
    </Card>
  )
}
/** Shares of a whole as labelled bars, longest first. */
export function Bars({ title, items }: { title: ReactNode; items: { label: string; value: number }[] }) {
  const max = Math.max(1, ...items.map((i) => i.value))
  return <Card title={title}>{items.length ? <ul className="grid gap-3">{[...items].sort((a, b) => b.value - a.value).map((i) => <li key={i.label} className="grid gap-1 text-sm"><span className="flex justify-between gap-3"><span className="truncate">{i.label}</span><span className="tabular-nums">{num(i.value)}</span></span><span className="h-2 rounded-r bg-[var(--chart-1)]" style={{ width: `${Math.max(1, (i.value / max) * 100)}%` }} /></li>)}</ul> : <Empty title="No activity in this period" />}</Card>
}
