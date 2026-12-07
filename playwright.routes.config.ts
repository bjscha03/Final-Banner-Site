import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser', testMatch: 'route-import-recovery.playwright.spec.ts',
  workers: 2, retries: 0, timeout: 60_000, expect: { timeout: 15_000 }, reporter: 'line',
  use: { baseURL: 'http://127.0.0.1:4177', trace: 'retain-on-failure' },
  webServer: { command: 'node scripts/issue-browser-server.mjs', url: 'http://127.0.0.1:4177', reuseExistingServer: false },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-safari', use: { ...devices['iPhone 15 Pro'], browserName: 'webkit' } },
  ],
});
