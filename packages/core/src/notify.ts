import { env } from '@fwai/config'
import { db } from '@fwai/database'
import type { OrgPermission } from '@fwai/shared'
import nodemailer from 'nodemailer'
import { publish } from './bus.ts'

type Note = { type: string; title: string; body: string; link?: string; permission?: OrgPermission; userId?: string }

/** One row for each member who holds the permission, so that read state is personal. */
export async function notifyOrg(organizationId: string, { permission, userId, ...note }: Note) {
  const members = await db.organizationMember.findMany({
    where: { organizationId, userId, ...(permission && { role: { permissions: { some: { permissionKey: permission } } } }) }, select: { userId: true },
  })
  if (!members.length) return
  await db.notification.createMany({ data: members.map((m) => ({ organizationId, userId: m.userId, ...note })) })
  await publish('fwai_events', { org: organizationId, type: 'notification' })
}

let transport: ReturnType<typeof nodemailer.createTransport> | undefined
/** Every email is recorded. Without SMTP_URL the status is "not_configured", which is never shown as sent. */
export async function sendMail(to: string, subject: string, body: string) {
  let status = 'not_configured', error: string | null = null
  if (env.SMTP_URL) {
    try {
      transport ??= nodemailer.createTransport(env.SMTP_URL)
      await transport.sendMail({ from: env.MAIL_FROM, to, subject, text: body })
      status = 'sent'
    } catch (e) { status = 'failed'; error = (e as Error).message.slice(0, 300) }
  }
  // Links in these emails carry one-time tokens. Keep the body only where a developer needs to read it.
  await db.emailMessage.create({ data: { toAddress: to, subject, body: env.NODE_ENV === 'production' ? '' : body, status, error } })
  return status
}
