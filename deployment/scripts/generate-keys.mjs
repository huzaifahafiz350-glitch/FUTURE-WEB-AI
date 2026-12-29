import { randomBytes } from 'node:crypto'
for (const name of ['ENCRYPTION_KEY', 'APP_SECRET', 'EDGE_PROXY_SECRET']) console.log(`${name}=${randomBytes(32).toString('base64')}`)
