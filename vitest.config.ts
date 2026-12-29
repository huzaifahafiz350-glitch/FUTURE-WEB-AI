import { defineConfig } from 'vitest/config'

const url = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/fwai_test'
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: 'tests/setup.ts',
    // The files share one database and some of them change platform settings.
    fileParallelism: false,
    testTimeout: 20_000,
    env: {
      NODE_ENV: 'test', DATABASE_URL: url, DIRECT_URL: url, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'), APP_SECRET: 'test-secret-test-secret-test-secret',
      AUTH_PROVIDER: 'local', AI_PROVIDER: 'mock', WHATSAPP_PROVIDER: 'mock', WEBHOOK_ALLOW_PRIVATE: 'true', LOG_LEVEL: 'silent',
      WEB_URL: 'http://localhost:5173', UDDOKTAPAY_BASE_URL: 'http://127.0.0.1:4599', UDDOKTAPAY_API_KEY: 'gateway-test-key', GEMINI_API_KEY: '', SMTP_URL: '', CORS_ORIGINS: '', TRUST_PROXY: '0', EDGE_PROXY_SECRET: 'edge-secret',
    },
  },
})
