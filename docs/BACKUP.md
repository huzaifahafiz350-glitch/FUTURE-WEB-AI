# Backup and recovery

Back up three things: the database, the `.env` file and especially `ENCRYPTION_KEY`. Keep the key apart from the database backup. A backup without it still has all chats, but every WhatsApp number must be linked again and stored provider keys entered again.

## Make a backup

Needs the PostgreSQL client tools in the same or a newer version than the server.

```bash
export DIRECT_URL='postgresql://…' BACKUP_PASSPHRASE='a long passphrase'
deployment/scripts/backup.sh /var/backups/fwai
```

The file is encrypted and checked before it counts. Files older than `BACKUP_KEEP_DAYS` (14) in that folder are deleted. Run it every night with cron and copy the files to another provider. A backup on the same server does not help when the server is lost.

Supabase keeps its own backups on paid plans. Logins (`auth` schema) are only in those, not in this file.

## Restore

```bash
export RESTORE_URL='postgresql://…new-empty-database' BACKUP_PASSPHRASE='…'
deployment/scripts/restore.sh /var/backups/fwai/fwai-20260101T000000Z.dump.enc
```

The script refuses a database that already has tables. Then point `DATABASE_URL` and `DIRECT_URL` to the new database, keep the same `ENCRYPTION_KEY` and start the services. Stop the old worker first: two databases with the same WhatsApp session disconnect each other.

**A new Supabase project** has no logins. Move the `auth` users with Supabase's own tools, so that the user ids stay the same, or people cannot open their old accounts.

## If a secret leaks

| Secret | What to do |
|---|---|
| Gemini, UddoktaPay, Supabase or SMTP key | Make a new one at the provider, save it, delete the old one |
| `EDGE_PROXY_SECRET` | New value on Cloudflare and on the API |
| `APP_SECRET` | New value and restart. Open pages must be reloaded |
| `ENCRYPTION_KEY` | Remove the WhatsApp numbers, change the key, then link them again and re-enter stored keys and webhook secrets |

Try a restore every few months.
