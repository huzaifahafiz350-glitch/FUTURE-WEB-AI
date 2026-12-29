# Persistent Node.js backend

The API and the WhatsApp worker need a server that is always on. A small VPS with 2 GB of memory is a sensible start. Watch memory as you add numbers.

## With Docker

1. Point a DNS record, such as `api.example.com`, to the server. If it goes through Cloudflare, use SSL mode "Full (strict)".
2. Open only the ports 22, 80 and 443.
3. Install Docker, then:

```bash
git clone https://github.com/huzaifahafiz350-glitch/FUTURE-WEB-AI.git && cd FUTURE-WEB-AI
cp .env.example .env && chmod 600 .env      # fill it in, with API_DOMAIN=api.example.com
docker compose --env-file .env -f deployment/docker/compose.yml up -d --build
docker compose --env-file .env -f deployment/docker/compose.yml logs -f api worker
```

This applies migrations, then starts the API, the worker and Caddy, which gets the HTTPS certificate. In `.env`, write values without quotes for Docker.

Check: `https://api.example.com/ready` answers `{"ok":true}`.

## With systemd

```bash
sudo useradd --system --home /opt/future-web-ai fwai
# put the code in /opt/future-web-ai and create .env (owner fwai, mode 600)
npm ci && npm run db:generate && npm run db:migrate && npm run db:seed && npm run build
sudo cp deployment/systemd/*.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now fwai-api fwai-whatsapp-worker
```

Put a web server with HTTPS in front and set `TRUST_PROXY=1`. With Caddy: `API_DOMAIN=api.example.com API_UPSTREAM=localhost:4000 caddy run --config deployment/caddy/Caddyfile`.

## Watch it

- API: `/health` (process) and `/ready` (process and database)
- Worker: port 4100, private
- **Super Admin → System errors** lists failures of both services
- Logs are JSON lines. Tokens and passwords are left out.
