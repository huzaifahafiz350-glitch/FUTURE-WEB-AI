import { Badge, Button, buttonClass, Card, Checkbox, cx, DataTable, Dialog, Empty, IconButton, Input, Notice, PageHeader, Pager, Select, Spinner, Tabs, TagInput, Textarea, useUi } from '@fwai/ui'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Bot, Check, CheckCheck, Clock, Contact as ContactIcon, Download, Inbox as InboxIcon, Info, Plus, RotateCw, Send, Smartphone, StickyNote, Trash2, TriangleAlert, UserRound } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Failed, Gate, RangePicker, SearchBox, TONE, WA_STATUS } from '../../components/common.tsx'
import { api, download, query } from '../../lib/api.ts'
import { ago, dateTime, daysAgo, num, phone, sentence, time } from '../../lib/format.ts'
import { useApi, useSend, useSession } from '../../lib/session.tsx'

// ---- Connections ----
type Account = { id: string; label: string; provider: string; phoneNumber: string | null; displayName: string | null; status: string; desired: string; health: 'healthy' | 'stale' | 'offline'; lastConnectedAt: string | null; lastHeartbeatAt: string | null; lastError: string | null; reconnectAttempts: number }

export function Connections() {
  const { can } = useSession(), { confirm } = useUi(), q = useApi<{ items: Account[]; limit: number; mock: boolean }>('/connections', { every: 15_000 })
  const [adding, setAdding] = useState(false), [scan, setScan] = useState<string | null>(null), [sim, setSim] = useState<Account | null>(null), [rename, setRename] = useState<Account | null>(null)
  const send = useSend(['/connections', '/overview', '/usage']), manage = can('connections.manage')
  if (q.isError) return <Failed error={q.error} retry={q.refetch} />
  if (!q.data) return <Spinner />
  const { items, limit, mock } = q.data, full = limit >= 0 && items.length >= limit
  const act = (a: Account, action: string) => send.mutate({ path: `/connections/${a.id}/${action}` })
  const unlink = async (a: Account) => { if (await confirm({ title: `Unlink ${a.label}?`, text: 'The assistant stops on this number and the login is removed. Your conversations stay. To use it again you scan a new QR code.', action: 'Unlink', danger: true })) act(a, 'logout') }
  const remove = async (a: Account) => { if (await confirm({ title: `Delete ${a.label}?`, text: 'This also deletes every conversation and message of this number. It cannot be undone.', action: 'Delete', danger: true, type: a.label })) send.mutate({ method: 'DELETE', path: `/connections/${a.id}` }) }
  return (
    <>
      <PageHeader title="WhatsApp" text={`${items.length} of ${limit < 0 ? 'unlimited' : limit} numbers used in your plan`} actions={manage && <Button variant="primary" icon={Plus} onClick={() => setAdding(true)} disabled={full}>Connect a number</Button>} />
      <div className="grid gap-5">
        {full && manage && items.length > 0 && <Notice title="All numbers of your plan are in use" actions={can('billing.view') && <Link to="/app/billing" className={buttonClass('plain', 'sm')}>See plans</Link>} />}
        {!items.length ? <Card><Empty icon={Smartphone} title="No number connected yet" action={manage && <Button variant="primary" onClick={() => setAdding(true)}>Connect a number</Button>}>Link WhatsApp or WhatsApp Business from your phone. It takes about a minute.</Empty></Card> : (
          <Card pad={false}><ul>{items.map((a) => (
            <li key={a.id} className="grid gap-3 border-b px-5 py-4 last:border-0 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
              <div className="grid gap-1"><div className="flex flex-wrap items-center gap-2"><button type="button" disabled={!manage} onClick={() => setRename(a)} className="font-display text-lg font-semibold enabled:hover:underline">{a.label}</button><Badge dot tone={TONE[a.status]}>{WA_STATUS[a.status] ?? sentence(a.status)}</Badge>{a.provider === 'MOCK' && <Badge tone="warn">Test phone</Badge>}{a.health === 'stale' && <Badge tone="warn">Not reporting</Badge>}</div>
                <p className="text-sm text-soft">{phone(a.phoneNumber) ?? 'No number yet'}{a.lastConnectedAt && ` · connected ${dateTime(a.lastConnectedAt)}`}{a.status === 'CONNECTED' && a.lastHeartbeatAt && ` · last checked ${ago(a.lastHeartbeatAt)}`}</p>
                {a.lastError && <p className="text-sm text-bad">{a.lastError}</p>}{a.health === 'stale' && <p className="text-sm text-warn">The WhatsApp service has not reported for a while. It may be restarting.</p>}</div>
              {manage && <div className="flex flex-wrap gap-2">
                {a.status === 'QR' && <Button size="sm" variant="primary" onClick={() => setScan(a.id)}>Show QR code</Button>}
                {a.provider === 'MOCK' && a.status === 'CONNECTED' && <Button size="sm" onClick={() => setSim(a)}>Send a test message</Button>}
                {a.desired === 'CONNECTED' ? <Button size="sm" onClick={() => act(a, 'disconnect')}>Disconnect</Button> : <Button size="sm" variant="primary" onClick={() => { act(a, 'connect'); setScan(a.id) }}>Connect</Button>}
                {a.status !== 'LOGGED_OUT' && <Button size="sm" onClick={() => unlink(a)}>Unlink</Button>}
                <IconButton icon={Trash2} label={`Delete ${a.label}`} onClick={() => remove(a)} />
              </div>}
            </li>))}</ul></Card>
        )}
        <Notice tone="warn" title="This is not an official WhatsApp connection">Numbers are linked through WhatsApp Web. WhatsApp may limit or block a number that uses automation, so do not use a number that you cannot afford to lose. Future Web AI only answers people who wrote to you first and has no bulk messaging.</Notice>
      </div>
      {adding && <AddNumber onClose={() => setAdding(false)} onAdded={(id) => { setAdding(false); setScan(id) }} />}
      {scan && <Scan id={scan} mock={mock} onClose={() => setScan(null)} />}
      {sim && <Simulate account={sim} onClose={() => setSim(null)} />}
      {rename && <Rename account={rename} onClose={() => setRename(null)} />}
    </>
  )
}
function AddNumber({ onClose, onAdded }: { onClose: () => void; onAdded: (id: string) => void }) {
  const [label, setLabel] = useState(''), [ok, setOk] = useState(false), send = useSend<{ id: string }>(['/connections', '/overview', '/usage'])
  const go = () => send.mutate({ path: '/connections', body: { label, acceptRisk: ok } }, { onSuccess: (r) => onAdded(r.id) })
  return <Dialog open onClose={onClose} title="Connect a number" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={send.isPending} disabled={!ok || !label.trim()} onClick={go}>Continue</Button></>}>
    <Input label="Name for this number" placeholder="Shop number" value={label} maxLength={60} autoFocus onChange={(e) => setLabel(e.target.value)} />
    <Notice tone="warn" title="Read this first">The link uses WhatsApp Web, which is not an official way to automate a business number. WhatsApp can restrict or ban the number. Use a number that you can replace, and never send unwanted messages.</Notice>
    <Checkbox label="I understand the risk and I am allowed to use this number" checked={ok} onChange={(e) => setOk(e.target.checked)} />
  </Dialog>
}
function Scan({ id, mock, onClose }: { id: string; mock: boolean; onClose: () => void }) {
  const q = useApi<{ status: string; image: string | null }>(`/connections/${id}/qr`, { every: 2000 }), sim = useSend(['/connections'])
  const s = q.data?.status, done = s === 'CONNECTED'
  return <Dialog open onClose={onClose} title={done ? 'Number connected' : 'Scan with your phone'} footer={<Button variant={done ? 'primary' : 'plain'} onClick={onClose}>{done ? 'Done' : 'Close'}</Button>}>
    {done ? <Empty icon={Check} title="This number is ready">New messages now appear in your inbox. The assistant answers when it is switched on.</Empty> : (
      <div className="grid gap-5 sm:grid-cols-[auto_1fr] sm:items-center">
        <div className="grid size-56 place-items-center justify-self-center rounded-xl border bg-white p-2 text-[#0b0b0a]">{q.data?.image ? <img src={q.data.image} alt="QR code for linking WhatsApp" className="size-full" /> : s === 'ERROR' || s === 'LOGGED_OUT' || s === 'DISCONNECTED' ? <p className="p-3 text-center text-sm">This code is no longer valid. Close this window and choose Connect.</p> : <Spinner label="Waiting for a code" />}</div>
        <ol className="grid gap-2 text-sm">{['Open WhatsApp on your phone', 'Go to Settings, then Linked devices', 'Tap Link a device', 'Point the camera at this code'].map((t, i) => <li key={t} className="flex gap-2.5"><span className="font-display font-bold">{i + 1}</span>{t}</li>)}<li className="text-soft">The code changes by itself. Keep it private, because it signs in to your WhatsApp.</li></ol>
      </div>)}
    {mock && !done && <Notice tone="warn" title="Test mode" actions={<Button size="sm" variant="dark" busy={sim.isPending} disabled={!q.data?.image} onClick={() => sim.mutate({ path: `/connections/${id}/simulate`, body: { action: 'scan' } })}>Simulate the scan</Button>}>This code belongs to a simulated phone. A real phone cannot scan it.</Notice>}
  </Dialog>
}
function Simulate({ account, onClose }: { account: Account; onClose: () => void }) {
  const [v, set] = useState({ phone: '8801700000001', name: 'Test customer', text: '' }), send = useSend(['/conversations'], { ok: 'Message received. Look in the inbox.' })
  return <Dialog open onClose={onClose} title="Write as a customer" footer={<><Button onClick={onClose}>Close</Button><Button variant="primary" busy={send.isPending} disabled={!v.text.trim()} onClick={() => send.mutate({ path: `/connections/${account.id}/simulate`, body: { action: 'message', ...v } }, { onSuccess: () => set({ ...v, text: '' }) })}>Send</Button></>}>
    <Notice tone="warn">Nothing goes to WhatsApp. The message runs through your real FAQs, rules and assistant.</Notice>
    <div className="grid gap-4 sm:grid-cols-2"><Input label="Customer name" value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} /><Input label="Phone, digits only" value={v.phone} onChange={(e) => set({ ...v, phone: e.target.value.replace(/\D/g, '') })} /></div>
    <Textarea label="Message" autoFocus value={v.text} onChange={(e) => set({ ...v, text: e.target.value })} />
  </Dialog>
}
function Rename({ account, onClose }: { account: Account; onClose: () => void }) {
  const [label, set] = useState(account.label), send = useSend(['/connections'], { ok: 'Name saved' })
  return <Dialog open onClose={onClose} title="Rename number" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={send.isPending} disabled={!label.trim()} onClick={() => send.mutate({ method: 'PATCH', path: `/connections/${account.id}`, body: { label } }, { onSuccess: onClose })}>Save</Button></>}><Input label="Name" value={label} autoFocus maxLength={60} onChange={(e) => set(e.target.value)} /></Dialog>
}

