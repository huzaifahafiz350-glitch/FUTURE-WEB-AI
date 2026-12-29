import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { hostname } from 'node:os'
import { env } from '@fwai/config'
import { log, recordError } from '@fwai/core'
import { db } from '@fwai/database'
import { Manager } from './manager.ts'

// A new name for each start: an old process that is still closing can then never share a lease with this one.
const manager = new Manager(`${env.WORKER_ID ?? hostname()}-${randomUUID().slice(0, 8)}`, env.WORKER_MAX_ACCOUNTS)
await manager.start()
log.info({ workerId: manager.workerId, provider: env.WHATSAPP_PROVIDER }, 'WhatsApp worker ready')

const health = createServer(async (_req, res) => {
  const ok = await db.$queryRaw`SELECT 1`.then(() => true, () => false)
  res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' }).end(JSON.stringify({ ok, accounts: manager.running.size, open: [...manager.running.values()].filter((s) => s.open).length }))
}).listen(env.WORKER_HEALTH_PORT)

let stopping = false
async function stop(signal: string) {
  if (stopping) return
  stopping = true
  log.info({ signal }, 'closing WhatsApp connections')
  setTimeout(() => process.exit(1), 25_000).unref()
  health.close()
  await manager.stop()
  await db.$disconnect()
  process.exit(0)
}
process.on('SIGTERM', () => void stop('SIGTERM'))
process.on('SIGINT', () => void stop('SIGINT'))
process.on('unhandledRejection', (e) => void recordError('worker', e))
