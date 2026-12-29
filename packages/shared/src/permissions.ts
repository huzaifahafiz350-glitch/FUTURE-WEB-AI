/** Every permission in the system. The database is seeded from this file. */
export const ORG_PERMISSIONS = {
  'overview.view': ['Workspace', 'See the overview and usage'],
  'workspace.manage': ['Workspace', 'Edit workspace details'],
  'connections.view': ['WhatsApp', 'See WhatsApp connections'],
  'connections.manage': ['WhatsApp', 'Connect, disconnect and remove numbers'],
  'inbox.view': ['Inbox', 'Read conversations'],
  'inbox.reply': ['Inbox', 'Reply, add notes, tag and resolve'],
  'inbox.assign': ['Inbox', 'Assign conversations'],
  'contacts.view': ['Contacts', 'See contacts'],
  'contacts.manage': ['Contacts', 'Edit and delete contacts'],
  'ai.view': ['AI', 'See assistant settings'],
  'ai.manage': ['AI', 'Change assistant settings'],
  'knowledge.view': ['AI', 'See the knowledge base and FAQs'],
  'knowledge.manage': ['AI', 'Edit the knowledge base and FAQs'],
  'automation.view': ['Automation', 'See automation rules'],
  'automation.manage': ['Automation', 'Build and activate rules'],
  'analytics.view': ['Analytics', 'See analytics'],
  'analytics.export': ['Analytics', 'Export analytics as CSV'],
  'team.view': ['Team', 'See team members and activity'],
  'team.manage': ['Team', 'Invite, remove and change members'],
  'roles.manage': ['Team', 'Change role permissions'],
  'api.manage': ['Developer', 'Create and revoke API keys'],
  'webhooks.manage': ['Developer', 'Manage webhooks'],
  'whitelabel.manage': ['Branding', 'Change white label settings'],
  'billing.view': ['Billing', 'See plan, payments and invoices'],
  'billing.manage': ['Billing', 'Pay and change plan'],
  'support.manage': ['Support', 'Open and reply to tickets'],
} as const

export const PLATFORM_PERMISSIONS = {
  'admin.overview': ['Platform', 'See the platform overview'],
  'admin.users.view': ['Users', 'See users and organizations'],
  'admin.users.manage': ['Users', 'Suspend, activate and edit users and organizations'],
  'admin.users.delete': ['Users', 'Delete users and organizations'],
  'admin.connections.view': ['WhatsApp', 'See connection health (never session credentials)'],
  'admin.plans.manage': ['Billing', 'Create and edit plans'],
  'admin.subscriptions.view': ['Billing', 'See subscriptions'],
  'admin.subscriptions.manage': ['Billing', 'Assign plans, extend and set custom limits'],
  'admin.payments.view': ['Billing', 'See payments and invoices'],
  'admin.payments.manage': ['Billing', 'Approve, reject and record payments'],
  'admin.monitoring.view': ['Technical', 'See AI usage, API, webhook and system health'],
  'admin.errors.view': ['Technical', 'See system error logs'],
  'admin.whitelabel.manage': ['Platform', 'Manage white label access'],
  'admin.tickets.view': ['Support', 'See support tickets'],
  'admin.tickets.manage': ['Support', 'Reply to, assign and close tickets'],
  'admin.support_access.use': ['Support', 'Open a workspace inbox read-only while its owner allows it'],
  'admin.announcements.manage': ['Platform', 'Publish announcements'],
  'admin.audit.view': ['Platform', 'See activity logs'],
  'admin.settings.manage': ['Platform', 'Change system settings and integrations'],
  'admin.roles.manage': ['Platform', 'Create admin roles and assign them'],
} as const

export type OrgPermission = keyof typeof ORG_PERMISSIONS
export type PlatformPermission = keyof typeof PLATFORM_PERMISSIONS
export type Permission = OrgPermission | PlatformPermission

const allOrg = Object.keys(ORG_PERMISSIONS) as OrgPermission[]
const allPlatform = Object.keys(PLATFORM_PERMISSIONS) as PlatformPermission[]

export const DEFAULT_ORG_ROLES = {
  owner: { name: 'Owner', description: 'Full control of the workspace', permissions: allOrg },
  admin: { name: 'Admin', description: 'Runs the workspace day to day', permissions: allOrg.filter((p) => p !== 'billing.manage' && p !== 'roles.manage') },
  agent: {
    name: 'Agent', description: 'Replies to customers',
    permissions: ['overview.view', 'connections.view', 'inbox.view', 'inbox.reply', 'contacts.view', 'contacts.manage', 'knowledge.view', 'support.manage'] as OrgPermission[],
  },
  viewer: {
    name: 'Viewer', description: 'Can look but not change anything',
    permissions: ['overview.view', 'connections.view', 'inbox.view', 'contacts.view', 'ai.view', 'knowledge.view', 'automation.view', 'analytics.view', 'team.view'] as OrgPermission[],
  },
} as const

export const DEFAULT_PLATFORM_ROLES = {
  super_admin: { name: 'Super Admin', description: 'Full control of the platform', permissions: allPlatform },
  support_admin: { name: 'Support Admin', description: 'Handles tickets', permissions: ['admin.overview', 'admin.tickets.view', 'admin.tickets.manage', 'admin.users.view', 'admin.support_access.use'] as PlatformPermission[] },
  billing_admin: { name: 'Billing Admin', description: 'Handles payments', permissions: ['admin.overview', 'admin.subscriptions.view', 'admin.payments.view', 'admin.payments.manage'] as PlatformPermission[] },
  technical_admin: { name: 'Technical Admin', description: 'Watches system health', permissions: ['admin.overview', 'admin.connections.view', 'admin.monitoring.view', 'admin.errors.view', 'admin.settings.manage'] as PlatformPermission[] },
  moderator: { name: 'Moderator', description: 'Looks after accounts', permissions: ['admin.overview', 'admin.users.view', 'admin.users.manage', 'admin.tickets.view'] as PlatformPermission[] },
} as const
