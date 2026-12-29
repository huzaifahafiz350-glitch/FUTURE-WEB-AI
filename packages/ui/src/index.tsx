import { AlertTriangle, Check, ChevronLeft, ChevronRight, Info, LoaderCircle, X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ComponentType, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'

export * from './logo.tsx'
export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')
type Icon = ComponentType<{ size?: number; className?: string }>

// ---- Buttons ----
const variants = {
  primary: 'bg-brand text-brand-ink hover:brightness-95 font-semibold',
  dark: 'bg-ink text-paper hover:opacity-90 font-semibold',
  plain: 'bg-paper border border-line-strong hover:bg-sunken',
  ghost: 'hover:bg-sunken text-soft hover:text-ink',
  danger: 'bg-bad-wash text-bad hover:brightness-95 font-medium',
}
export const buttonClass = (v: keyof typeof variants = 'plain', size: 'sm' | 'md' | 'lg' = 'md') =>
  cx('inline-flex shrink-0 items-center justify-center gap-2 rounded-lg whitespace-nowrap transition disabled:opacity-50', variants[v], { sm: 'h-8 px-3 text-[13px]', md: 'h-10 px-4 text-sm', lg: 'h-12 px-6 text-base' }[size])
export function Button({ variant, size, busy, icon: I, children, className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof variants; size?: 'sm' | 'md' | 'lg'; busy?: boolean; icon?: Icon }) {
  return <button type="button" {...p} disabled={p.disabled || busy} className={cx(buttonClass(variant, size), className)}>{busy ? <LoaderCircle size={16} className="animate-spin" /> : I && <I size={16} />}{children}</button>
}
export function IconButton({ icon: I, label, className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: Icon; label: string }) {
  return <button type="button" title={label} aria-label={label} {...p} className={cx('inline-grid size-9 shrink-0 place-items-center rounded-lg text-soft transition hover:bg-sunken hover:text-ink disabled:opacity-40', className)}><I size={17} /></button>
}

// ---- Form fields ----
const control = 'w-full rounded-lg border border-line-strong bg-paper px-3 text-sm text-ink placeholder:text-faint transition focus:border-ink focus:outline-2 focus:outline-offset-0 focus:outline-brand disabled:bg-sunken disabled:text-soft max-sm:text-base'
type FieldProps = { label?: ReactNode; hint?: ReactNode; error?: string | null }
function Field({ id, label, hint, error, children }: FieldProps & { id: string; children: ReactNode }) {
  return (
    <div className="grid content-start gap-1.5">
      {label && <label htmlFor={id} className="text-[13px] font-medium">{label}</label>}
      {children}
      {error ? <p id={`${id}-e`} className="text-[13px] text-bad">{error}</p> : hint && <p className="text-[13px] text-soft">{hint}</p>}
    </div>
  )
}
export function Input({ label, hint, error, className, ...p }: FieldProps & InputHTMLAttributes<HTMLInputElement>) {
  const auto = useId(), id = p.id ?? auto
  return <Field {...{ id, label, hint, error }}><input {...p} id={id} aria-invalid={!!error} aria-describedby={error ? `${id}-e` : undefined} className={cx(control, 'h-10', error && 'border-bad', className)} /></Field>
}
export function Textarea({ label, hint, error, className, ...p }: FieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const auto = useId(), id = p.id ?? auto
  return <Field {...{ id, label, hint, error }}><textarea rows={4} {...p} id={id} aria-invalid={!!error} className={cx(control, 'py-2.5 leading-relaxed', error && 'border-bad', className)} /></Field>
}
export function Select({ label, hint, error, className, options, ...p }: FieldProps & SelectHTMLAttributes<HTMLSelectElement> & { options: (string | { value: string; label: string })[] | Record<string, string> }) {
  const auto = useId(), id = p.id ?? auto
  const list = Array.isArray(options) ? options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o)) : Object.entries(options).map(([value, label]) => ({ value, label }))
  return <Field {...{ id, label, hint, error }}><select {...p} id={id} className={cx(control, 'h-10 pr-8', className)}>{list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></Field>
}
export function Switch({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode; disabled?: boolean }) {
  return (
    <label className={cx('flex items-start justify-between gap-4', disabled && 'opacity-60')}>
      <span className="grid gap-0.5"><span className="text-sm font-medium">{label}</span>{hint && <span className="text-[13px] text-soft">{hint}</span>}</span>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="peer sr-only" />
      <span aria-hidden className={cx('mt-0.5 h-6 w-10 shrink-0 rounded-full border p-0.5 transition peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2', checked ? 'border-ink bg-ink' : 'border-line-strong bg-sunken')}><span className={cx('block size-4.5 rounded-full transition', checked ? 'translate-x-4 bg-brand' : 'bg-faint')} /></span>
    </label>
  )
}
export function Checkbox({ label, ...p }: { label: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  return <label className="flex items-start gap-2.5 text-sm"><input type="checkbox" {...p} className="mt-0.5 size-4 shrink-0 accent-ink" /><span>{label}</span></label>
}
/** Words separated by Enter or a comma. */
export function TagInput({ value, onChange, label, hint, placeholder, disabled }: FieldProps & { value: string[]; onChange: (v: string[]) => void; placeholder?: string; disabled?: boolean }) {
  const id = useId(), [draft, setDraft] = useState('')
  const add = (raw: string) => { const more = raw.split(',').map((s) => s.trim()).filter(Boolean); if (more.length) onChange([...new Set([...value, ...more])]); setDraft('') }
  return (
    <Field {...{ id, label, hint }}>
      <div className={cx(control, 'flex min-h-10 flex-wrap items-center gap-1.5 py-1.5 focus-within:border-ink')}>
        {value.map((t) => <span key={t} className="inline-flex items-center gap-1 rounded-md bg-sunken py-0.5 pl-2 pr-1 text-[13px]">{t}{!disabled && <button type="button" aria-label={`Remove ${t}`} onClick={() => onChange(value.filter((x) => x !== t))}><X size={13} /></button>}</span>)}
        {!disabled && <input id={id} value={draft} placeholder={value.length ? '' : placeholder} onChange={(e) => (e.target.value.includes(',') ? add(e.target.value) : setDraft(e.target.value))} onBlur={() => add(draft)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(draft) } if (e.key === 'Backspace' && !draft) onChange(value.slice(0, -1)) }} className="min-w-24 flex-1 bg-transparent outline-none" />}
      </div>
    </Field>
  )
}

