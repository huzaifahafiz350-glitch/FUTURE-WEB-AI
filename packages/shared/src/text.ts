const BN_DIGITS = '০১২৩৪৫৬৭৮৯'
export const toAsciiDigits = (s: string) => s.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)))

/** Lower-cases, unifies digits and strips punctuation, keeping Bengali vowel signs. */
export const normalizeText = (s: string) =>
  toAsciiDigits(s.normalize('NFC').toLowerCase()).replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()

const STOP = new Set(('a an the is are am was were do does did i me my we our you your it its of to in on for and or at be can could would will please how what when where which who this that with ' +
  'ki ta er e o ami amar apni apnar apnader ei oi koto kivabe kothay ache ace hobe koren kore kora bhai vai apu ' +
  'কি কী টা এর ও আমি আমার আপনি আপনার আপনাদের এই ওই কত কিভাবে কীভাবে কোথায় আছে হবে করেন করে করা ভাই আপু এবং').split(' '))

export const tokenize = (s: string, keepStop = false) => normalizeText(s).split(' ').filter((t) => t && (keepStop || !STOP.has(t)))

export type Lang = 'bn' | 'banglish' | 'en'
const BANGLISH = new Set(('ami amar amake apni apnar apnader tumi tomar ki keno kivabe kemne kothay koto kobe kon ache ace nai nei hobe hoy korbo korte koren kore korle chai lagbe dam taka koto din dite dibo den ' +
  'nibo nite parbo pari paben pabo bhai vai apu bolen bolun janan janaben jante bujhi valo bhalo ekta eta ota eita oita ekhon thik achhe dhonnobad shathe sathe jonno theke product er delivery hoi assalamualaikum').split(' ').filter((w) => !['product', 'delivery', 'din', 'den', 'hoy'].includes(w)))

/** Bengali script wins; otherwise Latin text with enough romanised Bengali words is Banglish. */
export function detectLanguage(text: string): Lang {
  const bn = (text.match(/[\u0980-\u09FF]/g) ?? []).length
  const latin = (text.match(/[a-z]/gi) ?? []).length
  if (bn > 0 && bn >= latin * 0.3) return 'bn'
  const words = normalizeText(text).split(' ').filter(Boolean)
  const hits = words.filter((w) => BANGLISH.has(w)).length
  return hits >= 2 || (hits === 1 && words.length <= 4) ? 'banglish' : 'en'
}

const GREETINGS = new Set(['hi', 'hello', 'hey', 'hlw', 'helo', 'salam', 'assalamualaikum', 'assalamu alaikum', 'as salamu alaikum', 'good morning', 'good evening', 'হাই', 'হ্যালো', 'হেলো', 'সালাম', 'আসসালামু আলাইকুম', 'আসসালামুয়ালাইকুম', 'আসসালামু ওয়ালাইকুম'].map(normalizeText))
export const isGreeting = (text: string) => GREETINGS.has(normalizeText(text))

const HUMAN_WORDS = /\b(human|real person|agent|representative|customer care|talk to (a|some)one|manush|protinidhi)\b|মানুষের সাথে|মানুষের সঙ্গে|প্রতিনিধি|এজেন্ট|কাস্টমার কেয়ার|সরাসরি কথা/iu
export const asksForHuman = (text: string) => HUMAN_WORDS.test(text.normalize('NFC')) || HUMAN_WORDS.test(normalizeText(text))

export const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
export const renderTemplate = (tpl: string, vars: Record<string, string>) => tpl.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, k: string) => vars[k] ?? '')

export function toCsv(rows: Record<string, unknown>[], columns = Object.keys(rows[0] ?? {})): string {
  const cell = (v: unknown) => {
    let s = v == null ? '' : v instanceof Date ? v.toISOString() : Array.isArray(v) ? v.join('; ') : String(v)
    // A leading = + - @ would run as a formula in a spreadsheet.
    if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return [columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\n')
}

export function parseCsv(input: string): Record<string, string>[] {
  const rows: string[][] = [[]]
  let field = '', quoted = false
  const text = input.replace(/^\uFEFF/, '')
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++ } else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === ',') { rows.at(-1)!.push(field); field = '' }
    else if (c === '\n') { rows.at(-1)!.push(field); field = ''; rows.push([]) }
    else if (c !== '\r') field += c
  }
  rows.at(-1)!.push(field)
  const [head, ...body] = rows
  return body.filter((r) => r.some((v) => v.trim())).map((r) => Object.fromEntries(head!.map((h, i) => [h.trim(), r[i] ?? ''])))
}
