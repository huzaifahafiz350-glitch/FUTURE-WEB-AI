import { env } from '@fwai/config'
import { db } from '@fwai/database'
import pg from 'pg'
import { log } from './log.ts'

/** Realtime signals carry ids only. Browsers then fetch through the API, which checks permissions. */
export type RealtimeEvent = { org: string; type: 'message' | 'conversation' | 'connection' | 'notification' | 'usage'; id?: string; userId?: string }
type Channels = { fwai_events: RealtimeEvent; fwai_worker: { accountId: string }; fwai_mock: { accountId: string; action: 'scan' | 'message'; phone: string; name: string; text: string } }

export const publish = <C extends keyof Channels>(channel: C, payload: Channels[C]) =>
  db.$queryRaw`SELECT pg_notify(${channel}, ${JSON.stringify(payload)})::text`.then(() => {}, (e) => log.warn({ err: e }, 'notify failed'))

/** LISTEN needs one dedicated session, so this uses DIRECT_URL. Reconnects by itself. */
export function subscribe<C extends keyof Channels>(channel: C, handler: (p: Channels[C]) => void) {
  let stopped = false
  let client: pg.Client | undefined
  const connect = async () => {
    if (stopped) return
    const c = new pg.Client({ connectionString: env.DIRECT_URL ?? env.DATABASE_URL, keepAlive: true })
    client = c
    let retried = false
    const retry = () => { if (!retried && !stopped) { retried = true; setTimeout(connect, 2000).unref() } }
    c.on('error', (err) => { log.warn({ err }, 'listener lost'); retry() })
    c.on('end', retry)
    c.on('notification', (n) => { try { handler(JSON.parse(n.payload ?? '')) } catch (err) { log.warn({ err }, 'bad notification') } })
    try { await c.connect(); await c.query(`LISTEN ${channel}`) } catch (err) { log.warn({ err }, 'listener could not connect'); retry() }
  }
  const ready = connect()
  return { ready, close: async () => { stopped = true; await client?.end().catch(() => {}) } }
}