// ---- Inbox ----
type Person = { id: string; name: string | null; pushName: string | null; phone: string | null; email: string | null; notes: string | null; tags: string[]; language: string | null; createdAt: string }
type Conv = { id: string; status: string; aiPaused: boolean; handoverAt: string | null; handoverReason: string | null; assignedToId: string | null; tags: string[]; unreadCount: number; lastMessageAt: string; lastMessagePreview: string; createdAt: string; contact: Person; account: { id: string; label: string; phoneNumber: string | null; status: string } }
type Msg = { id: string; direction: 'IN' | 'OUT'; source: string; type: string; body: string; status: string; error: string | null; createdAt: string; sentById: string | null }
type Note = { id: string; authorId: string; body: string; createdAt: string }
export type Team = { members: { userId: string; name: string; email?: string; role: { id: string; key: string; name: string }; lastLoginAt?: string | null; openConversations?: number }[]; invitations: { id: string; email: string; roleId: string; expiresAt: string }[] }
const who = (c: { name: string | null; pushName: string | null; phone: string | null }) => c.name || c.pushName || phone(c.phone) || 'Unknown'
const LANG: Record<string, string> = { bn: 'Bengali', banglish: 'Banglish', en: 'English' }
const Avatar = ({ name }: { name: string }) => <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-sunken font-display font-semibold">{[...name.replace(/^\+/, '')][0]?.toUpperCase()}</span>

