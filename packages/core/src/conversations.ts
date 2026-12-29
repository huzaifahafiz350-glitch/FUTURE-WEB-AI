import { randomBytes } from 'node:crypto'
import { db, type Conversation, type MessageSource } from '@fwai/database'
import { publish } from './bus.ts'
import { notifyOrg } from './notify.ts'
import { emitWebhook } from './webhooks.ts'

/** The id is chosen before sending, so the echo that WhatsApp returns is recognised as our own message. */
export const newExternalId = () => `3EB0${randomBytes(9).toString('hex').toUpperCase()}`
export const preview = (s: string) => s.replace(/\s+/g, ' ').slice(0, 140)

type Reply = { text: string; source: MessageSource; sentById?: string; inReplyTo?: Date }

/**
 * Puts a reply in the outbox. The worker that holds the number sends it. There is no way to start a new
 * chat: a conversation only exists after the customer has written, so cold messaging is not possible.
 */
export async function queueReply(conv: Pick<Conversation, 'id' | 'organizationId' | 'accountId' | 'lastIncomingAt'>, { text, source, sentById, inReplyTo }: Reply) {
  if (!conv.lastIncomingAt) throw new Error('A reply needs an incoming message first')
  const message = await db.message.create({
    data: {
      organizationId: conv.organizationId, accountId: conv.accountId, conversationId: conv.id, externalId: newExternalId(),
      direction: 'OUT', source, body: text, status: 'QUEUED', sentById, responseMs: inReplyTo ? Math.max(0, Date.now() - inReplyTo.getTime()) : null,
    },
  })
  await db.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: message.createdAt, lastMessagePreview: preview(text) } })
  await Promise.all([
    publish('fwai_worker', { accountId: conv.accountId }),
    publish('fwai_events', { org: conv.organizationId, type: 'message', id: conv.id }),
  ])
  return message
}

export async function handOver(conv: Pick<Conversation, 'id' | 'organizationId' | 'assignedToId'>, reason: string) {
  await db.conversation.update({ where: { id: conv.id }, data: { status: 'PENDING', aiPaused: true, handoverAt: new Date(), handoverReason: reason } })
  await Promise.all([
    notifyOrg(conv.organizationId, { type: 'human.handover', title: 'A customer needs a person', body: reason, link: `/app/inbox/${conv.id}`, permission: 'inbox.reply', userId: conv.assignedToId ?? undefined }),
    emitWebhook(conv.organizationId, 'human.handover', { conversationId: conv.id, reason }),
    publish('fwai_events', { org: conv.organizationId, type: 'conversation', id: conv.id }),
  ])
}
