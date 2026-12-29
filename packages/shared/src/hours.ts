import { z } from 'zod'

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM')
export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
export const workingHoursSchema = z.object({
  enabled: z.boolean(),
  days: z.record(z.enum(DAYS), z.object({ open: z.boolean(), from: time, to: time })),
})
export type WorkingHours = z.infer<typeof workingHoursSchema>
export const DEFAULT_HOURS: WorkingHours = {
  enabled: false,
  days: Object.fromEntries(DAYS.map((d) => [d, { open: d !== 'fri', from: '09:00', to: '21:00' }])) as WorkingHours['days'],
}

export const isTimeZone = (tz: string) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true } catch { return false } }

/** Ranges that cross midnight (20:00 to 02:00) belong to the day they start on. */
export function isOpen(hours: WorkingHours, timeZone: string, at = new Date()): boolean {
  if (!hours.enabled) return true
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((p) => [p.type, p.value]))
  const today = DAYS.indexOf(parts.weekday!.toLowerCase() as (typeof DAYS)[number])
  const now = `${parts.hour}:${parts.minute}`
  const t = hours.days[DAYS[today]!], y = hours.days[DAYS[(today + 6) % 7]!]
  if (y?.open && y.to < y.from && now < y.to) return true
  if (!t?.open) return false
  return t.to > t.from ? now >= t.from && now < t.to : now >= t.from
}
