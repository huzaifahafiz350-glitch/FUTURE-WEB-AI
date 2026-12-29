import 'dotenv/config'
import { db, seedReferenceData } from './index.ts'

await seedReferenceData()
console.log('Seeded permissions, platform roles and plans.')
await db.$disconnect()
