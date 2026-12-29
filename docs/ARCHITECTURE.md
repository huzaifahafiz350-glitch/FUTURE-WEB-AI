# Architecture and security

## A customer message

1. The worker receives it and saves it. A message id is stored once per number, so a repeated delivery changes nothing.
2. Usage is counted, and blocked customers and paused chats stop here.
3. Automation rules are tried first, then exact FAQ answers.
4. Otherwise the assistant gets the instructions, the relevant knowledge and the last messages. A low confidence answer, a request for a person or a missing fact hands the chat to a person.
5. The answer is put in a queue in the database and the worker sends it. The state (sent, delivered, read, failed) comes back from WhatsApp.
6. Browsers get a signal with ids only and load the change through the API.

PostgreSQL is also the queue and the message bus (`LISTEN/NOTIFY`), so there is no Redis to run.

## Tenant isolation, three layers

1. The API checks membership and permission on each request.
2. Workspace queries run as the database role `fwai_tenant` with the organization id set for that transaction. Row security hides everything else, even when a query forgets its filter.
3. That role has no rights on sessions, WhatsApp sessions and stored secrets, and it cannot approve payments or change its own plan.

## Other protections

- Session tokens are random, stored as a hash and sent in an HttpOnly, Secure cookie. Changes also need a CSRF token and an allowed origin.
- WhatsApp sessions, webhook secrets and provider keys are encrypted with AES-256-GCM.
- API keys are stored as a hash and have scopes and rate limits.
- Webhooks are signed (HMAC-SHA256) and may not reach private network addresses.
- Text from customers and from the knowledge base is given to the model as data, not as instructions.
- Plan limits are enforced on the server. The activity log cannot be edited.
- The website has a strict Content Security Policy.
