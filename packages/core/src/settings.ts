import { env } from '@fwai/config'
import { db } from '@fwai/database'
import { DEFAULT_SYSTEM_SETTINGS, type SystemSettings } from '@fwai/shared'
import { decryptText, encryptText } from './crypto.ts'

let cache: { at: number; value: SystemSettings } | undefined
const TTL = env.NODE_ENV === 'test' ? 0 : 5000

export async function getSystemSettings(): Promise<SystemSettings> {
  if (cache && Date.now() - cache.at < TTL) return cache.value
  const rows = await db.systemSetting.findMany()
  const value = { ...DEFAULT_SYSTEM_SETTINGS, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) } as SystemSettings
  cache = { at: Date.now(), value }
  return value
}
export async function updateSystemSettings(patch: Partial<SystemSettings>) {
  await db.$transaction(Object.entries(patch).map(([key, value]) => db.systemSetting.upsert({ where: { key }, create: { key, value: value as never }, update: { value: value as never } })))
  cache = undefined
  return getSystemSettings()
}

export type SecretName = 'GEMINI_API_KEY' | 'UDDOKTAPAY_API_KEY'
/** The admin panel value wins over the environment. */
export async function getSecret(name: SecretName): Promise<string | undefined> {
  const row = await db.systemSecret.findUnique({ where: { key: name } })
  return row ? decryptText(row.ciphertext, `system:${name}`) : env[name]
}
export async function setSecret(name: SecretName, value: string | null) {
  if (!value) return void (await db.systemSecret.deleteMany({ where: { key: name } }))
  const data = { ciphertext: encryptText(value, `system:${name}`), hint: `…${value.slice(-4)}` }
  await db.systemSecret.upsert({ where: { key: name }, create: { key: name, ...data }, update: data })
}
export async function secretStatus() {
  const rows = await db.systemSecret.findMany({ select: { key: true, hint: true } })
  const one = (name: SecretName) => {
    const row = rows.find((r) => r.key === name)
    return row ? { configured: true, source: 'panel', hint: row.hint } : { configured: !!env[name], source: env[name] ? 'environment' : null, hint: null }
  }
  return { GEMINI_API_KEY: one('GEMINI_API_KEY'), UDDOKTAPAY_API_KEY: one('UDDOKTAPAY_API_KEY') }
}
