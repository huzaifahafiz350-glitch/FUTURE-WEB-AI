import { newExternalId } from '@fwai/core'
import type { AdapterEvents, WhatsAppAdapter } from './adapter.ts'
import type { SessionStore } from './session-store.ts'

/** A simulated phone for development and tests. It follows the same life cycle as a real one: QR, scan, saved login. */
export class MockAdapter implements WhatsAppAdapter {
  sent: { to: string; text: string; externalId: string }[] = []
  failNext = 0
  private open = false
  private qrTimer?: NodeJS.Timeout
  constructor(private accountId: string, private store: SessionStore, private events: AdapterEvents) {}

  async start() {
    if ((await this.store.read(['creds'])).has('creds')) return this.connected()
    const show = () => this.events.onQr(`FUTURE-WEB-AI-TEST-MODE:${this.accountId}:${Date.now()}`, 60_000)
    show()
    this.qrTimer = setInterval(show, 50_000)
  }
  private phone = () => `88000${this.accountId.replace(/\D/g, '').padEnd(8, '0').slice(0, 8)}`
  private connected() { this.open = true; this.events.onOpen({ phone: this.phone(), name: 'Test phone' }) }
  async scan() {
    if (this.open) return
    clearInterval(this.qrTimer)
    await this.store.write([['creds', JSON.stringify({ mock: true, pairedAt: Date.now() })]])
    this.connected()
  }
  receive(m: { phone: string; name: string; text: string; externalId?: string }) {
    if (!this.open) return
    const waId = `${m.phone}@s.whatsapp.net`
    this.events.onMessage({ externalId: m.externalId ?? newExternalId(), waId, replyTo: waId, phone: m.phone, pushName: m.name, text: m.text, type: m.text ? 'text' : 'image', at: new Date() })
  }
  async sendText(to: string, text: string, externalId: string) {
    if (!this.open) throw new Error('Not connected')
    if (this.failNext > 0) { this.failNext--; throw new Error('Simulated send failure') }
    if (!this.sent.some((s) => s.externalId === externalId)) this.sent.push({ to, text, externalId })
  }
  async stop() { clearInterval(this.qrTimer); this.open = false }
  async logout() { await this.stop() }
}
