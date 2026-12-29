import { z } from 'zod'
import { API_SCOPES, KNOWLEDGE_CATEGORIES, REPLY_LENGTHS, REPLY_TONES, TICKET_CATEGORIES, WEBHOOK_EVENTS, type ApiScope, type KnowledgeCategory } from './constants.ts'
import { isTimeZone, workingHoursSchema } from './hours.ts'
import { workflowSchema } from './workflow.ts'

const keys = <T extends string>(o: Record<T, unknown>) => Object.keys(o) as [T, ...T[]]
export const email = z.email('Enter a valid email').max(200).transform((v) => v.toLowerCase().trim())
export const password = z.string().min(10, 'Use at least 10 characters').max(128)
  .refine((v) => /\p{L}/u.test(v) && /[^\p{L}\s]/u.test(v), 'Mix letters with numbers or symbols')
export const phone = z.string().trim().regex(/^\+?[\d\s-]{8,20}$/, 'Enter a valid phone number').transform((v) => v.replace(/[\s-]/g, ''))
export const tag = z.string().trim().min(1).max(40)

export const registerSchema = z.object({
  fullName: z.string().trim().min(2, 'Enter your name').max(100), email, phone, password,
  confirmPassword: z.string(), acceptTerms: z.literal(true, 'Accept the terms to continue'),
}).refine((v) => v.password === v.confirmPassword, { path: ['confirmPassword'], message: 'The passwords do not match' })
export const loginSchema = z.object({ email, password: z.string().min(1, 'Enter your password').max(128), remember: z.boolean().default(false) })
export const resetSchema = z.object({ password, confirmPassword: z.string() }).refine((v) => v.password === v.confirmPassword, { path: ['confirmPassword'], message: 'The passwords do not match' })
export const profileSchema = z.object({ fullName: z.string().trim().min(2).max(100), phone })
export const orgSchema = z.object({ name: z.string().trim().min(2, 'Enter a workspace name').max(80), industry: z.string().trim().max(80).optional() })