// ---- Surfaces ----
export const Card = ({ children, className, title, actions, pad = true }: { children: ReactNode; className?: string; title?: ReactNode; actions?: ReactNode; pad?: boolean }) => (
  <section className={cx('min-w-0 rounded-xl border bg-paper', className)}>
    {(title || actions) && <header className={cx('flex flex-wrap items-center justify-between gap-3 px-5 pt-4', !pad && 'pb-3')}><h2 className="text-[17px]">{title}</h2>{actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}</header>}
    <div className={cx(pad && 'p-5', pad && !!title && 'pt-4')}>{children}</div>
  </section>
)
export const PageHeader = ({ title, text, actions }: { title: ReactNode; text?: ReactNode; actions?: ReactNode }) => (
  <header className="mb-6 flex flex-wrap items-end justify-between gap-4"><div className="grid gap-1"><h1 className="text-[28px] leading-tight">{title}</h1>{text && <p className="max-w-2xl text-sm text-soft">{text}</p>}</div>{actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}</header>
)
export const Stat = ({ label, value, note, strong }: { label: string; value: ReactNode; note?: ReactNode; strong?: boolean }) => (
  <div className={cx('grid min-w-0 content-between gap-3 p-5', strong ? 'bg-brand text-brand-ink' : 'bg-paper')}><span className={cx('text-[13px]', strong ? '' : 'text-soft')}>{label}</span><span className="grid gap-0.5"><span className="truncate font-display text-[30px] font-semibold leading-none">{value}</span>{note && <span className={cx('text-[13px]', strong ? '' : 'text-soft')}>{note}</span>}</span></div>
)
/** Figures in one ruled strip, instead of a wall of separate cards. */
export const StatGrid = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cx('grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-line md:grid-cols-4', className)}>{children}</div>

