/**
 * Fills a development database with example data, so that every screen has something to show.
 * All people and messages are made up. Refuses to run outside development.
 */
import { randomBytes } from 'node:crypto'
import { env } from '@fwai/config'
import { activatePlan, newExternalId } from '@fwai/core'
import { db, seedReferenceData } from '@fwai/database'
import { authProvider } from '../auth-provider.ts'
import { createWorkspace } from '../routes/workspace.ts'

if (env.NODE_ENV !== 'development' || env.AUTH_PROVIDER !== 'local') {
  console.error('Example data is only for development with AUTH_PROVIDER=local.')
  process.exit(1)
}
if (await db.user.findUnique({ where: { email: 'owner@demo.test' } })) {
  console.error('The example data already exists.')
  process.exit(1)
}
await seedReferenceData()
const password = process.env.DEMO_PASSWORD ?? `Demo-${randomBytes(6).toString('hex')}`
const ago = (days: number, minutes = 0) => new Date(Date.now() - days * 86_400_000 - minutes * 60_000)
async function person(email: string, fullName: string, platformRole?: string) {
  const { id } = await authProvider.signUp(email, password)
  const role = platformRole && (await db.role.findFirstOrThrow({ where: { scope: 'PLATFORM', key: platformRole } }))
  await db.user.create({ data: { id, email, status: 'ACTIVE', emailVerifiedAt: new Date(), profile: { create: { fullName, phone: '+8801700000000' } }, ...(role && { platformRoleId: role.id }) } })
  return id
}
const owner = await person('owner@demo.test', 'Demo Owner'), agent = await person('agent@demo.test', 'Demo Agent')
await person('admin@demo.test', 'Demo Admin', 'super_admin')

const org = await createWorkspace(owner, 'Demo Owner', { name: 'Demo Fashion', industry: 'Clothing' }), organizationId = org.id
const premium = await db.subscriptionPlan.findUniqueOrThrow({ where: { key: 'premium' } })
await db.$transaction((tx) => activatePlan(tx, organizationId, premium.id))
const agentRole = await db.role.findFirstOrThrow({ where: { organizationId, key: 'agent' } })
await db.organizationMember.create({ data: { organizationId, userId: agent, roleId: agentRole.id } })
await db.aiSettings.update({ where: { organizationId }, data: { businessName: 'Demo Fashion', businessDescription: 'An example clothing shop in Dhaka that sells panjabi and shirts online.' } })
await db.knowledgeEntry.createMany({ data: [
  { category: 'delivery', title: 'Delivery charge', content: 'Inside Dhaka 60 taka, 1 to 2 days. Outside Dhaka 120 taka, 2 to 3 days. ঢাকার ভেতরে ডেলিভারি চার্জ ৬০ টাকা, বাইরে ১২০ টাকা।' },
  { category: 'prices', title: 'Cotton panjabi', content: 'Cotton panjabi price 1450 taka. Sizes M, L, XL. কটন পাঞ্জাবির দাম ১৪৫০ টাকা।' },
  { category: 'payment', title: 'Payment methods', content: 'Cash on delivery, bKash and Nagad. ক্যাশ অন ডেলিভারি, বিকাশ ও নগদ।' },
  { category: 'refund', title: 'Exchange', content: 'Exchange within 3 days if the product is unused.' },
].map((k) => ({ ...k, organizationId, updatedById: owner })) })
await db.faqEntry.createMany({ data: [
  { question: 'ডেলিভারি চার্জ কত?', answer: 'ঢাকার ভেতরে ৬০ টাকা, ঢাকার বাইরে ১২০ টাকা।', keywords: ['ডেলিভারি চার্জ', 'delivery charge'], category: 'Delivery' },
  { question: 'Where is your shop?', answer: 'We sell online and deliver all over Bangladesh.', keywords: ['shop location', 'address'], category: 'General' },
].map((f) => ({ ...f, organizationId })) })
await db.automationRule.create({ data: { organizationId, name: 'Order help after hours', priority: 10, enabled: true, graph: {
  nodes: [
    { id: 'a', type: 'trigger.keyword', position: { x: 0, y: 100 }, data: { keywords: ['order', 'অর্ডার'], match: 'contains' } }, { id: 'b', type: 'condition.business_hours', position: { x: 300, y: 100 }, data: {} },
    { id: 'c', type: 'action.handover', position: { x: 620, y: 0 }, data: {} }, { id: 'd', type: 'action.send_message', position: { x: 620, y: 200 }, data: { text: 'আমরা এখন বন্ধ আছি। খোলার পর কথা বলব।' } },
  ], edges: [{ id: '1', source: 'a', target: 'b', sourceHandle: 'out' }, { id: '2', source: 'b', target: 'c', sourceHandle: 'true' }, { id: '3', source: 'b', target: 'd', sourceHandle: 'false' }] } } })

