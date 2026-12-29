# Persistent Node.js backend

The API and the WhatsApp worker need a server that is always on. A small VPS with 2 GB of memory is a sensible start. Watch memory as you add numbers.

## One command

On a new Ubuntu 22.04 or 24.04 server (x86, 2 GB of memory, 20 GB of disk):

```bash
curl -fsSL https://raw.githubusercontent.com/huzaifahafiz350-glitch/FUTURE-WEB-AI/HEAD/deployment/scripts/install-server.sh -o install.sh && bash install.sh
```

It installs Docker, asks for the Supabase and Gemini values (they are not shown and stay on the server), makes the secret keys, and starts the website, API and worker on one HTTPS address. Without a domain it uses a free address such as `https://203-0-113-7.sslip.io`. With a domain that already points to the server: `FWAI_DOMAIN=app.example.com bash install.sh`. If the Supabase project is not in Mumbai, add for example `FWAI_REGION=ap-southeast-1`. Run it again to update.

Step by step in Bangla: [VPS-BN.md](VPS-BN.md). Tested in containers and with stand-ins for the server, not yet on a rented VPS.

## With Docker by hand

1. Point a DNS record, such as `app.example.com`, to the server and open the ports 22, 80 and 443.
2. Install Docker, then:

```bash
git clone https://github.com/huzaifahafiz350-glitch/FUTURE-WEB-AI.git && cd FUTURE-WEB-AI
cp .env.example .env && chmod 600 .env      # fill it in, with API_DOMAIN=app.example.com
docker compose --env-file .env -f deployment/docker/compose.yml up -d --build
docker compose --env-file .env -f deployment/docker/compose.yml logs -f api worker
```

This applies migrations, then starts the website, the API and the worker. Caddy gets the HTTPS certificate. In `.env`, write values without quotes for Docker.

Check: `https://app.example.com/ready` answers `{"ok":true}`.

The website works from this server. To serve it from [Cloudflare Pages](CLOUDFLARE.md) instead, set `API_ORIGIN` there to this address and `WEB_URL` here to the Pages address.

## With systemd

```bash
sudo useradd --system --home /opt/future-web-ai fwai
# put the code in /opt/future-web-ai and create .env (owner fwai, mode 600)
npm ci && npm run db:generate && npm run db:migrate && npm run db:seed && npm run build
sudo cp deployment/systemd/*.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now fwai-api fwai-whatsapp-worker
```

Put a web server with HTTPS in front and set `TRUST_PROXY=1`. With Caddy: `API_DOMAIN=app.example.com API_UPSTREAM=localhost:4000 WEB_ROOT=/opt/future-web-ai/apps/web/dist caddy run --config deployment/caddy/Caddyfile`.

## Watch it

- API: `/health` (process) and `/ready` (process and database)
- Worker: port 4100, private
- **Super Admin → System errors** lists failures of both services
- Logs are JSON lines. Tokens and passwords are left out.
