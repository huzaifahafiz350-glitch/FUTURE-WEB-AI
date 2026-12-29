import { NODE_TYPES, validateWorkflow, type NodeType, type Workflow, type WorkflowIssue } from '@fwai/shared'
import { Badge, Button, Card, cx, DataTable, Dialog, Empty, IconButton, Input, Notice, PageHeader, Select, Spinner, Switch, TagInput, Textarea, useUi } from '@fwai/ui'
import { addEdge, Background, Controls, Handle, Position, ReactFlow, ReactFlowProvider, useEdgesState, useNodesState, useReactFlow, type Connection, type Edge, type Node, type NodeProps } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { ArrowLeft, Bot, CalendarClock, Clock, Hand, Hash, Languages, MessageCircleQuestion, MessageSquare, Plus, Search, Send, Sparkles, Tag, Trash2, TriangleAlert, UserRoundCheck, Workflow as WorkflowIcon, type LucideIcon } from 'lucide-react'
import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { useBeforeUnload, useNavigate, useParams } from 'react-router-dom'
import { Failed, Gate } from '../../components/common.tsx'
import { ago, dateTime, num } from '../../lib/format.ts'
import { useApi, useSend, useSession } from '../../lib/session.tsx'
import type { Team } from './messaging.tsx'

type Rule = { id: string; name: string; enabled: boolean; priority: number; graph: Workflow }
type Block = Node<Record<string, unknown>, 'block'> & { data: { type: NodeType; values: Record<string, unknown> } }
const ICON: Record<NodeType, LucideIcon> = { 'trigger.keyword': Hash, 'trigger.first_message': Sparkles, 'trigger.any_message': MessageSquare, 'trigger.outside_hours': CalendarClock, 'condition.contains': Search, 'condition.business_hours': Clock, 'condition.language': Languages, 'condition.has_tag': Tag, 'action.send_message': Send, 'action.faq_reply': MessageCircleQuestion, 'action.ai_reply': Bot, 'action.handover': Hand, 'action.add_tag': Tag, 'action.assign': UserRoundCheck }
const GROUP = { trigger: 'Starts when', condition: 'Check', action: 'Do' } as const
const DEFAULTS: Partial<Record<NodeType, Record<string, unknown>>> = { 'trigger.keyword': { keywords: [], match: 'contains' }, 'condition.contains': { keywords: [] }, 'condition.language': { language: 'bn' }, 'condition.has_tag': { tag: '' }, 'action.send_message': { text: '' }, 'action.add_tag': { tag: '' }, 'action.assign': { userId: '' } }
const node = (id: string, type: NodeType, x: number, y: number, data: Record<string, unknown> = {}) => ({ id, type, position: { x, y }, data })
const edge = (source: string, target: string, sourceHandle: 'true' | 'false' | 'out' = 'out') => ({ id: `${source}-${sourceHandle}-${target}`, source, target, sourceHandle })
const STARTS: { name: string; text: string; graph: Workflow }[] = [
  { name: 'Price question', text: 'Tag it, then let the AI answer', graph: { nodes: [node('a', 'trigger.keyword', 0, 80, { keywords: ['price', 'dam', 'দাম'], match: 'contains' }), node('b', 'action.add_tag', 300, 80, { tag: 'price' }), node('c', 'action.ai_reply', 600, 80)], edges: [edge('a', 'b'), edge('b', 'c')] } },
  { name: 'Order help after hours', text: 'A different answer when you are closed', graph: { nodes: [node('a', 'trigger.keyword', 0, 100, { keywords: ['order', 'অর্ডার'], match: 'contains' }), node('b', 'condition.business_hours', 300, 100), node('c', 'action.handover', 620, 0, {}), node('d', 'action.send_message', 620, 200, { text: 'আমরা এখন বন্ধ আছি। খোলার পর আপনার অর্ডার নিয়ে কথা বলব।' })], edges: [edge('a', 'b'), edge('b', 'c', 'true'), edge('b', 'd', 'false')] } },
  { name: 'New rule', text: 'Start with an empty canvas', graph: { nodes: [], edges: [] } },
]

