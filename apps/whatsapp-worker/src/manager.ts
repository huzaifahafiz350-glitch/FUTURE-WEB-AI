import { getEntitlements, log, processMessage, publish, recordError, subscribe } from '@fwai/core'
import { db } from '@fwai/database'
import { MockAdapter } from './mock.ts'
import { SessionStore } from './session-store.ts'
import { defaultFactory, Supervisor, type AdapterFactory } from './supervisor.ts'

const LEASE_SEC = 60

/**
 * Decides which numbers this process looks after. A number belongs to one worker at a time through a lease in
 * the database, so more workers can be started for more load, and a crashed one is replaced within a minute.
 */
export class Manager {
  readonly running = new Map<string, Supervisor>()
  private timers: NodeJS.Timeout[] = []
  private subs: { ready: Promise<void>; close(): Promise<void> }[] = []
  private busy?: Promise<void>
  private again = false
  private lastRenewal = Date.now()
  private stopping = false
  constructor(readonly workerId: string, private max = 50, private factory: AdapterFactory = defaultFactory) {}

  async start(opts: { tickMs?: number } = {}) {
    this.subs = [
      subscribe('fwai_worker', ({ accountId }) => { void this.running.get(accountId)?.flush().catch((e) => recordError('outbox', e)); void this.reconcile() }),
      subscribe('fwai_mock', (e) => { const a = this.running.get(e.accountId)?.adapter; if (a instanceof MockAdapter) { if (e.action === 'scan') void a.scan(); else a.receive(e) } }),
    ]
    await Promise.all(this.subs.map((s) => s.ready))
    this.timers = [setInterval(() => void this.reconcile(), opts.tickMs ?? 10_000), setInterval(() => void this.sweep().catch((e) => recordError('worker:sweep', e)), 30_000)]
    await this.reconcile()
  }

  /** Runs one at a time. Calls that arrive meanwhile cause one more round. */
  reconcile(): Promise<void> {
    if (this.busy) { this.again = true; return this.busy }
    this.busy = (async () => {
      do { this.again = false; try { await this.round() } catch (e) { await this.onDbTrouble(e) } } while (this.again && !this.stopping)
    })().finally(() => { this.busy = undefined })
    return this.busy
  }

  private async onDbTrouble(e: unknown) {
    await recordError('worker', e)
    // Another worker may take over once the lease has run out, and two logins would break the session.
    if (Date.now() - this.lastRenewal > (LEASE_SEC - 15) * 1000 && this.running.size) {
      log.error('lease could not be renewed, closing all connections')
      const all = [...this.running.values()]
      this.running.clear()
      await Promise.allSettled(all.map((s) => s.stop()))
    }
  }

