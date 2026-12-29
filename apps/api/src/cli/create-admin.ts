/** Makes a registered user a Super Admin. Needs shell access to the server: there is no way to do this over the web. */
import { audit } from '@fwai/core'
import { db, seedReferenceData } from '@fwai/database'

const email = process.argv[process.argv.indexOf('--email') + 1]?.toLowerCase()
if (!process.argv.includes('--email') || !email?.includes('@')) {
  console.error('Usage: npm run admin:create -- --email you@example.com')
  process.exit(1)
}
await seedReferenceData()
const user = await db.user.findUnique({ where: { email } })
if (!user?.emailVerifiedAt) {
  console.error(`${email} has no confirmed account. Register in the app and confirm the email first, then run this again.`)
  process.exit(1)
}
const role = await db.role.findFirstOrThrow({ where: { scope: 'PLATFORM', key: 'super_admin' } })
await db.user.update({ where: { id: user.id }, data: { platformRoleId: role.id } })
await audit({ actorName: 'command line', action: 'admin.super_admin_created', targetType: 'user', targetId: user.id })
console.log(`${email} is now a Super Admin. Log in and open /admin.`)
await db.$disconnect()