export const Rules = () => <Gate feature="automation"><RuleList /></Gate>
function RuleList() {
  const { can } = useSession(), ok = can('automation.manage'), go = useNavigate(), { confirm } = useUi(), [adding, setAdding] = useState(false)
  const q = useApi<{ items: (Rule & { runs: number; lastRunAt: string | null; issues: number })[] }>('/rules'), send = useSend<Rule>(['/rules'])
  const add = (s: (typeof STARTS)[number]) => send.mutate({ path: '/rules', body: { name: s.name, priority: 100, graph: s.graph } }, { onSuccess: (r) => go(`/app/automation/${r.id}`) })
  if (q.isError) return <Failed error={q.error} retry={q.refetch} />
  return <><PageHeader title="Automation" text="Rules run before the AI, from the lowest order number up. The first rule that answers ends the search." actions={ok && <Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>New rule</Button>} />
    <Card pad={false}><DataTable rows={q.data?.items} onRow={(r) => go(`/app/automation/${r.id}`)} empty={<Empty icon={WorkflowIcon} title="No rules yet" action={ok && <Button variant="primary" onClick={() => setAdding(true)}>Build a rule</Button>}>Without rules, messages go to your FAQs first and then to the AI.</Empty>} columns={[{ key: 'name', label: 'Rule', render: (r) => <><strong className="font-medium">{r.name}</strong>{r.issues > 0 && <span className="ml-2"><Badge tone="warn">{r.issues} to fix</Badge></span>}</> }, { key: 'priority', label: 'Order', align: 'right' }, { key: 'runs', label: 'Runs', align: 'right', render: (r) => num(r.runs) }, { key: 'last', label: 'Last run', render: (r) => (r.lastRunAt ? ago(r.lastRunAt) : null) }, { key: 'on', label: 'On', align: 'right', render: (r) => <span className="inline-flex items-center gap-2 align-middle"><Switch label={<span className="sr-only">Run {r.name}</span>} checked={r.enabled} disabled={!ok || send.isPending} onChange={(enabled) => send.mutate({ path: `/rules/${r.id}/toggle`, body: { enabled } })} />{ok && <IconButton icon={Trash2} label={`Delete ${r.name}`} onClick={async () => { if (await confirm({ title: `Delete ${r.name}?`, action: 'Delete', danger: true })) send.mutate({ method: 'DELETE', path: `/rules/${r.id}` }) }} />}</span> }]} /></Card>
    <Dialog open={adding} onClose={() => setAdding(false)} title="Start a rule"><ul className="grid gap-2">{STARTS.map((s) => <li key={s.name}><button type="button" disabled={send.isPending} onClick={() => add(s)} className="w-full rounded-xl border p-4 text-left hover:border-ink"><strong className="font-display text-lg font-semibold">{s.name}</strong><span className="block text-sm text-soft">{s.text}</span></button></li>)}</ul></Dialog></>
}

const Flow = createContext<{ bad: Set<string>; people: Record<string, string> }>({ bad: new Set(), people: {} })
function summary(type: NodeType, v: Record<string, unknown>, people: Record<string, string>): string {
  const list = (v.keywords as string[] | undefined) ?? []
  switch (type) {
    case 'trigger.keyword': return list.length ? `${v.match === 'exact' ? 'Is exactly' : 'Contains'}: ${list.join(', ')}` : 'Choose keywords'
    case 'condition.contains': return list.length ? list.join(', ') : 'Choose words'
    case 'trigger.first_message': return 'A customer writes for the first time'
    case 'trigger.any_message': return 'Every incoming message'
    case 'trigger.outside_hours': return 'A message comes when you are closed'
    case 'condition.business_hours': return 'Are you open now?'
    case 'condition.language': return ({ bn: 'Bengali', banglish: 'Banglish', en: 'English' } as Record<string, string>)[String(v.language)] ?? ''
    case 'condition.has_tag': case 'action.add_tag': return String(v.tag || 'Choose a tag')
    case 'action.send_message': return String(v.text || 'Write a message')
    case 'action.faq_reply': return 'Answers when an FAQ matches'
    case 'action.ai_reply': return 'From the knowledge base'
    case 'action.handover': return String(v.message || 'With the standard message')
    case 'action.assign': return people[String(v.userId)] ?? 'Choose a team member'
  }
}
const dot = '!size-3.5 !border-2 !border-paper !bg-ink'
function BlockView({ id, data, selected }: NodeProps<Block>) {
  const { bad, people } = useContext(Flow), def = NODE_TYPES[data.type], I = ICON[data.type]
  return <div className={cx('w-60 rounded-xl border-2 bg-paper text-left shadow-sm', selected ? 'border-ink' : bad.has(id) ? 'border-bad' : 'border-line')}>
    {def.group !== 'trigger' && <Handle type="target" position={Position.Left} className={dot} />}
    <div className={cx('flex items-center gap-2 rounded-t-[10px] px-3 py-2 text-[13px] font-medium', def.group === 'trigger' ? 'bg-brand text-brand-ink' : def.group === 'condition' ? 'bg-sunken' : 'bg-ink text-paper')}><I size={15} />{def.label}</div>
    <p className="line-clamp-2 px-3 py-2.5 text-[13px]">{summary(data.type, data.values, people)}</p>
    {def.group === 'condition' ? <div className="grid justify-items-end border-t text-[13px]"><span className="relative px-4 py-1.5">Yes<Handle type="source" id="true" position={Position.Right} className={dot} /></span><span className="relative px-4 py-1.5">No<Handle type="source" id="false" position={Position.Right} className={dot} /></span></div> : <Handle type="source" id="out" position={Position.Right} className={dot} />}
  </div>
}
const nodeTypes = { block: BlockView }
const toBlocks = (g: Workflow): Block[] => g.nodes.map((n) => ({ id: n.id, type: 'block', position: n.position, data: { type: n.type, values: n.data } }))
const toGraph = (nodes: Block[], edges: Edge[]): Workflow => ({ nodes: nodes.map((n) => ({ id: n.id, type: n.data.type, position: { x: Math.round(n.position.x), y: Math.round(n.position.y) }, data: n.data.values })), edges: edges.map((e) => ({ id: e.id, source: e.source, target: e.target, sourceHandle: (e.sourceHandle ?? 'out') as 'out' })) })

