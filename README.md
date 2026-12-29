<p><img src="apps/web/public/brand/logo-on-light.png" alt="Future Web AI" height="56"></p>

# Future Web AI

WhatsApp AI customer support for many businesses on one platform, by Futureify Ltd. Each business links its own number by QR code, adds its business information, and the assistant answers customers in Bangla, Banglish or English. When it is not sure, it hands the chat to a person.

বাংলায় শুরু করার নির্দেশনা: [docs/START-BN.md](docs/START-BN.md)

> **WhatsApp warning.** The QR connection uses WhatsApp Web through [Baileys](https://github.com/WhiskeySockets/Baileys), which is not an official WhatsApp API. WhatsApp can restrict or ban a number that is used this way. Use a separate business number. The platform has no bulk or cold messaging, and none should be added.

## What is in it

| Part | What it does |
|---|---|
| `apps/web` | React app: landing page, login, 18 workspace sections, 18 Super Admin sections |
| `apps/api` | Express REST API, Socket.IO live updates, background jobs |
| `apps/whatsapp-worker` | Separate, always-running service that holds the WhatsApp connections |
| `packages/core` | AI engine, message pipeline, automation, billing, usage limits, webhooks |
| `packages/database` | Prisma schema, migrations, row level security, tenant access |
| `packages/shared`, `config`, `ui` | Validation and permissions, environment settings, design system and logo |
| `deployment` | Docker, systemd, Caddy, build, backup and restore |
| `tests` | API and worker tests, and browser tests in `tests/e2e` |

## Start in test mode

You need Node.js 22.12 or newer and PostgreSQL 15 or newer. No account, key or phone is needed.

```bash
npm ci
cp .env.example .env
npm run keys:generate      # paste the three lines into .env
createdb fwai              # or create the database another way, and set DATABASE_URL and DIRECT_URL
npm run db:generate
npm run db:migrate
npm run db:seed
npm run db:demo            # optional example workspace; prints the logins
npm run dev                # http://localhost:5173
```

In test mode a simulated phone "scans" the QR code, the assistant answers from the knowledge base without calling Google, and confirmation links are printed in the terminal.

## Commands

| Command | Use |
|---|---|
| `npm run dev` | API, worker and web together (`dev:api`, `dev:worker`, `dev:web` for one) |
| `npm run typecheck` / `npm test` | Type check / API and worker tests |
| `npm run test:e2e` | Browser tests, see [local testing](docs/TESTING.md) |
| `npm run build` | Production build of all three apps |
| `npm run db:migrate` / `db:migrate:dev` | Apply migrations / create a new one while developing |
| `npm run db:seed` | Permissions, platform roles and starting plans. Safe to repeat |
| `npm run admin:create -- --email you@example.com` | Make a registered user a Super Admin |

## Guides

[Installation](docs/INSTALLATION.md) · [Database](docs/DATABASE.md) · [Super Admin account](docs/ADMIN.md) · [Gemini](docs/GEMINI.md) · [WhatsApp](docs/WHATSAPP.md) · [Payments and email](docs/PAYMENTS.md) · [Local testing](docs/TESTING.md) · [Production deployment](docs/DEPLOYMENT.md) · [Cloudflare Pages](docs/CLOUDFLARE.md) · [Node.js backend](docs/BACKEND.md) · [Backup and recovery](docs/BACKUP.md) · [Architecture and security](docs/ARCHITECTURE.md) · [Developer API](docs/API.md)

## Tested, and not tested yet

Tested here: the API and worker test suites against PostgreSQL, browser flows from registration to payment approval, the built services in containers, the Cloudflare proxy in Cloudflare's local runtime, and a backup with restore.

**Not tested with real accounts yet**, because no credentials were available: a real Gemini key, a real phone, a real Supabase project, a real UddoktaPay account and a real Cloudflare deployment. The code for these exists. Go through the [go-live checklist](docs/DEPLOYMENT.md#go-live-checklist) before customers use it.

**Not built:** the official WhatsApp Cloud API. The worker has one adapter interface where it fits, and choosing it today gives a clear error.
