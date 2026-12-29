import '@fwai/config/dotenv'
import { PrismaPg } from '@prisma/adapter-pg'
import { DEFAULT_ORG_ROLES, DEFAULT_PLANS, DEFAULT_PLATFORM_ROLES, ORG_PERMISSIONS, PLATFORM_PERMISSIONS } from '@fwai/shared'
import { Prisma, PrismaClient } from './generated/client.ts'

export * from './generated/client.ts'

const create = () => new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL, max: Number(process.env.DATABASE_POOL ?? 15) }) })

/** Platform access: bypasses tenant policies. Use tenantDb() for anything that a workspace asked for. */
export const db = create()
export type Tx = Prisma.TransactionClient

const enter = (organizationId: string) => Prisma.sql`SELECT set_config('app.org_id', ${organizationId}, true), set_config('role', 'fwai_tenant', true)`

/** Every query runs as the restricted tenant role, inside a transaction that is pinned to one organization. */
export function tenantDb(organizationId: string) {
  return db.$extends({
    name: 'tenant',
    query: {
      $allModels: {
        async $allOperations({ args, query }) {
          const [, result] = await db.$transaction([db.$queryRaw(enter(organizationId)), query(args)])
          return result
        },
      },
    },
  })
}
export type TenantDb = ReturnType<typeof tenantDb>

/** Several tenant queries in one transaction. Do not call outside services inside it. */
export const withTenant = <T>(organizationId: string, fn: (tx: Tx) => Promise<T>) =>
  db.$transaction(async (tx) => {
    await tx.$queryRaw(enter(organizationId))
    return fn(tx)
  })

/** Serialises "count, then insert" checks for one organization. */
export const lockOrg = (tx: Tx, organizationId: string, topic: string) =>
  tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${organizationId}:${topic}`}, 0))::text`

export const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'

/** Creates the four editable roles of a new workspace. */
export async function createOrgRoles(tx: Tx, organizationId: string) {
  const ids: Record<string, string> = {}
  for (const [key, def] of Object.entries(DEFAULT_ORG_ROLES)) {
    const role = await tx.role.create({
      data: {
        scope: 'ORGANIZATION', organizationId, key, name: def.name, description: def.description, locked: key === 'owner',
        permissions: { createMany: { data: def.permissions.map((permissionKey) => ({ permissionKey })) } },
      },
    })
    ids[key] = role.id
  }
  return ids as Record<keyof typeof DEFAULT_ORG_ROLES, string>
}

/** Idempotent reference data: permissions, platform roles and starting plans. Never overwrites edited plans. */
export async function seedReferenceData() {
  const rows = [
    ...Object.entries(ORG_PERMISSIONS).map(([key, [groupName, description]]) => ({ key, scope: 'ORGANIZATION' as const, groupName, description })),
    ...Object.entries(PLATFORM_PERMISSIONS).map(([key, [groupName, description]]) => ({ key, scope: 'PLATFORM' as const, groupName, description })),
  ]
  for (const row of rows) await db.permission.upsert({ where: { key: row.key }, create: row, update: row })
  for (const [key, def] of Object.entries(DEFAULT_PLATFORM_ROLES)) {
    const locked = key === 'super_admin'
    const existing = await db.role.findFirst({ where: { scope: 'PLATFORM', key } })
    if (!existing) await db.role.create({ data: { scope: 'PLATFORM', key, name: def.name, description: def.description, locked, permissions: { createMany: { data: def.permissions.map((permissionKey) => ({ permissionKey })) } } } })
    else if (locked) await db.rolePermission.createMany({ data: def.permissions.map((permissionKey) => ({ roleId: existing.id, permissionKey })), skipDuplicates: true })
  }
  // Owners always hold every workspace permission, including ones added in a later release.
  const owners = await db.role.findMany({ where: { scope: 'ORGANIZATION', key: 'owner' }, select: { id: true } })
  await db.rolePermission.createMany({ data: owners.flatMap((r) => Object.keys(ORG_PERMISSIONS).map((permissionKey) => ({ roleId: r.id, permissionKey }))), skipDuplicates: true })
  for (const [i, p] of DEFAULT_PLANS.entries()) {
    if (await db.subscriptionPlan.findUnique({ where: { key: p.key } })) continue
    await db.subscriptionPlan.create({ data: { ...p, limits: p.limits, features: p.features as Record<string, boolean>, sortOrder: i } })
  }
}
