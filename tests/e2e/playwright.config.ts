import { defineConfig, devices } from '@playwright/test'

/** Runs against the development stack in test mode: npm run db:demo first, then DEMO_PASSWORD=... npm run test:e2e */
export default defineConfig({
  testDir: '.', timeout: 40_000, workers: 1, forbidOnly: !!process.env.CI, reporter: 'list',
  use: { ...devices['Desktop Chrome'], baseURL: 'http://localhost:5173', viewport: { width: 1440, height: 900 }, actionTimeout: 8000 },
  webServer: { command: 'npm run dev', cwd: '../..', url: 'http://localhost:5173/api/public/config', reuseExistingServer: true, timeout: 60_000 },
})
