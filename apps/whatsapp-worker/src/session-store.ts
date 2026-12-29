import { decrypt, encrypt } from '@fwai/core'
import { db } from '@fwai/database'

/**
 * Login data of one number: one encrypted row per key. The account and key name are part of the
 * encryption context, so rows cannot be swapped between tenants. Nothing is written to disk.
 */
export class SessionStore {
  constructor(private organizationId: string, private accountId: string) {}
  private ctx = (key: string) => `wa:${this.organizationId}:${this.accountId}:${key}`

  async read(keys: string[]): Promise<Map<string, string>> {
    const rows = await db.whatsappSession.findMany({ where: { accountId: this.accountId, dataKey: { in: keys } } })
    return new Map(rows.map((r) => [r.dataKey, decrypt(r.ciphertext, this.ctx(r.dataKey)).toString()]))
  }
  /** All or nothing, so a crash cannot leave half of a key update behind. */
  async write(entries: [key: string, value: string | null][]) {
    if (!entries.length) return
    await db.$transaction(entries.map(([dataKey, value]) => {
      const where = { accountId_dataKey: { accountId: this.accountId, dataKey } }
      if (value === null) return db.whatsappSession.deleteMany({ where: { accountId: this.accountId, dataKey } })
      const ciphertext = new Uint8Array(encrypt(value, this.ctx(dataKey)))
      return db.whatsappSession.upsert({ where, create: { accountId: this.accountId, organizationId: this.organizationId, dataKey, ciphertext }, update: { ciphertext } })
    }))
  }
  async keys(prefix: string): Promise<string[]> {
    return (await db.whatsappSession.findMany({ where: { accountId: this.accountId, dataKey: { startsWith: prefix } }, select: { dataKey: true } })).map((r) => r.dataKey)
  }
  clear = () => db.whatsappSession.deleteMany({ where: { accountId: this.accountId } })
}
