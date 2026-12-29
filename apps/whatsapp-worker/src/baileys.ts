import { log } from '@fwai/core'
import { db } from '@fwai/database'
import makeWASocket, {
  Browsers, BufferJSON, DisconnectReason, getContentType, initAuthCreds, isJidBroadcast, isJidGroup, isJidNewsletter, isLidUser, isPnUser, jidDecode, jidNormalizedUser, makeCacheableSignalKeyStore, normalizeMessageContent, proto,
  type AuthenticationCreds, type SignalDataSet, type SignalKeyStore, type WAMessage, type WASocket,
} from 'baileys'
import type { AdapterEvents, CloseReason, WhatsAppAdapter } from './adapter.ts'
import type { SessionStore } from './session-store.ts'

const pack = (v: unknown) => JSON.stringify(v, BufferJSON.replacer)
const unpack = (s: string) => JSON.parse(s, BufferJSON.reviver)

/** Baileys' key store on top of our encrypted table. */
function keyStore(store: SessionStore): SignalKeyStore {
  const revive = (type: string, s: string) => (type === 'app-state-sync-key' ? proto.Message.AppStateSyncKeyData.fromObject(unpack(s)) : unpack(s))
  return {
    async get(type, ids) {
      const rows = await store.read(ids.map((id) => `${type}:${id}`))
      const out: Record<string, never> = {}
      for (const id of ids) { const v = rows.get(`${type}:${id}`); if (v !== undefined) out[id] = revive(type, v) as never }
      return out
    },
    async set(data: SignalDataSet) {
      await store.write(Object.entries(data).flatMap(([type, items]) => Object.entries(items ?? {}).map(([id, v]) => [`${type}:${id}`, v == null ? null : pack(v)] as [string, string | null])))
    },
    async *listIds(type) { for (const k of await store.keys(`${type}:`)) yield k.slice(type.length + 1) },
  }
}

/** The text of a message and its kind. Null for things that are not customer messages, such as reactions and edits. */
export function readContent(m: WAMessage): { text: string; type: string } | null {
  const content = normalizeMessageContent(m.message)
  const kind = getContentType(content)
  if (!content || !kind) return null
  switch (kind) {
    case 'conversation': return { text: content.conversation ?? '', type: 'text' }
    case 'extendedTextMessage': return { text: content.extendedTextMessage?.text ?? '', type: 'text' }
    case 'imageMessage': return { text: content.imageMessage?.caption ?? '', type: 'image' }
    case 'videoMessage': return { text: content.videoMessage?.caption ?? '', type: 'video' }
    case 'documentMessage': return { text: content.documentMessage?.caption ?? '', type: 'document' }
    case 'audioMessage': return { text: '', type: 'audio' }
    case 'stickerMessage': return { text: '', type: 'sticker' }
    case 'locationMessage': case 'liveLocationMessage': return { text: '', type: 'location' }
    case 'contactMessage': case 'contactsArrayMessage': return { text: '', type: 'contact' }
    case 'buttonsResponseMessage': return { text: content.buttonsResponseMessage?.selectedDisplayText ?? '', type: 'text' }
    case 'listResponseMessage': return { text: content.listResponseMessage?.title ?? '', type: 'text' }
    default: return null
  }
}

export function closeReason(code: number | undefined, paired: boolean): CloseReason {
  if (code === DisconnectReason.loggedOut) return 'logged_out'
  if (code === DisconnectReason.connectionReplaced) return 'replaced'
  if (code === DisconnectReason.forbidden) return 'blocked'
  if (code === DisconnectReason.restartRequired) return 'restart'
  if (code === DisconnectReason.multideviceMismatch) return 'logged_out'
  return !paired && code === DisconnectReason.timedOut ? 'qr_timeout' : 'retry'
}

export class BaileysAdapter implements WhatsAppAdapter {
  private sock?: WASocket
  private ended = false
  private saving: Promise<unknown> = Promise.resolve()
  constructor(private accountId: string, private store: SessionStore, private events: AdapterEvents) {}

  async start() {
    const saved = (await this.store.read(['creds'])).get('creds')
    const creds: AuthenticationCreds = saved ? unpack(saved) : initAuthCreds()
    const logger = log.child({ accountId: this.accountId, lib: 'baileys' }, { level: 'error' }) as never
    if (this.ended) return
    const sock = makeWASocket({
      auth: { creds, keys: makeCacheableSignalKeyStore(keyStore(this.store), logger) }, logger, browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false, syncFullHistory: false, shouldSyncHistoryMessage: () => false, generateHighQualityLinkPreview: false,
      shouldIgnoreJid: (jid) => !!(isJidGroup(jid) || isJidBroadcast(jid) || isJidNewsletter(jid)),
      // WhatsApp asks for a message again when the other phone could not decrypt it.
      getMessage: async (key) => {
        const m = key.id ? await db.message.findUnique({ where: { accountId_externalId: { accountId: this.accountId, externalId: key.id } }, select: { body: true } }) : null
        return m ? { conversation: m.body } : undefined
      },
    })
    this.sock = sock
    sock.ev.on('creds.update', (patch) => {
      Object.assign(creds, patch)
      const snapshot = pack(creds)
      // In order, so that an older state can never overwrite a newer one.
      this.saving = this.saving.then(() => this.store.write([['creds', snapshot]])).catch((err) => log.error({ err, accountId: this.accountId }, 'could not save the WhatsApp login'))
    })
    sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
      if (this.ended) return
      if (qr) this.events.onQr(qr, 60_000)
      if (connection === 'open') {
        const me = sock.user
        this.events.onOpen({ phone: jidDecode(me?.id)?.user ?? null, name: me?.name ?? null })
      }
      if (connection === 'close') {
        this.ended = true
        const error = lastDisconnect?.error as (Error & { output?: { statusCode?: number } }) | undefined
        const reason = closeReason(error?.output?.statusCode, !!creds.me)
        void this.saving.then(() => this.events.onClose(reason, error?.message ?? 'Connection closed'))
      }
    })
    sock.ev.on('messages.upsert', ({ messages, type }) => {
      // "append" is old history. "notify" is what a phone would ring for.
      for (const m of messages) if (type === 'notify' || m.key.fromMe) this.receive(m)
    })
  }

  private receive(m: WAMessage) {
    const jid = m.key.remoteJid
    if (!jid || !m.key.id || !(isPnUser(jid) || isLidUser(jid))) return
    const content = readContent(m)
    if (!content) return
    // WhatsApp may hide the phone behind a LID address. The alternative address then has the phone number.
    const pn = [jid, m.key.remoteJidAlt].find((j) => isPnUser(j ?? undefined))
    this.events.onMessage({
      externalId: m.key.id, waId: jidNormalizedUser(pn ?? jid), replyTo: jidNormalizedUser(jid), phone: pn ? (jidDecode(pn)?.user ?? null) : null,
      pushName: m.pushName, ...content, at: new Date(Number(m.messageTimestamp ?? Date.now() / 1000) * 1000), fromMe: !!m.key.fromMe,
    })
  }

  async sendText(to: string, text: string, externalId: string) {
    if (!this.sock || this.ended) throw new Error('Not connected')
    await this.sock.sendMessage(to, { text }, { messageId: externalId })
  }
  async stop() {
    this.ended = true
    try { await this.sock?.end(undefined) } catch { /* already closed */ }
    await this.saving
  }
  async logout() {
    this.ended = true
    try { await this.sock?.logout() } catch (err) { log.warn({ err, accountId: this.accountId }, 'logout was not confirmed by WhatsApp') }
    await this.saving
  }
}
