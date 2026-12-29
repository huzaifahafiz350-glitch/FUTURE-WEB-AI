# Installation

## Requirements

- Node.js 22.12 or newer, npm 10 or newer
- PostgreSQL 15 or newer (local or Supabase)
- For real use: a Supabase project, a Gemini key and a phone with WhatsApp

## Steps

1. `npm ci`
2. `cp .env.example .env`, then `npm run keys:generate` and paste the three keys into `.env`. The file is ignored by Git. Keep it that way: this repository is public.
3. Set `DATABASE_URL` and `DIRECT_URL`. See [DATABASE.md](DATABASE.md).
4. `npm run db:generate && npm run db:migrate && npm run db:seed`
5. `npm run dev` and open http://localhost:5173

Every setting is explained in `.env.example`. The services check them on start and stop with a readable message when one is missing.

## Test mode and real mode

Each outside service is switched on separately:

| Setting | Test value | Real value |
|---|---|---|
| `AUTH_PROVIDER` | `local` (refused in production) | `supabase` |
| `AI_PROVIDER` | `mock` | `gemini` |
| `WHATSAPP_PROVIDER` | `mock` | `baileys` |

Numbers remember how they were connected. After you change to `baileys`, remove the test numbers and connect real ones.
