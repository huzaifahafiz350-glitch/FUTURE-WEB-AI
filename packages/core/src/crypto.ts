import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { env } from '@fwai/config'

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>
const key = () => Buffer.from(env.ENCRYPTION_KEY, 'base64')

/**
 * AES-256-GCM. Layout: version (1) | iv (12) | tag (16) | ciphertext.
 * `context` is authenticated, so a value copied into another tenant's row does not decrypt.
 */
export function encrypt(plain: string | Uint8Array, context: string): Buffer {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(), iv).setAAD(Buffer.from(context))
  const body = Buffer.concat([cipher.update(typeof plain === 'string' ? Buffer.from(plain) : plain), cipher.final()])
  return Buffer.concat([Buffer.of(1), iv, cipher.getAuthTag(), body])
}
export function decrypt(data: Uint8Array, context: string): Buffer {
  const buf = Buffer.from(data)
  if (buf[0] !== 1) throw new Error('Unknown encryption version')
  const d = createDecipheriv('aes-256-gcm', key(), buf.subarray(1, 13)).setAAD(Buffer.from(context)).setAuthTag(buf.subarray(13, 29))
  return Buffer.concat([d.update(buf.subarray(29)), d.final()])
}
export const encryptText = (s: string, context: string) => encrypt(s, context).toString('base64')
export const decryptText = (s: string, context: string) => decrypt(Buffer.from(s, 'base64'), context).toString()

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
export const hmac = (secret: string, s: string) => createHmac('sha256', secret).update(s).digest('hex')
export const newToken = (bytes = 32) => randomBytes(bytes).toString('base64url')
export function safeEqual(a: string, b: string) {
  const x = Buffer.from(sha256(a)), y = Buffer.from(sha256(b))
  return timingSafeEqual(x, y)
}
export async function hashPassword(pw: string) {
  const salt = randomBytes(16)
  return `${salt.toString('base64')}:${(await scryptAsync(pw, salt, 64)).toString('base64')}`
}
export async function verifyPassword(pw: string, stored: string) {
  const [salt, hash] = stored.split(':')
  const want = Buffer.from(hash ?? '', 'base64')
  const got = await scryptAsync(pw, Buffer.from(salt ?? '', 'base64'), 64)
  return want.length === got.length && timingSafeEqual(want, got)
}
