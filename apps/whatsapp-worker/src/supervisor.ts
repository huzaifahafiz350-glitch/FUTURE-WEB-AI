import { emitWebhook, log, notifyOrg, processMessage, publish, recordError, storeInbound, type Inbound } from '@fwai/core'
import { db, type WaProvider, type WhatsappAccount } from '@fwai/database'
import type { AdapterEvents, CloseReason, WhatsAppAdapter } from './adapter.ts'
import { BaileysAdapter } from './baileys.ts'
import { MockAdapter } from './mock.ts'
import { SessionStore } from './session-store.ts'

export type AdapterFactory = (provider: WaProvider, accountId: string, store: SessionStore, events: AdapterEvents) => WhatsAppAdapter
export const defaultFactory: AdapterFactory = (provider, id, store, events) => {
  if (provider === 'MOCK') return new MockAdapter(id, store, events)
  if (provider === 'BAILEYS') return new BaileysAdapter(id, store, events)
  throw new Error('The WhatsApp Business Cloud API adapter is not built yet')
}

const MAX_BACKOFF = 5 * 60_000
const STALE_MS = 30 * 60_000

/** Looks after one number: its connection, its outbox and its incoming messages. A fault here stays here. */
export class Supervisor {
  adapter?: WhatsAppAdapter
  private store: SessionStore
  private stopped = false
  private attempts = 0
  private timer?: NodeJS.Timeout
  private flushing = false
  private flushAgain = false
  private chats = new Map<string, Promise<void>>()
  open = false

  constructor(private account: Pick<WhatsappAccount, 'id' | 'organizationId' | 'provider' | 'label'>, private workerId: string, private factory: AdapterFactory = defaultFactory) {
    this.store = new SessionStore(account.organizationId, account.id)
  }

  /** Only writes while this worker still holds the lease. */
  private async update(data: Parameters<typeof db.whatsappAccount.updateMany>[0]['data']) {
    await db.whatsappAccount.updateMany({ where: { id: this.account.id, workerId: this.workerId }, data })
    await publish('fwai_events', { org: this.account.organizationId, type: 'connection', id: this.account.id })
  }
  private guard = (p: Promise<unknown>) => void p.catch((e) => recordError('whatsapp', e, this.account.organizationId))

  async start() {
    if (this.stopped) return
    await this.update({ status: this.attempts ? 'RECONNECTING' : 'CONNECTING', reconnectAttempts: this.attempts })
    const adapter = this.factory(this.account.provider, this.account.id, this.store, {
      onQr: (qr, ttl) => this.guard(this.update({ status: 'QR', qr, qrExpiresAt: new Date(Date.now() + ttl), lastError: null })),
      onOpen: (me) => this.guard(this.onOpen(me)),
      onClose: (reason, detail) => { if (this.adapter === adapter) this.guard(this.onClose(reason, detail)) },
      onMessage: (m) => this.enqueue(m),
    })
    this.adapter = adapter
    try { await adapter.start() } catch (e) { await recordError('whatsapp', e, this.account.organizationId); await this.onClose('retry', 'The connection could not be started') }
  }

  private async onOpen(me: { phone: string | null; name: string | null }) {
    this.open = true
    this.attempts = 0
    const now = new Date()
    await this.update({ status: 'CONNECTED', qr: null, qrExpiresAt: null, phoneNumber: me.phone, displayName: me.name, lastConnectedAt: now, lastHeartbeatAt: now, lastError: null, reconnectAttempts: 0 })
    await notifyOrg(this.account.organizationId, { type: 'whatsapp.connected', title: 'WhatsApp connected', body: `${this.account.label} is online.`, link: '/app/connections', permission: 'connections.view' })
    await emitWebhook(this.account.organizationId, 'whatsapp.connected', { accountId: this.account.id, phoneNumber: me.phone })
    await this.flush()
  }

