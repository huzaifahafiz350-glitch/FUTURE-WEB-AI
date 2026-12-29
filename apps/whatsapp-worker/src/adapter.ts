import type { Inbound } from '@fwai/core'

/** Why a connection ended. The supervisor decides what to do; an adapter never reconnects by itself. */
export type CloseReason = 'retry' | 'restart' | 'qr_timeout' | 'logged_out' | 'replaced' | 'blocked'

export type AdapterEvents = {
  onQr(qr: string, ttlMs: number): void
  onOpen(me: { phone: string | null; name: string | null }): void
  onClose(reason: CloseReason, detail: string): void
  onMessage(message: Inbound): void
}

/**
 * One WhatsApp number. Everything above this line of the system works with stored messages and an outbox,
 * so another transport only has to implement this interface. The official WhatsApp Business Cloud API fits
 * here: start() checks the token, sendText() calls the Graph API, and onMessage() is fed by Meta's webhook.
 */
export interface WhatsAppAdapter {
  start(): Promise<void>
  /** `externalId` is chosen by us. Sending the same id again must not create a second message. */
  sendText(to: string, text: string, externalId: string): Promise<void>
  /** Closes the connection and keeps the login. */
  stop(): Promise<void>
  /** Unlinks the device from the phone. */
  logout(): Promise<void>
}