export const aiSettingsSchema = z.object({
  enabled: z.boolean(), assistantName: z.string().trim().min(1).max(60), businessName: z.string().trim().max(100), businessDescription: z.string().trim().max(3000),
  language: z.enum(['auto', 'bn', 'banglish', 'en']), tone: z.enum(REPLY_TONES), replyLength: z.enum(REPLY_LENGTHS),
  systemInstructions: z.string().trim().max(4000), greetingMessage: z.string().trim().max(1000), fallbackMessage: z.string().trim().max(1000),
  handoverMessage: z.string().trim().max(1000), awayMessage: z.string().trim().max(1000),
  outsideHours: z.enum(['CONTINUE', 'AWAY_MESSAGE', 'SILENT']), pauseOnHumanReply: z.boolean(),
  timeZone: z.string().refine(isTimeZone, 'Unknown time zone'), workingHours: workingHoursSchema,
})
export const knowledgeSchema = z.object({
  category: z.enum(keys<KnowledgeCategory>(KNOWLEDGE_CATEGORIES)), title: z.string().trim().min(1, 'Add a title').max(200),
  content: z.string().trim().min(1, 'Add some content').max(10_000), enabled: z.boolean().default(true),
})
export const faqSchema = z.object({
  question: z.string().trim().min(1, 'Add a question').max(500), answer: z.string().trim().min(1, 'Add an answer').max(4000),
  keywords: z.array(z.string().trim().min(1).max(60)).max(30).default([]), category: z.string().trim().max(60).default('General'), enabled: z.boolean().default(true),
})
export const ruleSchema = z.object({ name: z.string().trim().min(1, 'Name this rule').max(100), priority: z.number().int().min(0).max(1000).default(100), graph: workflowSchema })
export const contactSchema = z.object({ name: z.string().trim().max(100).nullable(), email: z.union([email, z.literal('').transform(() => null)]).nullable(), notes: z.string().trim().max(2000).nullable(), tags: z.array(tag).max(20) }).partial()
export const apiKeySchema = z.object({ name: z.string().trim().min(1, 'Name this key').max(60), scopes: z.array(z.enum(keys<ApiScope>(API_SCOPES))).min(1, 'Choose at least one permission'), expiresInDays: z.number().int().min(1).max(730).nullable(), rateLimitPerMin: z.number().int().min(1).max(600).default(60) })
export const webhookSchema = z.object({ url: z.url('Enter a full URL').max(500), description: z.string().trim().max(200).default(''), events: z.array(z.enum(WEBHOOK_EVENTS)).min(1, 'Choose at least one event'), enabled: z.boolean().default(true) })
export const color = z.string().regex(/^#[0-9a-f]{6}$/i, 'Use a colour such as #FFD60A')
export const whiteLabelSchema = z.object({
  workspaceName: z.string().trim().max(60).nullable(), primaryColor: color.nullable(), loginHeadline: z.string().trim().max(120).nullable(), loginText: z.string().trim().max(300).nullable(),
  supportEmail: z.union([email, z.literal('').transform(() => null)]).nullable(), logoFileId: z.uuid().nullable(), faviconFileId: z.uuid().nullable(),
}).partial()
export const domainSchema = z.object({ domain: z.string().trim().toLowerCase().regex(/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/, 'Enter a domain such as app.example.com') })
export const manualPaymentSchema = z.object({
  planId: z.uuid(), periods: z.number().int().min(1).max(12).default(1), method: z.string().trim().min(2).max(40),
  reference: z.string().trim().min(4, 'Enter the transaction ID').max(100), senderNumber: z.string().trim().max(40).optional(), note: z.string().trim().max(500).optional(),
})
export const ticketSchema = z.object({ subject: z.string().trim().min(3, 'Add a subject').max(150), category: z.enum(TICKET_CATEGORIES), priority: z.enum(['LOW', 'NORMAL', 'HIGH']).default('NORMAL'), body: z.string().trim().min(5, 'Describe the problem').max(5000), fileId: z.uuid().optional() })
export const ticketReplySchema = z.object({ body: z.string().trim().min(1).max(5000), fileId: z.uuid().optional() })
const limit = z.number().int().min(-1)
export const limitsSchema = z.object({ AI_REQUESTS: limit, AI_TOKENS: limit, INCOMING_MESSAGES: limit, PROCESSED_MESSAGES: limit, WHATSAPP_CONNECTIONS: limit, TEAM_MEMBERS: limit, API_REQUESTS: limit, WEBHOOK_EVENTS: limit })
export const planSchema = z.object({
  key: z.string().regex(/^[a-z0-9-]{2,40}$/, 'Use lower-case letters, numbers and dashes'), name: z.string().trim().min(1).max(60), description: z.string().trim().max(200),
  price: z.number().min(0).max(10_000_000), currency: z.string().length(3).default('BDT'), billingDays: z.number().int().min(1).max(3660).default(30),
  limits: limitsSchema, features: z.record(z.string(), z.boolean()), active: z.boolean().default(true), public: z.boolean().default(true), sortOrder: z.number().int().default(0),
})
export const systemSettingsSchema = z.object({
  autoReplyEnabled: z.boolean(), registrationsEnabled: z.boolean(), maintenanceMode: z.boolean(), maintenanceMessage: z.string().trim().max(300),
  geminiModel: z.string().trim().max(80).regex(/^[\w.-]*$/), geminiTemperature: z.number().min(0).max(2), aiPerMinutePerWorkspace: z.number().int().min(1).max(1000),
  maxOwnedWorkspaces: z.number().int().min(1).max(100), messageRetentionDays: z.number().int().min(0).max(3650), logRetentionDays: z.number().int().min(7).max(3650),
  supportEmail: email, supportWhatsapp: z.array(z.string().trim().min(6).max(20)).max(5), paymentInstructions: z.string().trim().max(2000),
}).partial()
export const announcementSchema = z.object({ title: z.string().trim().min(1).max(120), body: z.string().trim().min(1).max(2000), level: z.enum(['INFO', 'WARNING', 'SUCCESS']).default('INFO'), active: z.boolean().default(true), endsAt: z.coerce.date().nullable().default(null) })