export function RuleEditor() {
  const { id } = useParams(), q = useApi<Rule & { executions: { id: string; path: string[]; handled: boolean; error: string | null; createdAt: string }[] }>(`/rules/${id}`)
  if (q.isError) return <div className="p-6"><Failed error={q.error} retry={q.refetch} /></div>
  return q.data ? <ReactFlowProvider><Editor key={q.data.id} rule={q.data} runs={q.data.executions} /></ReactFlowProvider> : <Spinner />
}
function Editor({ rule, runs }: { rule: Rule; runs: { id: string; path: string[]; handled: boolean; error: string | null; createdAt: string }[] }) {
  const { can } = useSession(), ok = can('automation.manage'), go = useNavigate(), { confirm, toast } = useUi(), flow = useReactFlow(), team = useApi<Team>('/team')
  const [nodes, setNodes, onNodes] = useNodesState<Block>(toBlocks(rule.graph)), [edges, setEdges, onEdges] = useEdgesState<Edge>(rule.graph.edges as Edge[]), [name, setName] = useState(rule.name), [priority, setPriority] = useState(rule.priority), [saved, setSaved] = useState(() => JSON.stringify([rule.name, rule.priority, toGraph(toBlocks(rule.graph), rule.graph.edges as Edge[])])), [panel, setPanel] = useState<'add' | 'runs'>('add')
  const send = useSend(['/rules']), graph = useMemo(() => toGraph(nodes, edges), [nodes, edges]), dirty = JSON.stringify([name, priority, graph]) !== saved
  const issues: WorkflowIssue[] = useMemo(() => validateWorkflow(graph), [graph]), bad = useMemo(() => new Set(issues.flatMap((i) => i.nodeId ?? [])), [issues]), people = useMemo(() => Object.fromEntries((team.data?.members ?? []).map((m) => [m.userId, m.name])), [team.data]), chosen = nodes.filter((n) => n.selected), one = chosen.length === 1 ? chosen[0] : undefined
  useBeforeUnload((e) => { if (dirty) e.preventDefault() })
  // Opening the rule on a phone needs a bit of time before the canvas knows its size.
  useEffect(() => { const t = setTimeout(() => void flow.fitView({ padding: 0.2, maxZoom: 1 }), 80); return () => clearTimeout(t) }, [flow])
  const add = (type: NodeType) => { const box = document.querySelector('.react-flow')!.getBoundingClientRect(), p = flow.screenToFlowPosition({ x: box.x + box.width / 2 - 120, y: box.y + box.height / 2 - 40 }), id = crypto.randomUUID().slice(0, 8); setNodes((n) => [...n.map((x) => ({ ...x, selected: false })), { id, type: 'block', position: { x: p.x + (n.length % 5) * 24, y: p.y + (n.length % 5) * 24 }, data: { type, values: structuredClone(DEFAULTS[type] ?? {}) }, selected: true }]) }
  const connect = (c: Connection) => { if (c.source === c.target) return; const handle = c.sourceHandle ?? 'out'; setEdges((es) => addEdge({ ...c, id: `${c.source}-${handle}-${c.target}` }, es.filter((e) => !(e.source === c.source && (e.sourceHandle ?? 'out') === handle)))) }
  const change = (values: Record<string, unknown>) => setNodes((n) => n.map((x) => (x.id === one!.id ? { ...x, data: { ...x.data, values } } : x)))
  const drop = () => { const ids = new Set(chosen.map((n) => n.id)); setNodes((n) => n.filter((x) => !ids.has(x.id))); setEdges((e) => e.filter((x) => !ids.has(x.source) && !ids.has(x.target))) }
  const save = (then?: () => void) => { const state = JSON.stringify([name, priority, graph]); send.mutate({ method: 'PUT', path: `/rules/${rule.id}`, body: { name, priority, graph } }, { onSuccess: () => { setSaved(state); if (then) then(); else toast('Rule saved') } }) }
  const toggle = (enabled: boolean) => { const flip = () => send.mutate({ path: `/rules/${rule.id}/toggle`, body: { enabled } }); if (enabled && dirty) save(flip); else flip() }
  const leave = async () => { if (!dirty || (await confirm({ title: 'Leave without saving?', text: 'Your last changes to this rule will be lost.', action: 'Leave', danger: true }))) go('/app/automation') }
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b bg-paper px-4 py-2.5"><IconButton icon={ArrowLeft} label="Back to the rules" onClick={leave} /><div className="min-w-40 flex-1"><Input aria-label="Rule name" value={name} disabled={!ok} maxLength={100} onChange={(e) => setName(e.target.value)} /></div><label className="flex items-center gap-2 text-sm">Order<span className="w-20"><Input aria-label="Order" type="number" min={0} max={1000} disabled={!ok} value={priority} onChange={(e) => setPriority(Math.max(0, Math.min(1000, Math.round(Number(e.target.value)))))} /></span></label><Switch label={rule.enabled ? 'On' : 'Off'} checked={rule.enabled} disabled={!ok || send.isPending || (!rule.enabled && issues.length > 0)} onChange={toggle} />{ok && <Button variant="primary" disabled={!dirty || !name.trim()} busy={send.isPending} onClick={() => save()}>Save</Button>}</div>
      <div className="grid min-h-0 flex-1 max-md:grid-rows-[minmax(0,1fr)_minmax(0,42%)] md:grid-cols-[minmax(0,1fr)_300px]">
        <div className="relative min-h-0 min-w-0"><Flow.Provider value={{ bad, people }}><ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodes} onEdgesChange={onEdges} onConnect={connect} nodesDraggable={ok} nodesConnectable={ok} deleteKeyCode={ok ? ['Backspace', 'Delete'] : null} minZoom={0.3} maxZoom={1.5} defaultEdgeOptions={{ style: { stroke: 'var(--soft)', strokeWidth: 2 } }} style={{ background: 'var(--ground)' }}><Background color="var(--line-strong)" gap={22} /><Controls showInteractive={false} /></ReactFlow></Flow.Provider>
          {!nodes.length && <div className="pointer-events-none absolute inset-0 grid place-items-center"><Empty icon={WorkflowIcon} title="Add a trigger to start">Then drag from the dot on its right side to the next block.</Empty></div>}</div>
        <aside className="min-h-0 overflow-y-auto border-l bg-paper p-4 max-md:border-l-0 max-md:border-t">
          {issues.length > 0 && nodes.length > 0 && <div className="mb-4 grid gap-1.5 rounded-xl bg-warn-wash p-3 text-sm"><strong className="flex items-center gap-2 font-semibold text-warn"><TriangleAlert size={15} />Fix before you switch it on</strong><ul className="grid gap-1">{issues.map((i, n) => <li key={n}>{i.nodeId ? <button type="button" className="text-left underline-offset-2 hover:underline" onClick={() => setNodes((ns) => ns.map((x) => ({ ...x, selected: x.id === i.nodeId })))}>{i.message}</button> : i.message}</li>)}</ul></div>}
          {one ? <div className="grid gap-4"><div className="flex items-center justify-between"><h2 className="text-lg">{NODE_TYPES[one.data.type].label}</h2>{ok && <IconButton icon={Trash2} label="Delete this block" onClick={drop} />}</div><fieldset disabled={!ok} className="grid gap-4"><Fields key={one.id} type={one.data.type} v={one.data.values} set={change} team={team.data?.members ?? []} ok={ok} /></fieldset><Button size="sm" variant="ghost" onClick={() => setNodes((n) => n.map((x) => ({ ...x, selected: false })))}>Back to all blocks</Button></div> : (
            <div className="grid gap-4"><div className="flex gap-1"><Button size="sm" variant={panel === 'add' ? 'dark' : 'ghost'} onClick={() => setPanel('add')}>Blocks</Button><Button size="sm" variant={panel === 'runs' ? 'dark' : 'ghost'} onClick={() => setPanel('runs')}>Last runs</Button></div>
              {panel === 'add' ? (['trigger', 'condition', 'action'] as const).map((g) => <div key={g} className="grid gap-1.5"><h3 className="font-sans text-[13px] font-medium text-soft">{GROUP[g]}</h3>{(Object.keys(NODE_TYPES) as NodeType[]).filter((t) => NODE_TYPES[t].group === g).map((t) => { const I = ICON[t]; return <button key={t} type="button" disabled={!ok || nodes.length >= 60 || (g === 'trigger' && nodes.some((n) => NODE_TYPES[n.data.type].group === 'trigger'))} onClick={() => add(t)} className="flex h-10 items-center gap-2.5 rounded-lg border px-3 text-sm enabled:hover:border-ink disabled:opacity-45"><I size={16} />{NODE_TYPES[t].label}<Plus size={14} className="ml-auto text-soft" /></button> })}</div>)
                : runs.length ? <ul className="grid gap-2 text-sm">{runs.map((r) => <li key={r.id} className="grid gap-1 rounded-lg border p-3"><span className="flex justify-between gap-2"><span>{dateTime(r.createdAt)}</span><Badge tone={r.error ? 'bad' : r.handled ? 'good' : 'neutral'}>{r.error ? 'Error' : r.handled ? 'Answered' : 'Passed on'}</Badge></span>{r.error ? <span className="text-bad">{r.error}</span> : <span className="text-soft">{r.path.length} {r.path.length === 1 ? 'block' : 'blocks'}</span>}</li>)}</ul> : <p className="text-sm text-soft">This rule has not run yet.</p>}</div>)}
        </aside>
      </div>
    </div>
  )
}
function Fields({ type, v, set, team, ok }: { type: NodeType; v: Record<string, unknown>; set: (v: Record<string, unknown>) => void; team: Team['members']; ok: boolean }) {
  switch (type) {
    case 'trigger.keyword': return <><TagInput label="Keywords" disabled={!ok} value={(v.keywords as string[]) ?? []} onChange={(keywords) => set({ ...v, keywords })} placeholder="order, অর্ডার" hint="Press Enter after each one" /><Select label="Match" value={String(v.match)} onChange={(e) => set({ ...v, match: e.target.value })} options={{ contains: 'The message contains one of them', exact: 'The message is exactly one of them' }} /></>
    case 'condition.contains': return <TagInput label="Words" disabled={!ok} value={(v.keywords as string[]) ?? []} onChange={(keywords) => set({ ...v, keywords })} hint="Yes when one of them is in the message" />
    case 'condition.language': return <Select label="Language" value={String(v.language)} onChange={(e) => set({ ...v, language: e.target.value })} options={{ bn: 'Bengali', banglish: 'Banglish', en: 'English' }} />
    case 'condition.has_tag': case 'action.add_tag': return <Input label="Tag" maxLength={40} value={String(v.tag ?? '')} onChange={(e) => set({ ...v, tag: e.target.value })} />
    case 'action.send_message': return <Textarea label="Message" rows={6} maxLength={2000} value={String(v.text ?? '')} onChange={(e) => set({ ...v, text: e.target.value })} />
    case 'action.handover': return <Textarea label="Message to the customer (optional)" rows={4} maxLength={2000} hint="Leave it empty for the handover message of your assistant" value={String(v.message ?? '')} onChange={(e) => set({ ...v, message: e.target.value || undefined })} />
    case 'action.assign': return <Select label="Team member" value={String(v.userId ?? '')} onChange={(e) => set({ ...v, userId: e.target.value })} options={[{ value: '', label: 'Choose a person' }, ...team.map((m) => ({ value: m.userId, label: m.name }))]} />
    case 'action.faq_reply': return <Notice>If no FAQ matches, the rule goes on with the next block.</Notice>
    case 'action.ai_reply': return <Notice>Counts as one AI request. If the answer is not in the knowledge base, a person takes over.</Notice>
    default: return <p className="text-sm text-soft">This block has no settings.{type.includes('hours') && ' It uses the working hours of your assistant.'}</p>
  }
}
