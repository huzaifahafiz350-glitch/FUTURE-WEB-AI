import { env } from '@fwai/config'
import { answerWithAi, audit, badRequest, notFound, getEntitlements } from '@fwai/core'
import { withTenant, type TenantDb } from '@fwai/database'
import { aiSettingsSchema, detectLanguage, faqSchema, knowledgeSchema, matchFaq, parseCsv, ruleSchema, toCsv, validateWorkflow, type Lang } from '@fwai/shared'
import { Router, type Request } from 'express'
import { z } from 'zod'
import { body, can, feature, page, sendCsv, str, uuid } from '../http.ts'

export const assistant = Router()
/** Every change to what the assistant knows makes older cached answers unusable. */
const bump = (t: TenantDb, id: string) => t.organization.update({ where: { id }, data: { knowledgeVersion: { increment: 1 } }, select: { id: true } })
const log = (req: Request, action: string, targetId?: string, metadata?: Record<string, unknown>) => audit({ organizationId: req.org.id, actorId: req.auth.userId, actorName: req.auth.name, action, targetId, metadata })

// ---- Assistant ----
assistant.get('/ai', can('ai.view'), async (req, res) => {
  const [settings, e] = await Promise.all([req.org.db.aiSettings.findUnique({ where: { organizationId: req.org.id } }), getEntitlements(req.org.id)])
  res.json({ settings, features: e.features, mock: env.AI_PROVIDER === 'mock' })
})
assistant.put('/ai', can('ai.manage'), async (req, res) => {
  const data = body(req, aiSettingsSchema.partial())
  if (data.systemInstructions && !(await getEntitlements(req.org.id)).features.advancedAi) delete data.systemInstructions
  await req.org.db.aiSettings.update({ where: { organizationId: req.org.id }, data })
  await bump(req.org.db, req.org.id)
  await log(req, 'ai.updated', undefined, { fields: Object.keys(data) })
  res.json({ ok: true })
})
/** Try the assistant without WhatsApp. Uses the same checks and counts towards the same limits. */
assistant.post('/ai/test', can('ai.manage'), async (req, res) => {
  const { question } = body(req, z.object({ question: z.string().trim().min(1, 'Write a question').max(1000) }))
  const settings = await req.org.db.aiSettings.findUniqueOrThrow({ where: { organizationId: req.org.id } })
  const lang = settings.language === 'auto' ? detectLanguage(question) : (settings.language as Lang)
  if ((await getEntitlements(req.org.id)).features.faq) {
    const hit = matchFaq(question, await req.org.db.faqEntry.findMany({ where: { enabled: true } }))
    if (hit) return void res.json({ kind: 'faq', text: hit.faq.answer, lang })
  }
  res.json({ ...(await answerWithAi({ organizationId: req.org.id, settings, question, lang, history: [] })), lang })
})

