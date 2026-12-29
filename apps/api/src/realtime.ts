import type { Server as HttpServer } from 'node:http'
import { subscribe } from '@fwai/core'
import { db } from '@fwai/database'
import { Server } from 'socket.io'
import { originAllowed } from './app.ts'
import { authenticate } from './http.ts'

/** Sends "something changed" signals. They carry ids only, and each browser then asks the API, which checks permissions. */
export function startRealtime(http: HttpServer) {
  const io = new Server(http, { path: '/socket.io', serveClient: false, maxHttpBufferSize: 10_000, allowRequest: (req, cb) => { originAllowed(req.headers.origin).then((ok) => cb(null, ok), () => cb(null, false)) } })
  io.use(async (socket, next) => {
    const auth = await authenticate(socket.handshake.headers.cookie).catch(() => null)
    const org = String(socket.handshake.auth.organizationId ?? '')
    const member = auth && /^[0-9a-f-]{36}$/i.test(org) && (await db.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: org, userId: auth.userId } } }))
    if (!member) return next(new Error('unauthorized'))
    Object.assign(socket.data, { org, cookie: socket.handshake.headers.cookie })
    next()
  })
  io.on('connection', (socket) => { void socket.join(`org:${socket.data.org}`) })
  // Membership and sessions can end while a tab is open.
  const recheck = setInterval(async () => {
    for (const s of io.sockets.sockets.values()) {
      try {
        const auth = await authenticate(s.data.cookie)
        if (!auth || !(await db.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: s.data.org, userId: auth.userId } } }))) s.disconnect(true)
      } catch { /* The database is away for a moment. Try again next round. */ }
    }
  }, 60_000)
  const sub = subscribe('fwai_events', (e) => { io.to(`org:${e.org}`).emit('change', { type: e.type, id: e.id }) })
  return async () => { clearInterval(recheck); await sub.close(); await io.close() }
}
