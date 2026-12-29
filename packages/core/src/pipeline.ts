import { db, isUniqueViolation, type AiSettings, type Contact, type Conversation, type Message } from '@fwai/database'
import {
  asksForHuman, DEFAULT_HOURS, detectLanguage, isGreeting, isOpen, matchFaq, NODE_TYPES, normalizeText, renderTemplate,
  type Lang, type Workflow, type WorkingHours,
} from '@fwai/shared'
import { answerWithAi } from './ai/engine.ts'
import { publish } from './bus.ts'
import { handOver, preview, queueReply } from './conversations.ts'
import { recordError } from './log.ts'
import { getSystemSettings } from './settings.ts'
import { consume, getEntitlements, type Entitlements } from './usage.ts'
import { emitWebhook } from './webhooks.ts'

export type Inbound = { externalId: string; waId: string; replyTo: string; phone?: string | null; pushName?: string | null; text: string; type: string; at: Date; fromMe?: boolean }

const DEFAULT_TEXT: Record<'greeting' | 'fallback' | 'handover' | 'away', Record<Lang, string>> = {
  greeting: { bn: 'আসসালামু আলাইকুম! আপনাকে কীভাবে সাহায্য করতে পারি?', banglish: 'Assalamu alaikum! Apnake kivabe help korte pari?', en: 'Hello! How can we help you?' },
  fallback: { bn: 'এই মুহূর্তে উত্তর দিতে পারছি না। আমাদের টিমের একজন শিগগিরই আপনাকে জানাবেন।', banglish: 'Ei muhurte uttor dite parchi na. Amader team er ekjon shiggiri apnake janaben.', en: 'We cannot answer right now. Someone from our team will reply soon.' },
  handover: { bn: 'বিষয়টি নিশ্চিত হয়ে জানানোর জন্য আমাদের টিমের একজন আপনার সাথে কথা বলবেন।', banglish: 'Bishoyti nishchit hoye jananor jonno amader team er ekjon apnar sathe kotha bolben.', en: 'Let me get someone from our team to help you with this.' },
  away: { bn: 'আমরা এখন অফিসে নেই। অফিস খুললেই আপনার মেসেজের উত্তর দেব।', banglish: 'Amra ekhon office e nei. Office khullei apnar message er reply debo.', en: 'We are away right now. We will reply when we are open again.' },
}

/** Stores one message from WhatsApp. Returns null for a duplicate. */
export async function storeInbound(accountId: string, m: Inbound): Promise<{ message: Message; conversation: Conversation; isNew: boolean } | null> {
  const account = await db.whatsappAccount.findUniqueOrThrow({ where: { id: accountId }, select: { organizationId: true } })
  const { organizationId } = account
  if (await db.message.findUnique({ where: { accountId_externalId: { accountId, externalId: m.externalId } }, select: { id: true } })) return null
  // Written from the phone itself to someone who never wrote to us: not a support conversation.
  if (m.fromMe && !(await db.conversation.findFirst({ where: { accountId, contact: { waId: m.waId } }, select: { id: true } }))) return null

  const contact = await db.contact.upsert({
    where: { organizationId_waId: { organizationId, waId: m.waId } },
    create: { organizationId, waId: m.waId, phone: m.phone, pushName: m.fromMe ? null : m.pushName, language: m.text ? detectLanguage(m.text) : null },
    update: m.fromMe ? {} : { ...(m.pushName && { pushName: m.pushName }), ...(m.phone && { phone: m.phone }), ...(m.text && !isGreeting(m.text) && { language: detectLanguage(m.text) }) },
  })
  const before = await db.conversation.findUnique({ where: { accountId_contactId: { accountId, contactId: contact.id } } })
  const conversation = before ?? (await db.conversation.upsert({
    where: { accountId_contactId: { accountId, contactId: contact.id } }, create: { organizationId, accountId, contactId: contact.id, replyTo: m.replyTo }, update: {},
  }))
  let message: Message
  try {
    message = await db.message.create({
      data: {
        organizationId, accountId, conversationId: conversation.id, externalId: m.externalId, type: m.type, body: m.text, createdAt: m.at,
        ...(m.fromMe ? { direction: 'OUT', source: 'HUMAN', status: 'SENT' } : { direction: 'IN', source: 'CUSTOMER', status: 'RECEIVED' }),
      },
    })
  } catch (e) { if (isUniqueViolation(e)) return null; throw e }

  const settings = m.fromMe ? await db.aiSettings.findUnique({ where: { organizationId }, select: { pauseOnHumanReply: true } }) : null
  const updated = await db.conversation.update({
    where: { id: conversation.id },
    data: {
      lastMessageAt: m.at, lastMessagePreview: preview(m.text || `[${m.type}]`),
      ...(m.fromMe
        ? { unreadCount: 0, ...(settings?.pauseOnHumanReply && { aiPaused: true }) }
        : { replyTo: m.replyTo, lastIncomingAt: m.at, unreadCount: { increment: 1 }, ...(conversation.status === 'RESOLVED' && { status: 'OPEN', aiPaused: false, resolvedAt: null, handoverAt: null, handoverReason: null }) }),
    },
  })
  await publish('fwai_events', { org: organizationId, type: 'message', id: conversation.id })
  if (!m.fromMe) {
    await consume(organizationId, 'INCOMING_MESSAGES', 1, { force: true })
    if (!before) await emitWebhook(organizationId, 'conversation.created', { conversationId: conversation.id, contactId: contact.id })
    await emitWebhook(organizationId, 'message.received', { messageId: message.id, conversationId: conversation.id, contactId: contact.id, type: m.type, text: m.text })
  }
  return { message, conversation: updated, isNew: !before }
}