// ---- Knowledge base ----
assistant.get('/knowledge', can('knowledge.view'), async (req, res) => {
  const q = str(req.query.q), category = str(req.query.category)
  const where = { ...(category && { category }), ...(q && { OR: [{ title: { contains: q, mode: 'insensitive' as const } }, { content: { contains: q, mode: 'insensitive' as const } }] }) }
  const [items, total] = await Promise.all([req.org.db.knowledgeEntry.findMany({ where, ...page(req), orderBy: { updatedAt: 'desc' } }), req.org.db.knowledgeEntry.count({ where })])
  res.json({ items, total })
})
assistant.post('/knowledge', can('knowledge.manage'), async (req, res) => {
  const data = body(req, knowledgeSchema)
  if ((await req.org.db.knowledgeEntry.count()) >= 2000) throw badRequest('The knowledge base is full (2,000 entries)')
  const entry = await req.org.db.knowledgeEntry.create({ data: { ...data, organizationId: req.org.id, updatedById: req.auth.userId } })
  await bump(req.org.db, req.org.id)
  res.status(201).json(entry)
})
assistant.get('/knowledge/export', can('knowledge.view'), async (req, res) => {
  const rows = await req.org.db.knowledgeEntry.findMany({ orderBy: [{ category: 'asc' }, { title: 'asc' }] })
  sendCsv(res, 'knowledge', toCsv(rows as never, ['category', 'title', 'content', 'enabled']))
})
const csvInput = z.object({ csv: z.string().max(900_000, 'The file is too large') })
/** Reads every row first. One bad row stops the import and nothing is saved. */
function readRows<S extends z.ZodType>(csv: string, schema: S, map: (r: Record<string, string>) => unknown): z.output<S>[] {
  const rows = parseCsv(csv)
  if (!rows.length) throw badRequest('The file has no rows')
  if (rows.length > 1000) throw badRequest('Import up to 1,000 rows at a time')
  return rows.map((r, i) => {
    const p = schema.safeParse(map(r))
    if (!p.success) throw badRequest(`Row ${i + 2}: ${p.error.issues[0]!.message}`)
    return p.data
  })
}
const flag = (v?: string) => !/^(false|0|no)$/i.test(v?.trim() ?? '')
assistant.post('/knowledge/import', can('knowledge.manage'), async (req, res) => {
  const rows = readRows(body(req, csvInput).csv, knowledgeSchema, (r) => ({ category: r.category?.trim().toLowerCase(), title: r.title, content: r.content, enabled: flag(r.enabled) }))
  if ((await req.org.db.knowledgeEntry.count()) + rows.length > 2000) throw badRequest('The knowledge base holds up to 2,000 entries')
  await req.org.db.knowledgeEntry.createMany({ data: rows.map((r) => ({ ...r, organizationId: req.org.id, updatedById: req.auth.userId })) })
  await bump(req.org.db, req.org.id)
  await log(req, 'knowledge.imported', undefined, { rows: rows.length })
  res.json({ imported: rows.length })
})
async function saveKnowledge(req: Request, id: string, data: Partial<z.output<typeof knowledgeSchema>>) {
  await withTenant(req.org.id, async (tx) => {
    await tx.$queryRaw`SELECT id FROM knowledge_entries WHERE id = ${id}::uuid FOR UPDATE`
    const old = await tx.knowledgeEntry.findUnique({ where: { id } })
    if (!old) throw notFound('The entry')
    const changed = (['title', 'content', 'category'] as const).some((k) => data[k] !== undefined && data[k] !== old[k])
    if (changed) await tx.knowledgeVersion.create({ data: { organizationId: req.org.id, entryId: id, version: old.version, category: old.category, title: old.title, content: old.content, editedById: old.updatedById } })
    await tx.knowledgeEntry.update({ where: { id }, data: { ...data, updatedById: req.auth.userId, ...(changed && { version: old.version + 1 }) } })
  })
  await bump(req.org.db, req.org.id)
}
assistant.put('/knowledge/:id', can('knowledge.manage'), async (req, res) => {
  // No defaults here: a missing field must stay as it is.
  await saveKnowledge(req, uuid(req.params.id), body(req, knowledgeSchema.extend({ enabled: z.boolean() }).partial()))
  res.json({ ok: true })
})
assistant.delete('/knowledge/:id', can('knowledge.manage'), async (req, res) => {
  const gone = await req.org.db.knowledgeEntry.delete({ where: { id: uuid(req.params.id) } })
  await bump(req.org.db, req.org.id)
  await log(req, 'knowledge.deleted', gone.id, { title: gone.title })
  res.json({ ok: true })
})
assistant.get('/knowledge/:id/versions', can('knowledge.view'), async (req, res) => {
  res.json({ items: await req.org.db.knowledgeVersion.findMany({ where: { entryId: uuid(req.params.id) }, orderBy: { version: 'desc' }, take: 50 }) })
})
assistant.post('/knowledge/:id/restore', can('knowledge.manage'), async (req, res) => {
  const { version } = body(req, z.object({ version: z.number().int() }))
  const id = uuid(req.params.id)
  const v = await req.org.db.knowledgeVersion.findUnique({ where: { entryId_version: { entryId: id, version } } })
  if (!v) throw notFound('This version')
  await saveKnowledge(req, id, { title: v.title, content: v.content, category: v.category as never })
  res.json({ ok: true })
})

