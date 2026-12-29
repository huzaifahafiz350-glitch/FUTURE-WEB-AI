import { z } from 'zod'

const text = z.string().trim().min(1, 'Write a message').max(2000)
const words = z.array(z.string().trim().min(1)).min(1, 'Add at least one keyword').max(50)

/** The settings of each block. The builder, the API and the engine all read this one definition. */
export const NODE_TYPES = {
  'trigger.keyword': { group: 'trigger', label: 'Keyword', data: z.object({ keywords: words, match: z.enum(['contains', 'exact']).default('contains') }) },
  'trigger.first_message': { group: 'trigger', label: 'First message', data: z.object({}) },
  'trigger.any_message': { group: 'trigger', label: 'Any message', data: z.object({}) },
  'trigger.outside_hours': { group: 'trigger', label: 'Outside business hours', data: z.object({}) },
  'condition.contains': { group: 'condition', label: 'Message contains', data: z.object({ keywords: words }) },
  'condition.business_hours': { group: 'condition', label: 'Within business hours', data: z.object({}) },
  'condition.language': { group: 'condition', label: 'Customer language', data: z.object({ language: z.enum(['bn', 'banglish', 'en']) }) },
  'condition.has_tag': { group: 'condition', label: 'Has tag', data: z.object({ tag: z.string().trim().min(1, 'Choose a tag').max(40) }) },
  'action.send_message': { group: 'action', label: 'Send message', data: z.object({ text }) },
  'action.faq_reply': { group: 'action', label: 'Answer from FAQs', data: z.object({}) },
  'action.ai_reply': { group: 'action', label: 'AI reply', data: z.object({}) },
  'action.handover': { group: 'action', label: 'Hand over to a person', data: z.object({ message: z.string().trim().max(2000).optional() }) },
  'action.add_tag': { group: 'action', label: 'Add tag', data: z.object({ tag: z.string().trim().min(1, 'Write a tag').max(40) }) },
  'action.assign': { group: 'action', label: 'Assign to', data: z.object({ userId: z.uuid('Choose a team member') }) },
} as const
export type NodeType = keyof typeof NODE_TYPES

export const workflowSchema = z.object({
  nodes: z.array(z.object({
    id: z.string().min(1).max(64),
    type: z.enum(Object.keys(NODE_TYPES) as [NodeType, ...NodeType[]]),
    position: z.object({ x: z.number(), y: z.number() }),
    data: z.record(z.string(), z.unknown()).default({}),
  })).max(60),
  edges: z.array(z.object({
    id: z.string().min(1).max(200), source: z.string(), target: z.string(),
    sourceHandle: z.enum(['true', 'false', 'out']).default('out'),
  })).max(120),
})
export type Workflow = z.infer<typeof workflowSchema>
export type WorkflowIssue = { nodeId?: string; message: string }

/** Run before a rule may be switched on. An empty list means that it is safe to activate. */
export function validateWorkflow(wf: Workflow): WorkflowIssue[] {
  const issues: WorkflowIssue[] = []
  const byId = new Map(wf.nodes.map((n) => [n.id, n]))
  if (byId.size !== wf.nodes.length) issues.push({ message: 'Two blocks have the same id' })
  const triggers = wf.nodes.filter((n) => NODE_TYPES[n.type].group === 'trigger')
  if (triggers.length !== 1) issues.push({ message: triggers.length ? 'Use only one trigger in a rule' : 'Add a trigger to start the rule' })
  if (!wf.nodes.some((n) => NODE_TYPES[n.type].group === 'action')) issues.push({ message: 'Add at least one action' })
  for (const n of wf.nodes) {
    const parsed = NODE_TYPES[n.type].data.safeParse(n.data)
    if (!parsed.success) issues.push({ nodeId: n.id, message: `${NODE_TYPES[n.type].label}: ${parsed.error.issues[0]!.message}` })
  }
  const next = new Map<string, string[]>()
  const slots = new Set<string>()
  for (const e of wf.edges) {
    const s = byId.get(e.source), t = byId.get(e.target)
    if (!s || !t) { issues.push({ message: 'A connection points to a block that no longer exists' }); continue }
    if (NODE_TYPES[t.type].group === 'trigger') issues.push({ nodeId: t.id, message: 'Nothing can lead into a trigger' })
    const isCond = NODE_TYPES[s.type].group === 'condition'
    if (isCond === (e.sourceHandle === 'out')) issues.push({ nodeId: s.id, message: isCond ? 'Connect a condition from its Yes or No side' : 'Only conditions have Yes and No sides' })
    const slot = `${e.source}:${e.sourceHandle}`
    if (slots.has(slot)) issues.push({ nodeId: s.id, message: `${NODE_TYPES[s.type].label}: one side can lead to only one block` })
    slots.add(slot)
    next.set(e.source, [...(next.get(e.source) ?? []), e.target])
  }
  const state = new Map<string, 1 | 2>()
  let cycle = false
  const visit = (id: string) => {
    if (state.get(id) === 1) { cycle = true; return }
    if (state.get(id)) return
    state.set(id, 1)
    next.get(id)?.forEach(visit)
    state.set(id, 2)
  }
  triggers.forEach((t) => visit(t.id))
  for (const n of wf.nodes) if (triggers.length && !state.has(n.id)) issues.push({ nodeId: n.id, message: `${NODE_TYPES[n.type].label} is not connected to the trigger` })
  if (cycle) issues.push({ message: 'The rule loops back on itself' })
  return issues
}