  private async onClose(reason: CloseReason, detail: string) {
    const wasOpen = this.open
    this.open = false
    if (this.stopped) return
    const text: Record<CloseReason, string> = {
      retry: 'The connection dropped. Trying again.', restart: '', qr_timeout: 'The QR code was not scanned in time. Press Connect to get a new one.',
      logged_out: 'This device was unlinked from the phone. Connect again with a new QR code.', replaced: 'This login was opened somewhere else. Press Connect to use it here.',
      blocked: 'WhatsApp refused this number. Check the phone for a message from WhatsApp.',
    }
    const down = { qr: null, qrExpiresAt: null, lastDisconnectedAt: new Date() }
    if (reason === 'retry' || reason === 'restart') {
      if (reason === 'retry') this.attempts++
      await this.update({ status: 'RECONNECTING', reconnectAttempts: this.attempts, ...(reason === 'retry' && { lastError: text.retry, ...(wasOpen && down) }) })
      const wait = reason === 'restart' ? 0 : Math.min(MAX_BACKOFF, 2000 * 2 ** (this.attempts - 1)) * (0.75 + Math.random() / 2)
      // Short drops are normal. People hear about it when three attempts have failed.
      if (this.attempts === 3) await this.tellDown('Trying to reconnect. Check that the phone has internet.')
      log.info({ accountId: this.account.id, reason, detail, wait }, 'reconnecting')
      this.timer = setTimeout(() => this.guard(this.start()), wait)
      return
    }
    this.stopped = true
    if (reason === 'logged_out') await this.store.clear()
    await this.update({ ...down, desired: 'DISCONNECTED', status: reason === 'logged_out' ? 'LOGGED_OUT' : reason === 'qr_timeout' ? 'DISCONNECTED' : 'ERROR', lastError: text[reason] })
    if (reason !== 'qr_timeout') await this.tellDown(text[reason])
  }
  private async tellDown(body: string) {
    await notifyOrg(this.account.organizationId, { type: 'whatsapp.disconnected', title: `${this.account.label} is offline`, body, link: '/app/connections', permission: 'connections.view' })
    await emitWebhook(this.account.organizationId, 'whatsapp.disconnected', { accountId: this.account.id, reason: body })
  }

  /** Messages of one chat are handled in order, one at a time. Different chats run side by side. */
  private enqueue(m: Inbound) {
    const next = (this.chats.get(m.waId) ?? Promise.resolve()).then(async () => {
      try {
        const stored = await storeInbound(this.account.id, m)
        if (!stored || m.fromMe) return
        if (Date.now() - m.at.getTime() > STALE_MS) { await db.message.update({ where: { id: stored.message.id }, data: { status: 'PROCESSED' } }); return }
        await processMessage(stored.message.id)
        await this.flush()
      } catch (e) { await recordError('whatsapp:incoming', e, this.account.organizationId) }
    })
    this.chats.set(m.waId, next)
    void next.finally(() => { if (this.chats.get(m.waId) === next) this.chats.delete(m.waId) })
  }
  /** Resolves when everything received so far has been dealt with. */
  async idle() { while (this.chats.size) await Promise.all(this.chats.values()) }

  /** Sends the outbox in order. Each row is claimed first, so it is sent by one worker only. */
  async flush() {
    if (this.flushing) { this.flushAgain = true; return }
    this.flushing = true
    try {
      do {
        this.flushAgain = false
        while (this.open && !this.stopped) {
          const m = await db.message.findFirst({ where: { accountId: this.account.id, status: 'QUEUED' }, orderBy: { createdAt: 'asc' }, include: { conversation: { select: { replyTo: true } } } })
          if (!m) break
          if (!(await db.message.updateMany({ where: { id: m.id, status: 'QUEUED' }, data: { status: 'SENDING', claimedAt: new Date() } })).count) continue
          let error: string | null = null
          // An automatic answer that waited too long confuses more than it helps.
          if (m.source !== 'HUMAN' && Date.now() - m.createdAt.getTime() > STALE_MS) error = 'Not sent: the number was offline for too long'
          else try { await this.adapter!.sendText(m.conversation.replyTo, m.body, m.externalId) } catch (e) { error = (e as Error).message.slice(0, 300) }
          await db.message.update({ where: { id: m.id }, data: { status: error ? 'FAILED' : 'SENT', error } })
          await publish('fwai_events', { org: this.account.organizationId, type: 'message', id: m.conversationId })
        }
      } while (this.flushAgain)
    } finally { this.flushing = false }
  }

  async heartbeat() { if (this.open) await db.whatsappAccount.updateMany({ where: { id: this.account.id, workerId: this.workerId }, data: { lastHeartbeatAt: new Date() } }) }

  /** Used for shutdown and "Disconnect". The login stays saved, so no new QR code is needed. */
  async stop(status?: 'DISCONNECTED') {
    this.stopped = true
    clearTimeout(this.timer)
    await Promise.race([this.idle(), new Promise((r) => setTimeout(r, 8000))])
    this.open = false
    await this.adapter?.stop()
    if (status) await this.update({ status, qr: null, qrExpiresAt: null, lastDisconnectedAt: new Date() })
  }
  async logout() {
    this.stopped = true
    this.open = false
    clearTimeout(this.timer)
    await this.adapter?.logout()
    await this.store.clear()
    await this.update({ status: 'LOGGED_OUT', qr: null, qrExpiresAt: null, phoneNumber: null, displayName: null, lastDisconnectedAt: new Date() })
  }
  get ended() { return this.stopped }
}
