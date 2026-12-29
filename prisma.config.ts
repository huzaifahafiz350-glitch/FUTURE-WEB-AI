import 'dotenv/config'
import { defineConfig } from 'prisma/config'

// Migrations need a direct (non-pooled) connection. On Supabase that is the port 5432 URL.
export default defineConfig({
  schema: 'packages/database/prisma/schema.prisma',
  migrations: { path: 'packages/database/prisma/migrations', seed: 'tsx packages/database/src/seed.ts' },
  datasource: { url: process.env.DIRECT_URL || process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/fwai' },
})
