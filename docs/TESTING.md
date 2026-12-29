# Local testing

## API and worker tests

```bash
createdb fwai_test
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/fwai_test npm test
npx vitest run tests/tenancy.test.ts    # one file
```

The database name must end in `_test`, because the tests empty it. They cover registration and login, tenant isolation, connections, saving messages, AI answers, human handoff, knowledge, automation, plans, usage limits, admin permissions, API authorization, webhooks and payment status.

## Browser tests

```bash
npm run db:demo                                  # prints the example password
npx playwright install chromium                  # once
DEMO_PASSWORD=the-password npm run test:e2e
```

They run in test mode on the development database and add example data to it. Never point them at production.

## Try it by hand

1. Register at http://localhost:5173/register. The confirmation link appears in the terminal.
2. Connect a number and press **Simulate the scan**.
3. Add your delivery charge to the knowledge base.
4. **WhatsApp connections → Send a test message**, then watch the inbox.

## Before going live

Test with the real services on a separate Supabase project and a spare number.