const tones = { neutral: 'bg-sunken text-soft', good: 'bg-good-wash text-good', bad: 'bg-bad-wash text-bad', warn: 'bg-warn-wash text-warn', info: 'bg-info-wash text-info', brand: 'bg-brand text-brand-ink' }
export type Tone = keyof typeof tones
export const Badge = ({ tone = 'neutral', dot, children }: { tone?: Tone; dot?: boolean; children: ReactNode }) => <span className={cx('inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap', tones[tone])}>{dot && <span className="size-1.5 rounded-full bg-current" />}{children}</span>
export function Notice({ tone = 'info', title, children, actions }: { tone?: Exclude<Tone, 'neutral' | 'brand'>; title?: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  const I = tone === 'good' ? Check : tone === 'info' ? Info : AlertTriangle
  return <div role={tone === 'bad' ? 'alert' : 'note'} className={cx('flex flex-wrap items-start gap-3 rounded-xl px-4 py-3 text-sm', tones[tone])}><I size={17} className="mt-0.5 shrink-0" /><div className="grid min-w-0 flex-1 basis-60 gap-0.5 text-ink">{title && <strong className="font-semibold">{title}</strong>}{children && <div>{children}</div>}</div>{actions}</div>
}
export function Meter({ used, limit, label, format = (n) => n.toLocaleString('en') }: { used: number; limit: number; label: string; format?: (n: number) => string }) {
  const pct = limit < 0 ? 0 : limit === 0 ? 100 : Math.min(100, (used / limit) * 100)
  const off = limit === 0
  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-[13px]"><span>{label}</span><span className="text-soft tabular-nums">{off ? 'Not in this plan' : `${format(used)} of ${limit < 0 ? 'unlimited' : format(limit)}`}{!off && pct >= 70 && <strong className={pct >= 90 ? 'text-bad' : 'text-warn'}> · {Math.floor(pct)}%</strong>}</span></div>
      <div role="progressbar" aria-label={label} aria-valuenow={Math.round(off ? 0 : pct)} aria-valuemin={0} aria-valuemax={100} className="h-1.5 overflow-hidden rounded-full bg-sunken"><div className={cx('h-full rounded-full', pct >= 90 ? 'bg-bad' : 'bg-ink')} style={{ width: `${off ? 0 : pct}%` }} /></div>
    </div>
  )
}
export const Spinner = ({ label = 'Loading' }: { label?: string }) => <div role="status" className="flex items-center justify-center gap-2 p-10 text-sm text-soft"><LoaderCircle size={17} className="animate-spin" />{label}</div>
export const Empty = ({ icon: I, title, children, action }: { icon?: Icon; title: ReactNode; children?: ReactNode; action?: ReactNode }) => (
  <div className="grid justify-items-center gap-3 px-6 py-14 text-center">{I && <span className="grid size-12 place-items-center rounded-xl bg-brand text-brand-ink"><I size={22} /></span>}<div className="grid gap-1"><p className="font-display text-lg font-semibold">{title}</p>{children && <div className="max-w-md text-sm text-soft">{children}</div>}</div>{action}</div>
)
export const Tabs = <T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { value: T; label: ReactNode }[] }) => (
  <div role="tablist" className="flex max-w-full gap-1 overflow-x-auto rounded-lg bg-sunken p-1">{items.map((i) => <button key={i.value} type="button" role="tab" aria-selected={i.value === value} onClick={() => onChange(i.value)} className={cx('h-8 shrink-0 rounded-md px-3 text-[13px] transition', i.value === value ? 'bg-paper font-medium shadow-sm' : 'text-soft hover:text-ink')}>{i.label}</button>)}</div>
)

