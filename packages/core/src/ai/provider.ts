import { ApiError, GoogleGenAI, Type } from '@google/genai'
import { env } from '@fwai/config'
import { tokenize } from '@fwai/shared'
import { getSecret, getSystemSettings } from '../settings.ts'

export type AiRequest = { system: string; knowledge: { id: string; title: string; content: string }[]; history: { role: 'user' | 'model'; text: string }[]; question: string; maxTokens: number }
export type AiResult = { answerable: boolean; reply: string; inputTokens: number; outputTokens: number; model: string }
export type AiFailure = 'quota' | 'timeout' | 'config' | 'blocked' | 'error'
export class AiError extends Error { constructor(public kind: AiFailure, message: string) { super(message) } }
export interface AiProvider { name: string; generate(req: AiRequest): Promise<AiResult> }

/** After a 429 nothing calls Google until this moment, so a used-up quota does not slow every chat down. */
let cooldownUntil = 0

export class GeminiProvider implements AiProvider {
  name = 'gemini'
  async generate(req: AiRequest): Promise<AiResult> {
    if (Date.now() < cooldownUntil) throw new AiError('quota', 'Gemini quota is cooling down')
    const [apiKey, settings] = await Promise.all([getSecret('GEMINI_API_KEY'), getSystemSettings()])
    if (!apiKey) throw new AiError('config', 'No Gemini API key is configured')
    const model = settings.geminiModel || env.GEMINI_MODEL
    const ai = new GoogleGenAI({ apiKey })
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await ai.models.generateContent({
          model,
          contents: [...req.history.map((h) => ({ role: h.role, parts: [{ text: h.text }] })), { role: 'user', parts: [{ text: req.question }] }],
          config: {
            systemInstruction: req.system, temperature: settings.geminiTemperature, maxOutputTokens: req.maxTokens,
            abortSignal: AbortSignal.timeout(25_000), responseMimeType: 'application/json',
            responseSchema: { type: Type.OBJECT, properties: { answerable: { type: Type.BOOLEAN }, reply: { type: Type.STRING } }, required: ['answerable', 'reply'] },
          },
        })
        const usage = res.usageMetadata
        if (!res.text) throw new AiError('blocked', `Gemini returned no text (${res.candidates?.[0]?.finishReason ?? 'blocked'})`)
        const out = JSON.parse(res.text) as { answerable: boolean; reply: string }
        return { answerable: out.answerable === true, reply: String(out.reply ?? '').trim(), inputTokens: usage?.promptTokenCount ?? 0, outputTokens: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0), model }
      } catch (e) {
        if (e instanceof AiError) throw e
        const status = e instanceof ApiError ? e.status : 0
        if (status === 429) {
          const sec = Number(/"retryDelay":\s*"(\d+)/.exec((e as Error).message)?.[1] ?? 30)
          cooldownUntil = Date.now() + Math.min(sec, 600) * 1000
          throw new AiError('quota', 'Gemini quota reached')
        }
        const timeout = ['TimeoutError', 'AbortError'].includes((e as Error).name)
        if ((status >= 500 || (status === 0 && !timeout && !(e instanceof SyntaxError))) && attempt === 0) { await new Promise((r) => setTimeout(r, 800)); continue }
        if ([400, 401, 403, 404].includes(status)) throw new AiError('config', `Gemini refused the request (${status}). Check the API key and the model name.`)
        throw new AiError(timeout ? 'timeout' : 'error', timeout ? 'Gemini took too long' : `Gemini error ${status || (e as Error).name}`)
      }
    }
  }
}

/** Test mode: answers with the best matching knowledge entry, word for word, and never calls the network. */
export class MockAiProvider implements AiProvider {
  name = 'mock'
  failWith?: AiFailure
  replyWith?: string
  calls = 0
  async generate(req: AiRequest): Promise<AiResult> {
    this.calls++
    if (this.failWith) throw new AiError(this.failWith, `Simulated ${this.failWith}`)
    const words = new Set(tokenize(req.question))
    const best = req.knowledge.map((k) => ({ k, score: tokenize(`${k.title} ${k.content}`).filter((w) => words.has(w)).length })).sort((a, b) => b.score - a.score)[0]
    const base = { inputTokens: Math.ceil(req.system.length / 4), outputTokens: 40, model: 'mock' }
    if (this.replyWith) return { ...base, answerable: true, reply: this.replyWith }
    return best?.score ? { ...base, answerable: true, reply: best.k.content.slice(0, 600) } : { ...base, answerable: false, reply: '' }
  }
}

let provider: AiProvider | undefined
export const getAiProvider = () => (provider ??= env.AI_PROVIDER === 'gemini' ? new GeminiProvider() : new MockAiProvider())
export const setAiProvider = (p: AiProvider | undefined) => { provider = p }
