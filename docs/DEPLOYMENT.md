# Production deployment

```
Browser ── Cloudflare Pages (website + /api proxy) ── HTTPS ── API ──┐
WhatsApp ───────────────────────────────── WhatsApp worker ──────────┴── Supabase PostgreSQL
```

1. [Database](DATABASE.md): Supabase project, connection strings, Auth settings.
2. [Backend](BACKEND.md): API and worker on a server that is always on.
3. [Cloudflare Pages](CLOUDFLARE.md): the website.
4. [Super Admin account](ADMIN.md), then [Gemini](GEMINI.md), [WhatsApp](WHATSAPP.md) and [payments](PAYMENTS.md).
5. [Backup](BACKUP.md): schedule it and try a restore.

## Production settings

`NODE_ENV=production`, `AUTH_PROVIDER=supabase`, `AI_PROVIDER=gemini`, `WHATSAPP_PROVIDER=baileys`, `WEB_URL=https://your-site`, `PUBLIC_API_URL=https://your-site/api`. Use new keys from `npm run keys:generate`, never the ones from development. API and worker need the same `DATABASE_URL` and `ENCRYPTION_KEY`.

## Updating

Take a backup, then on the server `git pull` and repeat the start command from [BACKEND.md](BACKEND.md). Migrations run before the new version starts. Deploy the website last.

## Go-live checklist

- [ ] `npm run typecheck`, `npm test` and `npm run build` pass
- [ ] Register, confirm the email and reset the password with a real inbox
- [ ] Two test workspaces cannot see each other's data
- [ ] A spare phone connects, stays connected after `restart worker`, and gets an answer
- [ ] Gemini answers from the knowledge base and hands over a question it cannot answer
- [ ] A small real payment or a manual payment is approved and shows an invoice
- [ ] A backup was restored into an empty database
- [ ] Alerts exist for `https://api…/ready`, the worker health and disk space
- [ ] Terms and privacy pages were read by you and, if needed, a lawyer. The texts in the app are a starting point.
- [ ] No test numbers and no example data remain

## Limits to know

- API rate limits are counted per API process. With several API processes each one counts on its own. Plan limits are counted in the database and are exact.
- A customer's own domain is verified in the app, but you attach it in Cloudflare by hand. See [CLOUDFLARE.md](CLOUDFLARE.md#customer-domains).
- Several API processes need sticky sessions for Socket.IO, or use one.
