# Cloudflare Pages

The website and a small proxy run on Pages. The proxy sends `/api` and `/socket.io` to your API, so the login cookie belongs to your own site and no secret reaches the browser. **The API and the WhatsApp worker do not run on Cloudflare.**

Publishing makes the website public. Do it when you are ready.

## From Git

**Workers & Pages → Create → Pages → Connect to Git**, then:

| Setting | Value |
|---|---|
| Root directory | `apps/web` |
| Build command | `cd ../.. && npm ci && npm run build -w @fwai/web` |
| Build output directory | `dist` |
| Environment variables | `NODE_VERSION=22`, `SKIP_DEPENDENCY_INSTALL=1` |

`API_ORIGIN` is read from `apps/web/wrangler.toml`: set it to your API address, such as `https://api.example.com`, and commit it. It is not secret. Add `EDGE_PROXY_SECRET` as an encrypted **secret** under Settings → Variables and Secrets, with the same value as on the API.

## From your computer

```bash
npm run build -w @fwai/web
cd apps/web
npx wrangler login
npx wrangler pages project create future-web-ai --production-branch main
npx wrangler pages secret put EDGE_PROXY_SECRET
npx wrangler pages deploy --branch main
```

## After the first deployment

1. Add your domain under **Custom domains**.
2. Set `WEB_URL` on the API to exactly that address and restart it. Requests from other addresses are refused.
3. Update the Site URL and redirect URLs in Supabase.
4. Open `https://your-site/api/public/config`. JSON means that the proxy works. `not_configured` means that `API_ORIGIN` or the secret is missing.

Preview deployments cannot log in, because their addresses are not allowed. That is intended.

## Customer domains

When a workspace with white label has verified its domain (**Super Admin → White label** shows it), add the domain under the Pages project's **Custom domains** and ask the customer to create the CNAME that Cloudflare shows. To automate this you would use Cloudflare for SaaS, which can cost money.