type Ctx = {
  message: Message; conv: Conversation; contact: Contact; settings: AiSettings; plan: Entitlements
  lang: Lang; open: boolean; first: boolean; replied: boolean; handedOver: boolean
}

/** Decides on the answer to one stored message. Claims it first, so a message is never answered twice. */
export async function processMessage(messageId: string): Promise<string> {
  const claimed = await db.message.updateMany({ where: { id: messageId, status: 'RECEIVED' }, data: { status: 'PROCESSING', claimedAt: new Date() } })
  if (!claimed.count) return 'skipped'
  const message = await db.message.findUniqueOrThrow({ where: { id: messageId }, include: { conversation: { include: { contact: true } } } })
  let outcome = 'error'
  try {
    outcome = await decide(message, message.conversation, message.conversation.contact)
  } catch (e) {
    await recordError('pipeline', e, message.organizationId)
    await handOver(message.conversation, 'Something went wrong while answering').catch(() => {})
  }
  await db.message.update({ where: { id: messageId }, data: { status: 'PROCESSED' } })
  await emitWebhook(message.organizationId, 'message.processed', { messageId, conversationId: message.conversationId, outcome })
  await publish('fwai_events', { org: message.organizationId, type: 'message', id: message.conversationId })
  return outcome
}

async function decide(message: Message, conv: Conversation, contact: Contact): Promise<string> {
  const { organizationId } = message
  const [platform, plan, settings] = await Promise.all([getSystemSettings(), getEntitlements(organizationId), db.aiSettings.findUnique({ where: { organizationId } })])
  if (!platform.autoReplyEnabled || platform.maintenanceMode) return 'platform_paused'
  if (plan.status === 'SUSPENDED') return 'workspace_suspended'
  if (!settings || conv.aiPaused) return 'paused'
  if (!(await consume(organizationId, 'PROCESSED_MESSAGES', 1, { limit: plan.limits.PROCESSED_MESSAGES }))) return 'limit'

  const [incoming, burst] = await Promise.all([
    db.message.count({ where: { conversationId: conv.id, direction: 'IN' } }),
    db.message.count({ where: { conversationId: conv.id, direction: 'OUT', source: { not: 'HUMAN' }, createdAt: { gt: new Date(Date.now() - 5 * 60_000) } } }),
  ])
  if (burst >= 15) { await handOver(conv, 'Too many automatic replies in a short time. The other side may be a bot.'); return 'loop_guard' }

  const hours = (settings.workingHours as WorkingHours | null) ?? DEFAULT_HOURS
  const lang = settings.language === 'auto' ? (message.body && !isGreeting(message.body) ? detectLanguage(message.body) : ((contact.language as Lang | null) ?? detectLanguage(message.body))) : (settings.language as Lang)
  const ctx: Ctx = { message, conv, contact, settings, plan, lang, open: isOpen(hours, settings.timeZone), first: incoming === 1, replied: false, handedOver: false }

  if (!message.body.trim()) { await escalate(ctx, `The customer sent a ${message.type} message`); return 'handover' }
  if (plan.features.automation) {
    const handled = await runAutomations(ctx)
    if (handled) return ctx.handedOver ? 'handover' : 'automation'
  }
  if (!settings.enabled) return 'ai_off'
  if (!ctx.open && settings.outsideHours !== 'CONTINUE') {
    if (settings.outsideHours === 'SILENT') return 'closed'
    if (!conv.awaySentAt || Date.now() - conv.awaySentAt.getTime() > 4 * 3600_000) {
      await db.conversation.update({ where: { id: conv.id }, data: { awaySentAt: new Date() } })
      await reply(ctx, settings.awayMessage || DEFAULT_TEXT.away[lang], 'SYSTEM')
    }
    return 'closed'
  }
  if (asksForHuman(message.body)) { await escalate(ctx, 'The customer asked for a person'); return 'handover' }
  if (ctx.first || isGreeting(message.body)) {
    await reply(ctx, settings.greetingMessage || DEFAULT_TEXT.greeting[lang], 'SYSTEM')
    if (isGreeting(message.body)) return 'greeting'
  }
  if (await faqReply(ctx)) return 'faq'
  return aiReply(ctx)
}