const account = await db.whatsappAccount.create({ data: { organizationId, label: 'Shop number', provider: 'MOCK', desired: 'CONNECTED', status: 'CONNECTING' } })
const names = ['Test Customer 1', 'Test Customer 2', 'Test Customer 3', 'Test Customer 4', 'Test Customer 5', 'Test Customer 6', 'Test Customer 7', 'Test Customer 8']
const talk: [string, string, 'AI' | 'FAQ' | 'HUMAN'][] = [
  ['ডেলিভারি চার্জ কত?', 'ঢাকার ভেতরে ৬০ টাকা, ঢাকার বাইরে ১২০ টাকা।', 'FAQ'], ['panjabi er dam koto?', 'Cotton panjabi er dam 1450 taka.', 'AI'],
  ['bKash e payment kora jabe?', 'Ji, bKash, Nagad ar cash on delivery te payment kora jabe.', 'AI'], ['Can I exchange the size?', 'Yes, within 3 days if it is unused.', 'AI'],
  ['XL size ache?', 'Ji, M, L ar XL size ache.', 'AI'], ['আমার পার্সেল কোথায়?', 'আপনার পার্সেলটি আজ কুরিয়ারে দেওয়া হয়েছে।', 'HUMAN'],
]
for (const [i, name] of names.entries()) {
  const phone = `88017000000${10 + i}`, waId = `${phone}@s.whatsapp.net`, start = (i * 5) % 13, waiting = i === 0
  const contact = await db.contact.create({ data: { organizationId, waId, phone, pushName: name, language: i % 2 ? 'banglish' : 'bn', createdAt: ago(start + 1) } })
  const conv = await db.conversation.create({ data: { organizationId, accountId: account.id, contactId: contact.id, replyTo: waId, createdAt: ago(start + 1) } })
  let last = { at: ago(start), text: '' }
  for (let d = start; d >= 0; d--) for (let k = 0; k < 1 + ((d * 7 + i * 3) % 4); k++) {
    const [q, a, source] = talk[(d + i + k) % talk.length]!, at = ago(d, 20 + i * 11 + k * 45), wait = source === 'HUMAN' ? 240_000 : 2_500, base = { organizationId, accountId: account.id, conversationId: conv.id }
    await db.message.createMany({ data: [
      { ...base, externalId: newExternalId(), direction: 'IN', source: 'CUSTOMER', body: q, status: 'PROCESSED', createdAt: at },
      { ...base, externalId: newExternalId(), direction: 'OUT', source, body: a, status: 'READ', sentById: source === 'HUMAN' ? agent : null, responseMs: wait, createdAt: new Date(+at + wait) },
    ] })
    if (+at > +last.at || !last.text) last = { at, text: a }
  }
  if (waiting) { last = { at: ago(0, 3), text: 'আমি পেমেন্ট করেছি, পেয়েছেন?' }; await db.message.create({ data: { organizationId, accountId: account.id, conversationId: conv.id, externalId: newExternalId(), direction: 'IN', source: 'CUSTOMER', body: last.text, status: 'PROCESSED', createdAt: last.at } }) }
  await db.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: last.at, lastMessagePreview: last.text, lastIncomingAt: last.at, ...(waiting && { status: 'PENDING', aiPaused: true, unreadCount: 1, handoverAt: last.at, handoverReason: 'The answer is not in the knowledge base' }), ...(i > 5 && { status: 'RESOLVED', resolvedAt: last.at }), ...(i % 3 === 1 && { assignedToId: agent, tags: ['order'] }) } })
}
console.log(`\nExample accounts: owner@demo.test, agent@demo.test and admin@demo.test\nPassword: ${password}\nStart the worker, open the number "Shop number" and simulate the scan to connect it.\n`)
await db.$disconnect()
process.exit(0)
