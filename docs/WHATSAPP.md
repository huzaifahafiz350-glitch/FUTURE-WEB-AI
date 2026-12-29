# WhatsApp

## Risk

Linking by QR code uses the unofficial WhatsApp Web protocol. WhatsApp may log out, limit or ban the number, and its changes can break the connection. Use a separate number, answer only people who write to you, and do not send bulk messages. The app shows this warning before each connection and asks the user to accept it.

## Connect a number

1. Set `WHATSAPP_PROVIDER=baileys` for the API and the worker, and restart both.
2. **WhatsApp connections → Connect a number**, give it a name and accept the warning.
3. On the phone: WhatsApp → **Linked devices → Link a device**, and scan the code. A new code appears when the old one ends.
4. Send a message from another phone and watch the inbox.

The phone must come online now and then, or WhatsApp unlinks the device.

## How the worker behaves

- It is a process of its own. Restarting the website or the API does not disconnect numbers.
- Sessions are stored encrypted in the database, so a restart does not need a new scan.
- After a lost connection it tries again with growing pauses. After a logout on the phone it asks for a new scan.
- Each number belongs to one worker at a time. You can start several workers. `WORKER_MAX_ACCOUNTS` limits each one. Measure memory with real traffic before raising it.
- `GET http://worker:4100` answers with the health and the number of open connections. Keep this port private.

It needs a server that is always on. Free hosting that sleeps, and serverless functions such as Cloudflare Workers or Pages, cannot hold these connections. No hosting provider can promise that WhatsApp itself stays connected.

## Official Cloud API

Not built yet. To add it, write a class for the interface in `apps/whatsapp-worker/src/adapter.ts` and return it in `supervisor.ts`. The inbox, AI, automation and limits stay the same.
