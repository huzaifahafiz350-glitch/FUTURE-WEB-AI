import { execFileSync } from 'node:child_process'
import pg from 'pg'

/** Empties the test database and applies the real migrations. Refuses to touch a database that is not named *_test. */
export default async function setup() {
  const url = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/fwai_test'
  if (!new URL(url).pathname.endsWith('_test')) throw new Error('TEST_DATABASE_URL must point to a database whose name ends in _test')
  const c = new pg.Client({ connectionString: url })
  await c.connect()
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
  await c.end()
  const env = { ...process.env, DATABASE_URL: url, DIRECT_URL: url }
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { env, stdio: 'pipe' })
  execFileSync('npx', ['tsx', 'packages/database/src/seed.ts'], { env, stdio: 'pipe' })
}
