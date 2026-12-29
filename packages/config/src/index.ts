import './dotenv.ts'
import { z } from 'zod'

const bool = z.enum(['true', 'false']).transform((v) => v === 'true')
const opt = z.string().optional().transform((v) => v || undefined)

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1),
  DIRECT_URL: opt,
  ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64. Run: npm run keys:generate'),
  APP_SECRET: z.string().min(32),
  EDGE_PROXY_SECRET: opt,
  PORT: z.coerce.number().default(4000),
  WEB_URL: z.url().default('http://localhost:5173'),
  PUBLIC_API_URL: z.url().default('http://localhost:4000/api'),
  CORS_ORIGINS: z.string().default('').transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean)),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  AUTH_PROVIDER: z.enum(['supabase', 'local']).default('local'),
  SUPABASE_URL: opt,
  SUPABASE_PUBLISHABLE_KEY: opt,
  SUPABASE_SECRET_KEY: opt,
  AI_PROVIDER: z.enum(['gemini', 'mock']).default('mock'),
  GEMINI_API_KEY: opt,
  GEMINI_MODEL: z.string().default('gemini-3.8-flash'),
  WHATSAPP_PROVIDER: z.enum(['baileys', 'mock']).default('mock'),
  WORKER_ID: opt,
  WORKER_MAX_ACCOUNTS: z.coerce.number().int().positive().default(50),
  WORKER_HEALTH_PORT: z.coerce.number().default(4100),
  UDDOKTAPAY_BASE_URL: opt,
  UDDOKTAPAY_API_KEY: opt,
  SMTP_URL: opt,
  MAIL_FROM: z.string().default('Future Web AI <no-reply@example.com>'),
  RUN_SCHEDULER: bool.default(true),
  WEBHOOK_ALLOW_PRIVATE: bool.default(false),
  LOG_LEVEL: z.string().default('info'),
}).superRefine((env, ctx) => {
  const need = (key: string, message: string) => ctx.addIssue({ code: 'custom', path: [key], message })
  if (env.AUTH_PROVIDER === 'supabase') {
    for (const key of ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY'] as const) if (!env[key]) need(key, 'is required when AUTH_PROVIDER=supabase')
  }
  if (env.NODE_ENV === 'production') {
    if (env.AUTH_PROVIDER === 'local') need('AUTH_PROVIDER', 'the local provider is for development and tests only')
    for (const key of ['DATABASE_URL', 'DIRECT_URL'] as const) {
      const url = URL.parse(env[key] ?? '')
      if (url && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !/^(require|verify-ca|verify-full)$/.test(url.searchParams.get('sslmode') ?? '')) need(key, 'must be encrypted. For Supabase add ?sslmode=require&uselibpqcompat=true')
    }
    if (env.WEBHOOK_ALLOW_PRIVATE) need('WEBHOOK_ALLOW_PRIVATE', 'must be off in production')
  }
})

export type Env = z.infer<typeof schema>

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = schema.safeParse(source)
  if (parsed.success) return parsed.data
  const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`)
  throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`)
}

let cached: Env | undefined
export const env = new Proxy({} as Env, {
  get(_t, key) {
    cached ??= loadEnv()
    return cached[key as keyof Env]
  },
})
