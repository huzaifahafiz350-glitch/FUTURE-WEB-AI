# Super Admin account

Nobody can become a Super Admin through registration or any web form.

1. Register on the website and confirm your email.
2. On the server, run one of these:

```bash
# Docker
docker compose --env-file .env -f deployment/docker/compose.yml run --rm migrate npm run admin:create -- --email you@example.com
# Without Docker, in the project folder
npm run admin:create -- --email you@example.com
```

3. Reload the page and open `/admin`.

After that, a Super Admin can give other people platform roles under **Admin roles**. Each role has its own permissions. Staff cannot read customer chats unless that workspace allows support access for a limited time, and each opening is written to the activity log.