async function reply(ctx: Ctx, text: string, source: 'AI' | 'FAQ' | 'AUTOMATION' | 'SYSTEM') {
  const body = renderTemplate(text, { 'contact.name': ctx.contact.name ?? ctx.contact.pushName ?? '', 'business.name': ctx.settings.businessName, 'assistant.name': ctx.settings.assistantName }).trim()
  if (!body) return
  await queueReply(ctx.conv, { text: body, source, inReplyTo: ctx.message.createdAt })
  ctx.replied = true
}

async function escalate(ctx: Ctx, reason: string, text?: string) {
  await reply(ctx, text || ctx.settings.handoverMessage || DEFAULT_TEXT.handover[ctx.lang], 'SYSTEM')
  await handOver(ctx.conv, reason)
  ctx.handedOver = true
}

async function faqReply(ctx: Ctx): Promise<boolean> {
  if (!ctx.plan.features.faq) return false
  const faqs = await db.faqEntry.findMany({ where: { organizationId: ctx.conv.organizationId, enabled: true } })
  const hit = matchFaq(ctx.message.body, faqs)
  if (!hit) return false
  await reply(ctx, hit.faq.answer, 'FAQ')
  await db.faqEntry.update({ where: { id: hit.faq.id }, data: { hitCount: { increment: 1 } } })
  return true
}

async function aiReply(ctx: Ctx): Promise<string> {
  const past = await db.message.findMany({ where: { conversationId: ctx.conv.id, id: { not: ctx.message.id }, body: { not: '' }, status: { not: 'FAILED' }, createdAt: { lt: ctx.message.createdAt, gt: new Date(Date.now() - 24 * 3600_000) } }, orderBy: { createdAt: 'desc' }, take: 10 })
  const out = await answerWithAi({
    organizationId: ctx.conv.organizationId, conversationId: ctx.conv.id, settings: ctx.settings, question: ctx.message.body, lang: ctx.lang,
    history: past.reverse().map((m) => ({ role: m.direction === 'IN' ? 'user' : 'model', text: m.body })),
  })
  if (out.kind === 'answer') { await reply(ctx, out.text, 'AI'); return 'ai' }
  if (out.kind === 'handover') { await escalate(ctx, out.reason); return 'handover' }
  const why = { quota: 'The AI is busy right now', limit: 'The AI limit of the plan is used up', timeout: 'The AI took too long', config: 'The AI is not set up correctly', blocked: 'The AI refused the message', error: 'The AI did not answer' }[out.reason]
  await escalate(ctx, why, ctx.settings.fallbackMessage || DEFAULT_TEXT.fallback[ctx.lang])
  return 'fallback'
}