// ---- FAQs ----
assistant.use('/faqs', feature('faq'))
assistant.get('/faqs', can('knowledge.view'), async (req, res) => {
  const q = str(req.query.q), category = str(req.query.category)
  const where = { ...(category && { category }), ...(q && { OR: [{ question: { contains: q, mode: 'insensitive' as const } }, { answer: { contains: q, mode: 'insensitive' as const } }, { keywords: { has: q } }] }) }
  const [items, total, cats] = await Promise.all([req.org.db.faqEntry.findMany({ where, ...page(req), orderBy: { updatedAt: 'desc' } }), req.org.db.faqEntry.count({ where }), req.org.db.faqEntry.groupBy({ by: ['category'], orderBy: { category: 'asc' } })])
  res.json({ items, total, categories: cats.map((c) => c.category) })
})
assistant.post('/faqs', can('knowledge.manage'), async (req, res) => {
  const data = body(req, faqSchema)
  if ((await req.org.db.faqEntry.count()) >= 2000) throw badRequest('You can keep up to 2,000 FAQs')
  const f = await req.org.db.faqEntry.create({ data: { ...data, organizationId: req.org.id } })
  await bump(req.org.db, req.org.id)
  res.status(201).json(f)
})
assistant.get('/faqs/export', can('knowledge.view'), async (req, res) => {
  sendCsv(res, 'faqs', toCsv((await req.org.db.faqEntry.findMany({ orderBy: { question: 'asc' } })) as never, ['question', 'answer', 'keywords', 'category', 'enabled']))
})
assistant.post('/faqs/import', can('knowledge.manage'), async (req, res) => {
  const rows = readRows(body(req, csvInput).csv, faqSchema, (r) => ({ question: r.question, answer: r.answer, keywords: (r.keywords ?? '').split(';').map((k) => k.trim()).filter(Boolean), category: r.category || 'General', enabled: flag(r.enabled) }))
  if ((await req.org.db.faqEntry.count()) + rows.length > 2000) throw badRequest('You can keep up to 2,000 FAQs')
  await req.org.db.faqEntry.createMany({ data: rows.map((r) => ({ ...r, organizationId: req.org.id })) })
  await bump(req.org.db, req.org.id)
  res.json({ imported: rows.length })
})
assistant.put('/faqs/:id', can('knowledge.manage'), async (req, res) => {
  const data = body(req, faqSchema.extend({ keywords: z.array(z.string().trim().min(1).max(60)).max(30), category: z.string().trim().min(1).max(60), enabled: z.boolean() }).partial())
  await req.org.db.faqEntry.update({ where: { id: uuid(req.params.id) }, data })
  await bump(req.org.db, req.org.id)
  res.json({ ok: true })
})
assistant.delete('/faqs/:id', can('knowledge.manage'), async (req, res) => {
  await req.org.db.faqEntry.delete({ where: { id: uuid(req.params.id) } })
  await bump(req.org.db, req.org.id)
  res.json({ ok: true })
})

// ---- Automation ----
assistant.use('/rules', feature('automation'))
assistant.get('/rules', can('automation.view'), async (req, res) => {
  const rules = await req.org.db.automationRule.findMany({ orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }], include: { _count: { select: { executions: true } }, executions: { orderBy: { createdAt: 'desc' }, take: 1 } } })
  res.json({ items: rules.map(({ _count, executions, ...r }) => ({ ...r, runs: _count.executions, lastRunAt: executions[0]?.createdAt ?? null, issues: validateWorkflow(r.graph as never).length })) })
})
assistant.post('/rules', can('automation.manage'), async (req, res) => {
  const data = body(req, ruleSchema)
  if ((await req.org.db.automationRule.count()) >= 100) throw badRequest('You can keep up to 100 rules')
  const r = await req.org.db.automationRule.create({ data: { ...data, graph: data.graph as never, organizationId: req.org.id } })
  await log(req, 'automation.created', r.id, { name: r.name })
  res.status(201).json(r)
})
assistant.get('/rules/:id', can('automation.view'), async (req, res) => {
  const r = await req.org.db.automationRule.findUnique({ where: { id: uuid(req.params.id) }, include: { executions: { orderBy: { createdAt: 'desc' }, take: 20 } } })
  if (!r) throw notFound('The rule')
  res.json({ ...r, issues: validateWorkflow(r.graph as never) })
})
async function assertRunnable(req: Request, graph: z.output<typeof ruleSchema>['graph']) {
  const issues = validateWorkflow(graph)
  for (const n of graph.nodes) if (n.type === 'action.assign' && !issues.length && !(await req.org.db.organizationMember.findFirst({ where: { userId: String(n.data.userId) } }))) issues.push({ nodeId: n.id, message: 'Assign to: this person is no longer in the team' })
  if (issues.length) throw badRequest(issues[0]!.message, { issues })
}
assistant.put('/rules/:id', can('automation.manage'), async (req, res) => {
  const id = uuid(req.params.id), data = body(req, ruleSchema)
  const old = await req.org.db.automationRule.findUnique({ where: { id } })
  if (!old) throw notFound('The rule')
  // An active rule may only be replaced by one that can run.
  if (old.enabled) await assertRunnable(req, data.graph)
  await req.org.db.automationRule.update({ where: { id }, data: { ...data, graph: data.graph as never } })
  await log(req, 'automation.updated', id, { name: data.name })
  res.json({ ok: true, issues: validateWorkflow(data.graph) })
})
assistant.post('/rules/:id/toggle', can('automation.manage'), async (req, res) => {
  const id = uuid(req.params.id), { enabled } = body(req, z.object({ enabled: z.boolean() }))
  const r = await req.org.db.automationRule.findUnique({ where: { id } })
  if (!r) throw notFound('The rule')
  if (enabled) await assertRunnable(req, r.graph as never)
  await req.org.db.automationRule.update({ where: { id }, data: { enabled } })
  await log(req, enabled ? 'automation.enabled' : 'automation.disabled', id, { name: r.name })
  res.json({ ok: true })
})
assistant.delete('/rules/:id', can('automation.manage'), async (req, res) => {
  const r = await req.org.db.automationRule.delete({ where: { id: uuid(req.params.id) } })
  await log(req, 'automation.deleted', r.id, { name: r.name })
  res.json({ ok: true })
})
