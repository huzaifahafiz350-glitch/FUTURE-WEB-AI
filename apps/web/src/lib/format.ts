export const num = (n: number | null | undefined) => (n ?? 0).toLocaleString('en')
export const compact = (n: number) => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n)
export const money = (n: number | string, currency = 'BDT') => `${currency === 'BDT' ? '৳' : `${currency} `}${Number(n).toLocaleString('en', { maximumFractionDigits: 2 })}`
export const date = (d: string | Date | null | undefined) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '–')
export const dateTime = (d: string | Date | null | undefined) => (d ? new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–')
export const time = (d: string) => new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
export function ago(d: string | null | undefined) {
  if (!d) return 'never'
  const s = (Date.now() - +new Date(d)) / 1000
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)} min`
  if (s < 86_400) return `${Math.floor(s / 3600)} h`
  return s < 7 * 86_400 ? `${Math.floor(s / 86_400)} d` : date(d)
}
export const duration = (ms: number | null | undefined) => (ms == null ? '–' : ms < 1000 ? '<1 s' : ms < 60_000 ? `${Math.round(ms / 1000)} s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`)
export const phone = (p: string | null | undefined) => (p ? `+${p}` : null)
export const sentence = (s: string) => { const t = s.replace(/[._]/g, ' ').toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1) }
export const method = (m: string) => ({ bkash: 'bKash', uddoktapay: 'UddoktaPay' })[m.toLowerCase()] ?? sentence(m)
export const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return localDay(d) }