export function Inbox() {
  const { id } = useParams(), go = useNavigate(), [sp, setSp] = useSearchParams(), [page, setPage] = useState(1), [q, setQ] = useState('')
  const status = sp.get('status') ?? 'all', mine = sp.get('assigned') ?? ''
  const list = useApi<{ items: Conv[]; total: number }>(`/conversations${query({ page, q, status: status === 'all' ? '' : status, assigned: mine, limit: 30 })}`, { keep: true, every: 30_000 })
  const set = (k: string, v: string) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n, { replace: true }); setPage(1) }
  return (
    <div className="grid h-full min-h-0 md:grid-cols-[320px_minmax(0,1fr)]">
      <section aria-label="Conversations" className={cx('flex min-h-0 flex-col border-r bg-paper', id && 'max-md:hidden')}>
        <div className="grid gap-3 border-b p-4"><h1 className="text-2xl">Inbox</h1><SearchBox value={q} onChange={(v) => { setQ(v); setPage(1) }} placeholder="Search people and messages" /><Tabs value={status} onChange={(v) => set('status', v === 'all' ? '' : v)} items={[{ value: 'all', label: 'All' }, { value: 'unread', label: 'Unread' }, { value: 'PENDING', label: 'Waiting' }, { value: 'RESOLVED', label: 'Done' }]} /><Select aria-label="Assigned to" value={mine} onChange={(e) => set('assigned', e.target.value)} options={{ '': 'Assigned to anyone', me: 'Assigned to me', none: 'Not assigned' }} /></div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {list.isError ? <div className="p-4"><Failed error={list.error} retry={list.refetch} /></div> : !list.data ? <Spinner /> : !list.data.items.length ? <Empty icon={InboxIcon} title={q || status !== 'all' || mine ? 'Nothing matches' : 'No conversations yet'}>{q || status !== 'all' || mine ? 'Try another filter.' : 'They appear here when a customer writes to a connected number.'}</Empty> : (
            <ul>{list.data.items.map((c) => <li key={c.id}><button type="button" onClick={() => go({ pathname: `/app/inbox/${c.id}`, search: sp.toString() })} aria-current={c.id === id} className={cx('flex w-full gap-3 border-b px-4 py-3 text-left', c.id === id ? 'bg-brand-wash' : 'hover:bg-ground')}><Avatar name={who(c.contact)} /><span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-0.5"><span className="flex items-baseline justify-between gap-2"><strong className={cx('truncate text-sm', c.unreadCount ? 'font-semibold' : 'font-medium')}>{who(c.contact)}</strong><span className="shrink-0 text-xs text-soft">{ago(c.lastMessageAt)}</span></span><span className="flex items-center gap-2"><span className={cx('min-w-0 flex-1 truncate text-[13px]', c.unreadCount ? 'text-ink' : 'text-soft')}>{c.lastMessagePreview || 'No text'}</span>{c.status === 'PENDING' && <span title="Waiting for a person" className="text-warn"><UserRound size={14} aria-label="Waiting for a person" /></span>}{c.unreadCount > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-full bg-brand px-1.5 text-[11px] font-bold text-brand-ink">{c.unreadCount}</span>}</span></span></button></li>)}</ul>)}
          {list.data && <Pager page={page} total={list.data.total} size={30} onPage={setPage} />}
        </div>
      </section>
      {id ? <Thread key={id} id={id} back={() => go({ pathname: '/app/inbox', search: sp.toString() })} /> : <div className="grid place-items-center max-md:hidden"><Empty icon={InboxIcon} title="Choose a conversation" /></div>}
    </div>
  )
}
const BY: Record<string, string> = { AI: 'AI', FAQ: 'FAQ', AUTOMATION: 'Automation', SYSTEM: 'Automatic' }
function Tick({ m }: { m: Msg }) {
  const [I, label] = m.status === 'FAILED' ? [TriangleAlert, 'Not sent'] : m.status === 'READ' ? [CheckCheck, 'Read'] : m.status === 'DELIVERED' ? [CheckCheck, 'Delivered'] : m.status === 'SENT' ? [Check, 'Sent'] : [Clock, 'Sending']
  return <span title={label} className={cx('inline-flex', m.status === 'FAILED' && 'text-bad', m.status === 'READ' && 'text-info')}><I size={13} aria-label={label} /></span>
}
function Thread({ id, back }: { id: string; back: () => void }) {
  const { me, org, can } = useSession(), qc = useQueryClient(), { toast } = useUi()
  const conv = useApi<Conv & { notes: Note[] }>(`/conversations/${id}`), msgs = useApi<{ items: Msg[]; more: boolean }>(`/conversations/${id}/messages`), team = useApi<Team>('/team')
  const [older, setOlder] = useState<Msg[]>([]), [more, setMore] = useState<boolean | null>(null), [text, setText] = useState(''), [side, setSide] = useState(false)
  const send = useSend(['/conversations', '/overview']), box = useRef<HTMLDivElement>(null), reply = can('inbox.reply'), c = conv.data
  const all = useMemo(() => { const seen = new Set<string>(); return [...older, ...(msgs.data?.items ?? [])].filter((m) => !seen.has(m.id) && seen.add(m.id)) }, [older, msgs.data])
  const last = all.at(-1)?.id
  useLayoutEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight }, [last])
  const patch = (body: Record<string, unknown>) => send.mutate({ method: 'PATCH', path: `/conversations/${id}`, body })
  const unread = c?.unreadCount
  useEffect(() => { if (unread && reply && document.visibilityState === 'visible') void api('PATCH', `/conversations/${id}`, { read: true }).catch(() => {}) }, [unread, id, reply])
  const load = useMutation({ mutationFn: () => api<{ items: Msg[]; more: boolean }>('GET', `/conversations/${id}/messages${query({ before: all[0]?.createdAt })}`), onSuccess: (r) => { setOlder([...r.items, ...older]); setMore(r.more) }, onError: (e) => toast(e.message, 'bad') })
  const submit = () => { const t = text.trim(); if (!t || send.isPending) return; send.mutate({ path: `/conversations/${id}/messages`, body: { text: t } }, { onSuccess: () => { setText(''); void qc.invalidateQueries({ queryKey: [org!.id, `/conversations/${id}/messages`] }) } }) }
  if (conv.isError) return <div className="p-5"><Failed error={conv.error} /></div>
  if (!c) return <Spinner />
  const name = who(c.contact), nameOf = (u: string | null) => team.data?.members.find((m) => m.userId === u)?.name ?? 'Team'
  let day = ''
  return (
    <div className={cx('grid min-h-0 min-w-0', side ? 'lg:grid-cols-[minmax(0,1fr)_300px]' : '')}>
      <section aria-label={`Conversation with ${name}`} className={cx('flex min-h-0 min-w-0 flex-col', side && 'max-lg:hidden')}>
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-paper px-4 py-2.5"><IconButton icon={ArrowLeft} label="Back to the list" onClick={back} className="md:hidden" /><div className="min-w-0 flex-1"><h2 className="truncate text-lg leading-tight">{name}</h2><p className="truncate text-xs text-soft">{[phone(c.contact.phone), c.account.label].filter(Boolean).join(' · ')}</p></div>
          {reply && <><Button size="sm" variant={c.aiPaused ? 'primary' : 'plain'} icon={Bot} disabled={send.isPending} onClick={() => patch({ aiPaused: !c.aiPaused })}><span className="max-sm:sr-only">{c.aiPaused ? 'Give back to AI' : 'Pause AI'}</span></Button><Button size="sm" icon={Check} disabled={send.isPending} onClick={() => patch({ status: c.status === 'RESOLVED' ? 'OPEN' : 'RESOLVED' })}><span className="max-sm:sr-only">{c.status === 'RESOLVED' ? 'Reopen' : 'Mark done'}</span></Button></>}
          <IconButton icon={Info} label="Details" aria-pressed={side} onClick={() => setSide(!side)} /></header>
        {c.status === 'PENDING' && <div className="px-4 pt-3"><Notice tone="warn" title="Waiting for a person">{c.handoverReason ?? 'The assistant handed this chat over.'}</Notice></div>}
        {c.account.status !== 'CONNECTED' && <div className="px-4 pt-3"><Notice tone="bad" title={`${c.account.label} is not connected`} actions={can('connections.view') && <Link to="/app/connections" className={buttonClass('plain', 'sm')}>Open connections</Link>}>You cannot reply until it is back.</Notice></div>}
        <div ref={box} className="min-h-0 flex-1 overflow-y-auto px-4 py-4"><div className="mx-auto grid max-w-3xl gap-2">
          {msgs.isError && <Failed error={msgs.error} retry={msgs.refetch} />}{msgs.isPending && <Spinner />}
          {(more ?? msgs.data?.more) && <Button size="sm" variant="ghost" className="mx-auto" busy={load.isPending} onClick={() => load.mutate()}>Load older messages</Button>}
          {all.map((m) => { const d = new Date(m.createdAt).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }), first = d !== day; day = d; const out = m.direction === 'OUT'; return <div key={m.id} className="grid gap-2">
            {first && <p className="mx-auto my-2 text-xs text-soft">{d}</p>}
            <div className={cx('grid max-w-[min(85%,560px)] gap-1', out ? 'justify-self-end justify-items-end' : 'justify-items-start')}>
              <div className={cx('rounded-2xl px-3.5 py-2 text-[15px] leading-relaxed break-words whitespace-pre-wrap', !out ? 'rounded-bl-sm border bg-paper' : m.source === 'HUMAN' ? 'rounded-br-sm bg-ink text-paper' : 'rounded-br-sm bg-brand-wash')}>{m.body || <em className="text-soft">{sentence(m.type)} message. Open WhatsApp on the phone to see it.</em>}</div>
              <span className="flex items-center gap-1.5 px-1 text-xs text-soft">{out && <span>{m.source === 'HUMAN' ? nameOf(m.sentById) : (BY[m.source] ?? m.source)}</span>}<time>{time(m.createdAt)}</time>{out && <Tick m={m} />}</span>
              {m.status === 'FAILED' && out && <span className="flex items-center gap-2 text-xs text-bad">{m.error ?? 'Not sent'}{reply && <button type="button" className="inline-flex items-center gap-1 underline" onClick={() => send.mutate({ path: `/conversations/${id}/messages/${m.id}/retry` })}><RotateCw size={12} />Send again</button>}</span>}
            </div></div> })}
        </div></div>
        {reply && <form onSubmit={(e) => { e.preventDefault(); submit() }} className="border-t bg-paper p-3"><div className="mx-auto flex max-w-3xl items-end gap-2"><div className="flex-1"><Textarea aria-label="Your reply" rows={2} maxLength={4000} placeholder={c.aiPaused ? 'Write a reply' : 'Write a reply. This pauses the AI if you chose that in the settings.'} value={text} disabled={c.account.status !== 'CONNECTED'} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }} /></div><Button type="submit" variant="primary" icon={Send} busy={send.isPending} disabled={!text.trim()} className="h-11">Send</Button></div></form>}
      </section>
      {side && <aside aria-label="Details" className="min-h-0 overflow-y-auto border-l bg-paper p-5"><div className="grid gap-5">
        <div className="flex items-center justify-between"><h3 className="text-lg">Details</h3><Button size="sm" variant="ghost" onClick={() => setSide(false)}>Close</Button></div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm"><dt className="text-soft">Status</dt><dd><Badge tone={TONE[c.status]}>{c.status === 'PENDING' ? 'Waiting' : c.status === 'RESOLVED' ? 'Done' : 'Open'}</Badge></dd><dt className="text-soft">Language</dt><dd>{LANG[c.contact.language ?? ''] ?? '–'}</dd><dt className="text-soft">Email</dt><dd className="break-all">{c.contact.email ?? '–'}</dd><dt className="text-soft">First seen</dt><dd>{dateTime(c.contact.createdAt)}</dd></dl>
        <Select label="Assigned to" disabled={!reply} value={c.assignedToId ?? ''} onChange={(e) => patch({ assignedToId: e.target.value || null })} options={[{ value: '', label: 'Nobody' }, ...(team.data?.members ?? []).filter((m) => can('inbox.assign') || m.userId === me!.user.id || m.userId === c.assignedToId).map((m) => ({ value: m.userId, label: m.name }))]} />
        <TagInput label="Tags" value={c.tags} disabled={!reply} placeholder="order, vip" onChange={(tags) => patch({ tags })} />
        {c.contact.notes && <div className="grid gap-1 text-sm"><h4 className="text-[13px] font-medium">About this contact</h4><p className="whitespace-pre-wrap text-soft">{c.contact.notes}</p></div>}
        <Notes id={id} notes={c.notes} nameOf={nameOf} write={reply} />
        <ExportChat id={id} />
      </div></aside>}
    </div>
  )
}
function Notes({ id, notes, nameOf, write }: { id: string; notes: Note[]; nameOf: (u: string) => string; write: boolean }) {
  const [t, set] = useState(''), send = useSend([`/conversations/${id}`])
  return <div className="grid gap-3"><h4 className="flex items-center gap-2 text-[13px] font-medium"><StickyNote size={14} />Private notes</h4>{write && <div className="grid gap-2"><Textarea aria-label="Note" rows={2} placeholder="Only your team sees this" value={t} onChange={(e) => set(e.target.value)} /><Button size="sm" disabled={!t.trim()} busy={send.isPending} onClick={() => send.mutate({ path: `/conversations/${id}/notes`, body: { text: t } }, { onSuccess: () => set('') })}>Add note</Button></div>}{notes.map((n) => <div key={n.id} className="rounded-lg bg-brand-wash p-3 text-sm"><p className="whitespace-pre-wrap">{n.body}</p><p className="mt-1 text-xs text-soft">{nameOf(n.authorId)} · {dateTime(n.createdAt)}</p></div>)}{!notes.length && <p className="text-sm text-soft">No notes yet.</p>}</div>
}
function ExportChat({ id }: { id: string }) { const { toast } = useUi(); return <Button size="sm" icon={Download} onClick={() => download(`/conversations/${id}/export`).catch((e) => toast(e.message, 'bad'))}>Export this chat</Button> }