/** Runs the active rules in priority order until one of them has answered or handed over. */
async function runAutomations(ctx: Ctx): Promise<boolean> {
  const rules = await db.automationRule.findMany({ where: { organizationId: ctx.conv.organizationId, enabled: true }, orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }] })
  for (const rule of rules) {
    const graph = rule.graph as unknown as Workflow
    const trigger = graph.nodes.find((n) => NODE_TYPES[n.type]?.group === 'trigger')
    if (!trigger || !triggers(trigger, ctx)) continue
    const path: string[] = []
    let error: string | null = null
    ctx.replied = false
    try { await walk(graph, trigger.id, ctx, path) } catch (e) { error = (e as Error).message.slice(0, 300); await recordError('automation', e, ctx.conv.organizationId) }
    const handled = ctx.replied || ctx.handedOver
    await db.automationExecution.create({ data: { organizationId: ctx.conv.organizationId, ruleId: rule.id, conversationId: ctx.conv.id, messageId: ctx.message.id, path, handled, error } })
    if (handled) return true
  }
  return false
}

type Node = Workflow['nodes'][number]
const contains = (text: string, words: string[]) => { const t = normalizeText(text); return words.map(normalizeText).some((w) => w && (/[\u0980-\u09FF]/.test(w) ? t.includes(w) : ` ${t} `.includes(` ${w} `))) }

function triggers(node: Node, ctx: Ctx): boolean {
  const d = node.data as { keywords?: string[]; match?: string }
  switch (node.type) {
    case 'trigger.keyword': return d.match === 'exact' ? d.keywords!.some((k) => normalizeText(k) === normalizeText(ctx.message.body)) : contains(ctx.message.body, d.keywords!)
    case 'trigger.first_message': return ctx.first
    case 'trigger.any_message': return true
    case 'trigger.outside_hours': return !ctx.open
    default: return false
  }
}

async function walk(graph: Workflow, startId: string, ctx: Ctx, path: string[]) {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]))
  let node = nodes.get(startId)
  while (node && path.length < 60) {
    path.push(node.id)
    let side = 'out'
    const d = node.data as { keywords: string[]; language: string; tag: string; text: string; message?: string; userId: string }
    switch (node.type) {
      case 'condition.contains': side = String(contains(ctx.message.body, d.keywords)); break
      case 'condition.business_hours': side = String(ctx.open); break
      case 'condition.language': side = String(ctx.lang === d.language); break
      case 'condition.has_tag': side = String(ctx.conv.tags.includes(d.tag) || ctx.contact.tags.includes(d.tag)); break
      case 'action.send_message': await reply(ctx, d.text, 'AUTOMATION'); break
      case 'action.faq_reply': if (!(await faqReply(ctx))) return; break
      case 'action.ai_reply': await aiReply(ctx); break
      case 'action.handover': await escalate(ctx, 'An automation rule handed this chat over', d.message); break
      case 'action.add_tag':
        if (!ctx.conv.tags.includes(d.tag)) ctx.conv = { ...ctx.conv, ...(await db.conversation.update({ where: { id: ctx.conv.id }, data: { tags: { push: d.tag } } })) }
        break
      case 'action.assign': {
        const member = await db.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: ctx.conv.organizationId, userId: d.userId } } })
        if (member) ctx.conv = { ...ctx.conv, ...(await db.conversation.update({ where: { id: ctx.conv.id }, data: { assignedToId: member.userId } })) }
        break
      }
    }
    const edge = graph.edges.find((e) => e.source === node!.id && e.sourceHandle === side)
    node = edge && nodes.get(edge.target)
  }
}
