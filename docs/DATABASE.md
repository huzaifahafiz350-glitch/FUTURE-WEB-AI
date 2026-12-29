# Database

## Supabase

1. Create a project in a region near your customers, such as Singapore. Save the database password in a password manager.
2. **Connect** button → **Session pooler** (port 5432). Copy the string into both `DATABASE_URL` and `DIRECT_URL` and put in the password, URL-encoded. Add `?sslmode=require&uselibpqcompat=true` at the end, so that the connection is encrypted. In production the services refuse to start without it. If your server has IPv6 you can use the direct connection instead. Do **not** use the transaction pooler (port 6543): live updates use `LISTEN/NOTIFY`, which needs a session. The free pooler allows 15 connections in all. `DATABASE_POOL` limits each service, and the Docker setup keeps them below that.
3. **Project settings → API keys**: copy the project URL, the publishable key and the secret key into `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY`. The secret key belongs only on the server.
4. **Authentication → URL configuration**: set the Site URL to your website and add `https://your-site/auth/callback**` to the redirect URLs.
5. **Authentication → Providers → Email**: keep "Confirm email" on and set the minimum password length to 8.
6. **Authentication → SMTP**: add your own SMTP server before other people register. The built-in one is only for trying things out: it has very low limits and may only write to members of your Supabase organization.
7. Recommended: change the links in the email templates, so that mail scanners cannot use them up through a redirect:
   - Confirm signup: `{{ .SiteURL }}/auth/callback?type=signup&token_hash={{ .TokenHash }}`
   - Reset password: `{{ .SiteURL }}/auth/callback?type=recovery&token_hash={{ .TokenHash }}`

The app uses Supabase as a database and to check passwords. Browsers never talk to Supabase, and the migrations close all tables to its public Data API.

## Migrations

```bash
npm run db:migrate                      # apply waiting migrations
npx prisma migrate status               # see what is applied
npm run db:migrate:dev -- --name add_x  # development only: create one
```

Never run `prisma migrate dev` or `migrate reset` on production, because they can empty the database. Take a [backup](BACKUP.md) before each production migration.

A new table that belongs to a workspace needs `organization_id`, row security, a grant and a policy. Copy the pattern from `20261229000002_rls/migration.sql`.

## Seed and example data

`npm run db:seed` adds permissions, roles and starting plans. It never overwrites plans that you edited. `npm run db:demo` adds an example business and refuses to run in production.