// ---- History ----
export const History = () => <Gate feature="history"><HistoryList /></Gate>
function HistoryList() {
  const go = useNavigate(), [f, set] = useState({ q: '', status: '', account: '', from: daysAgo(29), to: daysAgo(0) }), [page, setPage] = useState(1), accounts = useApi<{ items: Account[] }>('/connections')
  const q = useApi<{ items: (Conv & { _count: { messages: number } })[]; total: number }>(`/history${query({ ...f, page })}`, { keep: true }), up = (p: Partial<typeof f>) => { set({ ...f, ...p }); setPage(1) }
  return <><PageHeader title="Conversation history" text="Every chat, also the ones that are done. Open one to read or export it." />
    <div className="mb-4 flex flex-wrap gap-3"><SearchBox value={f.q} onChange={(v) => up({ q: v })} placeholder="Search names, numbers and text" /><Select aria-label="Status" value={f.status} onChange={(e) => up({ status: e.target.value })} options={{ '': 'Any status', OPEN: 'Open', PENDING: 'Waiting', RESOLVED: 'Done' }} />{(accounts.data?.items.length ?? 0) > 1 && <Select aria-label="Number" value={f.account} onChange={(e) => up({ account: e.target.value })} options={[{ value: '', label: 'All numbers' }, ...accounts.data!.items.map((a) => ({ value: a.id, label: a.label }))]} />}<RangePicker from={f.from} to={f.to} onChange={up} /></div>
    {q.isError ? <Failed error={q.error} retry={q.refetch} /> : <Card pad={false}><DataTable rows={q.data?.items} onRow={(c) => go(`/app/inbox/${c.id}`)} empty={<Empty title="No conversations in this period" />} columns={[{ key: 'contact', label: 'Customer', render: (c) => <><strong className="font-medium">{who(c.contact)}</strong><span className="block text-[13px] text-soft">{phone(c.contact.phone)}</span></> }, { key: 'account', label: 'Number', render: (c) => c.account.label }, { key: 'status', label: 'Status', render: (c) => <Badge tone={TONE[c.status]}>{c.status === 'PENDING' ? 'Waiting' : c.status === 'RESOLVED' ? 'Done' : 'Open'}</Badge> }, { key: 'n', label: 'Messages', align: 'right', render: (c) => num(c._count.messages) }, { key: 'last', label: 'Last message', render: (c) => dateTime(c.lastMessageAt) }]} />{q.data && <Pager page={page} total={q.data.total} onPage={setPage} />}</Card>}
  </>
}

