import { createServer } from 'node:http'
import { env } from '@fwai/config'
import { log, recordError, startScheduler } from '@fwai/core'
import { db } from '@fwai/database'
import { createApp } from './app.ts'
import { startRealtime } from './realtime.ts'

const server = createServer(createApp())
const stopRealtime = startRealtime(server)
const stopScheduler = env.RUN_SCHEDULER ? startScheduler() : () => {}
server.listen(env.PORT, () => log.info({ port: env.PORT, auth: env.AUTH_PROVIDER, ai: env.AI_PROVIDER }, 'API ready'))

let stopping = false
async function stop(signal: string) {
  if (stopping) return
  stopping = true
  log.info({ signal }, 'stopping')
  setTimeout(() => process.exit(1), 15_000).unref()
  stopScheduler()
  await stopRealtime()
  await new Promise((r) => { server.close(r); server.closeIdleConnections() })
  await db.$disconnect()
  process.exit(0)
}
process.on('SIGTERM', () => void stop('SIGTERM'))
process.on('SIGINT', () => void stop('SIGINT'))
process.on('unhandledRejection', (e) => void recordError('api', e))