  private async round() {
    if (this.stopping) return
    // 1. Renew what we hold. Anything not returned belongs to somebody else now, or was deleted.
    const held = await db.$queryRaw<{ id: string; desired: string; organization_id: string }[]>`
      UPDATE whatsapp_accounts SET lease_expires_at = now() + make_interval(secs => ${LEASE_SEC}) WHERE worker_id = ${this.workerId} RETURNING id, desired::text, organization_id`
    this.lastRenewal = Date.now()
    for (const [id, s] of this.running) {
      const row = held.find((h) => h.id === id)
      if (!row) { this.running.delete(id); await s.stop(); continue }
      if (s.ended || row.desired !== 'CONNECTED') {
        this.running.delete(id)
        if (row.desired === 'LOGGED_OUT') await s.logout()
        else if (!s.ended) await s.stop('DISCONNECTED')
        await this.release(id)
      } else await s.heartbeat()
    }
    // 2. Take over numbers that should be online and have no live worker.
    const room = this.max - this.running.size
    const claimed = room > 0 ? await db.$queryRaw<{ id: string }[]>`
      UPDATE whatsapp_accounts SET worker_id = ${this.workerId}, lease_expires_at = now() + make_interval(secs => ${LEASE_SEC})
      WHERE id IN (SELECT id FROM whatsapp_accounts WHERE desired = 'CONNECTED' AND (lease_expires_at IS NULL OR lease_expires_at < now()) ORDER BY created_at LIMIT ${room} FOR UPDATE SKIP LOCKED) RETURNING id` : []
    // Rows that carry our id but are not running are left over from a restart under the same name.
    const ids = new Set([...claimed.map((c) => c.id), ...held.filter((h) => h.desired === 'CONNECTED' && !this.running.has(h.id)).map((h) => h.id)])
    for (const id of ids) {
      if (this.running.has(id)) continue
      const account = await db.whatsappAccount.findUnique({ where: { id } })
      if (!account || account.desired !== 'CONNECTED') { await this.release(id); continue }
      if (!(await this.withinPlan(account.organizationId, id))) {
        await db.whatsappAccount.update({ where: { id }, data: { desired: 'DISCONNECTED', status: 'ERROR', lastError: 'Your plan does not cover this number any more. Upgrade, or remove another number.' } })
        await this.release(id)
        await publish('fwai_events', { org: account.organizationId, type: 'connection', id })
        continue
      }
      const s = new Supervisor(account, this.workerId, this.factory)
      this.running.set(id, s)
      void s.start().catch((e) => recordError('whatsapp', e, account.organizationId))
    }
    // 3. Unlink requests for numbers that nobody is running: forget the login.
    const orphans = await db.whatsappAccount.findMany({ where: { desired: 'LOGGED_OUT', status: { not: 'LOGGED_OUT' }, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: new Date() } }] }, take: 20 })
    for (const o of orphans) {
      await new SessionStore(o.organizationId, o.id).clear()
      await db.whatsappAccount.update({ where: { id: o.id }, data: { status: 'LOGGED_OUT', phoneNumber: null, displayName: null, lastError: 'The saved login was deleted. Also remove the device in WhatsApp on the phone, under Linked devices.' } })
      await publish('fwai_events', { org: o.organizationId, type: 'connection', id: o.id })
    }
    // 4. Suspended workspaces and smaller plans stop here, whatever the dashboard shows.
    await this.enforcePlans()
  }

  private async withinPlan(organizationId: string, accountId: string) {
    const e = await getEntitlements(organizationId)
    if (e.status !== 'ACTIVE') return false
    const limit = e.limits.WHATSAPP_CONNECTIONS
    if (limit < 0) return true
    const oldest = await db.whatsappAccount.findMany({ where: { organizationId, desired: 'CONNECTED' }, orderBy: { createdAt: 'asc' }, take: limit, select: { id: true } })
    return oldest.some((a) => a.id === accountId)
  }
  private lastEnforced = 0
  private async enforcePlans() {
    if (Date.now() - this.lastEnforced < 60_000) return
    this.lastEnforced = Date.now()
    const rows = await db.whatsappAccount.findMany({ where: { id: { in: [...this.running.keys()] } }, select: { id: true, organizationId: true } })
    for (const r of rows) {
      if (await this.withinPlan(r.organizationId, r.id)) continue
      const s = this.running.get(r.id)
      this.running.delete(r.id)
      await s?.stop('DISCONNECTED')
      await db.whatsappAccount.update({ where: { id: r.id }, data: { desired: 'DISCONNECTED', lastError: 'The workspace is suspended, or its plan does not cover this number any more.' } })
      await this.release(r.id)
    }
  }
  private release = (id: string) => db.whatsappAccount.updateMany({ where: { id, workerId: this.workerId }, data: { workerId: null, leaseExpiresAt: null } })

  /** Picks up what a crash left behind. */
  async sweep() {
    const ids = [...this.running.keys()]
    const age = (sec: number) => new Date(Date.now() - sec * 1000)
    // Stored but never looked at. Messages that were being answered are not retried: a double answer is worse than none.
    for (const m of await db.message.findMany({ where: { accountId: { in: ids }, status: 'RECEIVED', createdAt: { lt: age(60), gt: age(1800) } }, orderBy: { createdAt: 'asc' }, take: 50, select: { id: true } })) await processMessage(m.id)
    await db.message.updateMany({ where: { accountId: { in: ids }, status: 'PROCESSING', claimedAt: { lt: age(300) } }, data: { status: 'PROCESSED' } })
    await db.message.updateMany({ where: { accountId: { in: ids }, status: 'SENDING', claimedAt: { lt: age(180) } }, data: { status: 'FAILED', error: 'It is not certain that this was sent. Check the chat on the phone before you send it again.' } })
    for (const s of this.running.values()) await s.flush()
    await db.whatsappSession.deleteMany({ where: { accountId: { in: ids }, dataKey: { startsWith: 'message-secret:' }, updatedAt: { lt: age(30 * 86_400) } } })
  }

  async stop() {
    this.stopping = true
    this.timers.forEach(clearInterval)
    await Promise.all(this.subs.map((s) => s.close()))
    await this.busy
    const ids = [...this.running.keys()]
    await Promise.allSettled([...this.running.values()].map((s) => s.stop()))
    this.running.clear()
    await db.whatsappAccount.updateMany({ where: { id: { in: ids }, workerId: this.workerId }, data: { workerId: null, leaseExpiresAt: null, status: 'RECONNECTING' } })
  }
}
