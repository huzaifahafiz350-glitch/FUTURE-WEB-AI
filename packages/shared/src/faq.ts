import { normalizeText, tokenize } from './text.ts'

export type FaqLike = { id: string; question: string; answer: string; keywords: string[] }
export type FaqMatch<T extends FaqLike> = { faq: T; score: number; reason: 'exact' | 'keyword' | 'similar' }

/**
 * Local matching, tried before any AI request. Deliberately strict: a wrong FAQ answer is worse than
 * falling through to the assistant. A keyword only decides on its own when the message is short.
 */
export function matchFaq<T extends FaqLike>(text: string, faqs: T[], threshold = 0.72): FaqMatch<T> | null {
  const norm = normalizeText(text)
  if (!norm) return null
  const words = new Set(tokenize(text))
  const total = norm.split(' ').length
  let best: FaqMatch<T> | null = null
  let tie = false
  const consider = (faq: T, score: number, reason: FaqMatch<T>['reason']) => {
    if (!best || score > best.score) { best = { faq, score, reason }; tie = false }
    else if (score === best.score && best.faq.id !== faq.id) tie = true
  }
  for (const faq of faqs) {
    if (normalizeText(faq.question) === norm) { consider(faq, 1, 'exact'); continue }
    const hits = faq.keywords.map(normalizeText).filter((k) => k && ` ${norm} `.includes(` ${k} `))
    if (hits.length) {
      const longest = Math.max(...hits.map((k) => k.split(' ').length))
      if (hits.length >= 2 || longest >= 2 || total <= 4) consider(faq, Math.min(0.98, 0.8 + 0.04 * hits.length + 0.03 * longest), 'keyword')
    }
    const q = new Set(tokenize(faq.question))
    if (q.size && words.size) {
      const shared = [...q].filter((w) => words.has(w)).length
      const dice = (2 * shared) / (q.size + words.size)
      if (shared >= 2 && dice >= threshold) consider(faq, dice * 0.95, 'similar')
    }
  }
  return tie ? null : best
}
