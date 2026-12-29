# Developer API

Create a key in **API access** (plans with API access). It is shown once. Send it as `Authorization: Bearer fwai_live_…` to `https://your-site/api/v1`. Keep it on your server, never in a web page or app.

| Request | Permission |
|---|---|
| `GET /conversations` | `conversations:read` |
| `GET /conversations/:id/messages` | `messages:read` |
| `POST /conversations/:id/messages` `{ "text": "…" }` | `messages:send` |
| `GET /contacts` | `contacts:read` |
| `PATCH /contacts/:id` | `contacts:write` |
| `GET /knowledge` | `knowledge:read` |
| `POST /knowledge`, `POST /faqs` | `knowledge:write` |
| `GET /usage` | `usage:read` |

The API can only reply inside an existing conversation, within 24 hours of the customer's last message. There is no way to message people who did not write first.

Errors look like `{ "error": { "code": "missing_scope", "message": "…" } }`. On `429`, wait for the number of seconds in `Retry-After`, or, for `plan_limit`, for the next month.

## Webhooks

Add an https address in **Webhooks** and choose events: `message.received`, `message.processed`, `conversation.created`, `conversation.resolved`, `whatsapp.connected`, `whatsapp.disconnected`, `human.handover`, `subscription.updated`, `payment.approved`.

Each request has `x-fwai-event`, `x-fwai-delivery` (the same on a retry, so use it to skip repeats) and `x-fwai-signature: t=<seconds>,v1=<hex>`. Check it on the raw body:

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

export function verify(rawBody, header, secret) {
  const { t, v1 } = Object.fromEntries(header.split(',').map((p) => p.split('=')))
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest()
  const given = Buffer.from(v1 ?? '', 'hex')
  return Math.abs(Date.now() / 1000 - Number(t)) < 300 && given.length === expected.length && timingSafeEqual(given, expected)
}
```

Answer with a 2xx status within a few seconds. Failed deliveries are tried again with growing pauses.