// ---- Tables. On phones each row becomes a small card, so nothing scrolls sideways. ----
export type Column<T> = { key: string; label: string; render?: (row: T) => ReactNode; align?: 'right'; primary?: boolean }
export function DataTable<T extends { id: string }>({ rows, columns, onRow, empty, loading }: { rows?: T[]; columns: Column<T>[]; onRow?: (r: T) => void; empty?: ReactNode; loading?: boolean }) {
  if (loading || !rows) return <Spinner />
  if (!rows.length) return <>{empty ?? <Empty title="Nothing here yet" />}</>
  const cell = (c: Column<T>, r: T) => (c.render ? c.render(r) : ((r as Record<string, unknown>)[c.key] as ReactNode)) ?? '–'
  return (
    <table className="w-full text-left text-sm max-md:block">
      <thead className="max-md:hidden"><tr className="border-b">{columns.map((c) => <th key={c.key} scope="col" className={cx('px-5 py-2.5 text-[13px] font-medium text-soft', c.align === 'right' && 'text-right')}>{c.label}</th>)}</tr></thead>
      <tbody className="max-md:block">
        {rows.map((r) => (
          <tr key={r.id} onClick={onRow && ((e) => { if (!(e.target as HTMLElement).closest('button,a,input,select,label,dialog')) onRow(r) })} className={cx('border-b last:border-0 max-md:grid max-md:gap-1.5 max-md:px-5 max-md:py-4', onRow && 'cursor-pointer hover:bg-ground')}>
            {columns.map((c, i) => (
              <td key={c.key} className={cx('align-middle md:px-5 md:py-3', c.align === 'right' && 'md:text-right', 'max-md:flex max-md:items-start max-md:justify-between max-md:gap-4')}>
                {c.label && !(c.primary ?? i === 0) && <span className="shrink-0 text-[13px] text-soft md:hidden">{c.label}</span>}
                {onRow && (c.primary ?? i === 0) ? <button type="button" onClick={() => onRow(r)} className="min-w-0 text-left">{cell(c, r)}</button> : <div className="min-w-0 max-md:not-first:text-right">{cell(c, r)}</div>}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}
export function Pager({ page, total, size = 25, onPage }: { page: number; total: number; size?: number; onPage: (p: number) => void }) {
  const last = Math.max(1, Math.ceil(total / size))
  if (last < 2) return null
  return <nav aria-label="Pages" className="flex items-center justify-between gap-3 border-t px-5 py-3 text-[13px] text-soft"><span className="tabular-nums">{((page - 1) * size + 1).toLocaleString('en')} to {Math.min(page * size, total).toLocaleString('en')} of {total.toLocaleString('en')}</span><span className="flex gap-1"><IconButton icon={ChevronLeft} label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)} /><IconButton icon={ChevronRight} label="Next page" disabled={page >= last} onClick={() => onPage(page + 1)} /></span></nav>
}

// ---- Dialogs ----
export function Dialog({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId()
  useEffect(() => { const d = ref.current; if (open && d && !d.open) d.showModal(); if (!open && d?.open) d.close() }, [open])
  if (!open) return null
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose() }} onMouseDown={(e) => { if (e.target === ref.current) onClose() }} className={cx('max-h-[90dvh] w-[calc(100vw-2rem)] animate-rise overflow-hidden rounded-2xl border bg-paper p-0 text-ink shadow-2xl', wide ? 'max-w-3xl' : 'max-w-lg')}>
      <div className="flex max-h-[90dvh] flex-col">
        <header className="flex items-center justify-between gap-4 px-6 pt-5"><h2 id={id} className="text-xl">{title}</h2><IconButton icon={X} label="Close" onClick={onClose} /></header>
        <div className="grid min-h-0 gap-4 overflow-y-auto px-6 py-4">{children}</div>
        {footer && <footer className="flex flex-wrap justify-end gap-2 border-t bg-ground px-6 py-3.5">{footer}</footer>}
      </div>
    </dialog>
  )
}

type Ask = { title: string; text?: ReactNode; action: string; danger?: boolean; type?: string }
type Toast = { id: number; text: string; tone: 'good' | 'bad' }
const Ctx = createContext<{ toast: (text: string, tone?: 'good' | 'bad') => void; confirm: (a: Ask) => Promise<string | null> }>(null!)
export const useUi = () => useContext(Ctx)
export function UiProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]), [ask, setAsk] = useState<(Ask & { done: (v: string | null) => void }) | null>(null), [typed, setTyped] = useState('')
  const toast = useCallback((text: string, tone: 'good' | 'bad' = 'good') => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t.slice(-2), { id, text, tone }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'bad' ? 7000 : 3500)
  }, [])
  const confirm = useCallback((a: Ask) => new Promise<string | null>((done) => { setTyped(''); setAsk({ ...a, done }) }), [])
  const finish = (v: string | null) => { ask?.done(v); setAsk(null) }
  const locked = !!ask?.type && typed !== ask.type
  return (
    <Ctx.Provider value={{ toast, confirm }}>
      {children}
      <Dialog open={!!ask} onClose={() => finish(null)} title={ask?.title} footer={<><Button onClick={() => finish(null)}>Cancel</Button><Button variant={ask?.danger ? 'danger' : 'primary'} disabled={locked} onClick={() => finish(typed || 'yes')}>{ask?.action}</Button></>}>
        {ask?.text && <div className="text-sm text-soft">{ask.text}</div>}
        {ask?.type && <Input label={<>Type <strong className="font-mono">{ask.type}</strong> to confirm</>} value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />}
      </Dialog>
      <div aria-live="polite" popover="manual" ref={(el) => { if (el) { if (toasts.length) { if (el.matches(':popover-open')) el.hidePopover(); el.showPopover() } else if (el.matches(':popover-open')) el.hidePopover() } }} className="fixed inset-auto bottom-5 left-1/2 m-0 w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 gap-2 bg-transparent p-0 open:grid">
        {toasts.map((t) => <div key={t.id} className="flex animate-rise items-center gap-3 rounded-xl bg-[#0b0b0a] px-4 py-3 text-sm text-white shadow-xl">{t.tone === 'good' ? <Check size={16} className="shrink-0 text-[#ffd60a]" /> : <AlertTriangle size={16} className="shrink-0 text-[#ff8a80]" />}{t.text}</div>)}
      </div>
    </Ctx.Provider>
  )
}