// ---- Contacts ----
type Row = Person & { conversations: { id: string; lastMessageAt: string }[] }
export function Contacts() {
  const { can } = useSession(), go = useNavigate(), [q, setQ] = useState(''), [page, setPage] = useState(1), [edit, setEdit] = useState<Row | null>(null)
  const list = useApi<{ items: Row[]; total: number }>(`/contacts${query({ q, page })}`, { keep: true })
  return <><PageHeader title="Contacts" text="People who wrote to you. They are added when the first message arrives." /><div className="mb-4"><SearchBox value={q} onChange={(v) => { setQ(v); setPage(1) }} placeholder="Search name, number or email" /></div>
    {list.isError ? <Failed error={list.error} retry={list.refetch} /> : <Card pad={false}><DataTable rows={list.data?.items} onRow={setEdit} empty={<Empty icon={ContactIcon} title={q ? 'Nobody matches' : 'No contacts yet'} />} columns={[{ key: 'name', label: 'Name', render: (c) => <strong className="font-medium">{who(c)}</strong> }, { key: 'phone', label: 'Phone', render: (c) => phone(c.phone) }, { key: 'lang', label: 'Language', render: (c) => LANG[c.language ?? ''] }, { key: 'tags', label: 'Tags', render: (c) => c.tags.length ? <span className="flex flex-wrap gap-1">{c.tags.map((t) => <Badge key={t}>{t}</Badge>)}</span> : null }, { key: 'last', label: 'Last message', render: (c) => (c.conversations[0] ? ago(c.conversations[0].lastMessageAt) : null) }, { key: 'x', label: '', align: 'right', render: (c) => c.conversations[0] && can('inbox.view') ? <Button size="sm" onClick={() => go(`/app/inbox/${c.conversations[0]!.id}`)}>Open chat</Button> : ' ' }]} />{list.data && <Pager page={page} total={list.data.total} onPage={setPage} />}</Card>}
    {edit && <EditContact c={edit} onClose={() => setEdit(null)} />}</>
}
function EditContact({ c, onClose }: { c: Row; onClose: () => void }) {
  const { can } = useSession(), { confirm } = useUi(), [v, set] = useState({ name: c.name ?? '', email: c.email ?? '', notes: c.notes ?? '', tags: c.tags }), send = useSend(['/contacts', '/conversations', '/history'], { ok: 'Saved' }), ok = can('contacts.manage')
  const remove = async () => { if (await confirm({ title: `Delete ${who(c)}?`, text: 'The contact and all messages with this person are deleted. This cannot be undone.', action: 'Delete', danger: true })) send.mutate({ method: 'DELETE', path: `/contacts/${c.id}` }, { onSuccess: onClose }) }
  return <Dialog open onClose={onClose} title={who(c)} footer={ok && <><Button variant="danger" className="mr-auto" onClick={remove}>Delete</Button><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={send.isPending} onClick={() => send.mutate({ method: 'PATCH', path: `/contacts/${c.id}`, body: { ...v, name: v.name || null, notes: v.notes || null } }, { onSuccess: onClose })}>Save</Button></>}>
    <p className="text-sm text-soft">{phone(c.phone) ?? 'Number hidden by WhatsApp'}{c.pushName && ` · calls themselves ${c.pushName}`}</p><fieldset disabled={!ok} className="grid gap-4"><Input label="Name" value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} /><Input label="Email" type="email" value={v.email} onChange={(e) => set({ ...v, email: e.target.value })} /><TagInput label="Tags" disabled={!ok} value={v.tags} onChange={(tags) => set({ ...v, tags })} /><Textarea label="Notes" value={v.notes} onChange={(e) => set({ ...v, notes: e.target.value })} /></fieldset></Dialog>
}
