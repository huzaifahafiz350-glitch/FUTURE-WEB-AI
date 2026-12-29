export const BRAND = {
  name: 'Future Web AI',
  company: 'Futureify Ltd.',
  whatsapp: ['01921662286', '01601007621'],
  email: 'huzaifahafiz350@gmail.com',
} as const

export const WEBHOOK_EVENTS = [
  'message.received', 'message.processed', 'conversation.created', 'conversation.resolved',
  'whatsapp.connected', 'whatsapp.disconnected', 'human.handover', 'subscription.updated', 'payment.approved',
] as const
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number]

export const API_SCOPES = {
  'conversations:read': 'List conversations',
  'messages:read': 'Read messages in a conversation',
  'messages:send': 'Reply inside an existing conversation',
  'contacts:read': 'List contacts',
  'contacts:write': 'Edit contacts',
  'knowledge:read': 'Read knowledge entries and FAQs',
  'knowledge:write': 'Add knowledge entries and FAQs',
  'usage:read': 'Read usage and limits',
} as const
export type ApiScope = keyof typeof API_SCOPES

export const KNOWLEDGE_CATEGORIES = {
  business: 'Business details', services: 'Services', products: 'Products', prices: 'Prices', packages: 'Packages',
  delivery: 'Delivery rules', payment: 'Payment policies', refund: 'Refund policies', support: 'Support rules',
  faq: 'FAQs', custom: 'Custom instructions',
} as const
export type KnowledgeCategory = keyof typeof KNOWLEDGE_CATEGORIES

/** Counted per calendar month (UTC). */
export const COUNTER_METRICS = ['AI_REQUESTS', 'AI_TOKENS', 'INCOMING_MESSAGES', 'PROCESSED_MESSAGES', 'API_REQUESTS', 'WEBHOOK_EVENTS'] as const
/** Counted live from the tables. */
export const COUNT_METRICS = ['WHATSAPP_CONNECTIONS', 'TEAM_MEMBERS'] as const
export type CounterMetric = (typeof COUNTER_METRICS)[number]
export type Metric = CounterMetric | (typeof COUNT_METRICS)[number]
export const METRIC_LABELS: Record<Metric, string> = {
  AI_REQUESTS: 'AI requests', AI_TOKENS: 'AI tokens', INCOMING_MESSAGES: 'Incoming messages', PROCESSED_MESSAGES: 'Processed messages',
  WHATSAPP_CONNECTIONS: 'WhatsApp connections', TEAM_MEMBERS: 'Team members', API_REQUESTS: 'API requests', WEBHOOK_EVENTS: 'Webhook events',
}
/** -1 means unlimited. */
export type Limits = Record<Metric, number>

export const FEATURES = {
  faq: 'FAQ manager', history: 'Conversation history', automation: 'Automation builder', analytics: 'Analytics',
  advancedAnalytics: 'Advanced analytics and CSV export', team: 'Team features', advancedAi: 'Custom AI instructions',
  api: 'API access', webhooks: 'Webhooks', whiteLabel: 'White label', prioritySupport: 'Priority support',
} as const
export type Feature = keyof typeof FEATURES
export type Features = Partial<Record<Feature, boolean>>

type PlanSeed = { key: string; name: string; description: string; price: number; limits: Limits; features: Features }
const L = (c: number, team: number, ai: number, tok: number, msg: number, api: number, hook: number): Limits => ({
  WHATSAPP_CONNECTIONS: c, TEAM_MEMBERS: team, AI_REQUESTS: ai, AI_TOKENS: tok, INCOMING_MESSAGES: msg, PROCESSED_MESSAGES: msg, API_REQUESTS: api, WEBHOOK_EVENTS: hook,
})
/** Starting values only. A Super Admin edits the live plans in the panel. */
export const DEFAULT_PLANS: PlanSeed[] = [
  { key: 'free', name: 'Free', description: 'Try the assistant on one number', price: 0, limits: L(1, 1, 100, 200_000, 1_000, 0, 0), features: {} },
  { key: 'starter', name: 'Starter', description: 'For one busy number', price: 990, limits: L(1, 2, 1_500, 3_000_000, 10_000, 0, 0), features: { faq: true, history: true, automation: true } },
  { key: 'business', name: 'Business', description: 'For a team that shares an inbox', price: 2490, limits: L(2, 8, 6_000, 12_000_000, 40_000, 0, 0), features: { faq: true, history: true, automation: true, advancedAi: true, analytics: true, team: true } },
  { key: 'premium', name: 'Premium', description: 'For agencies and integrations', price: 5990, limits: L(5, 25, 20_000, 40_000_000, 150_000, 100_000, 100_000), features: { faq: true, history: true, automation: true, advancedAi: true, analytics: true, advancedAnalytics: true, team: true, api: true, webhooks: true, whiteLabel: true, prioritySupport: true } },
]

export const TICKET_CATEGORIES = ['WhatsApp connection', 'AI assistant', 'Billing', 'API and webhooks', 'Account', 'Other'] as const
export const REPLY_TONES = ['friendly', 'professional', 'formal', 'casual'] as const
export const REPLY_LENGTHS = ['short', 'medium', 'detailed'] as const
export const LANGUAGES = { auto: 'Automatic', bn: 'Bengali', banglish: 'Banglish', en: 'English' } as const

export type SystemSettings = {
  autoReplyEnabled: boolean
  registrationsEnabled: boolean
  maintenanceMode: boolean
  maintenanceMessage: string
  geminiModel: string
  geminiTemperature: number
  aiPerMinutePerWorkspace: number
  maxOwnedWorkspaces: number
  messageRetentionDays: number
  logRetentionDays: number
  supportEmail: string
  supportWhatsapp: string[]
  paymentInstructions: string
}
export const DEFAULT_SYSTEM_SETTINGS: SystemSettings = {
  autoReplyEnabled: true, registrationsEnabled: true, maintenanceMode: false,
  maintenanceMessage: 'We are doing some maintenance. Please come back soon.',
  geminiModel: '', geminiTemperature: 0.2, aiPerMinutePerWorkspace: 20, maxOwnedWorkspaces: 3,
  messageRetentionDays: 0, logRetentionDays: 90, supportEmail: BRAND.email, supportWhatsapp: [...BRAND.whatsapp],
  paymentInstructions: '',
}
