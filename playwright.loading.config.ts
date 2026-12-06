import { defineConfig, devices } from '@playwright/test';
const baseURL = process.env.LOADING_QA_BASE_URL || 'http://127.0.0.1:4177';
export default defineConfig({
  testDir: './tests/browser', testMatch: 'checkout-loading.playwright.spec.ts',
  workers: 2, retries: 0, timeout: 90_000, expect: { timeout: 20_000 }, reporter: 'line',
  use: { baseURL, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: process.env.LOADING_QA_BASE_URL ? undefined : {
    command: 'node scripts/issue-browser-server.mjs', url: baseURL, reuseExistingServer: !process.env.CI,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-safari', use: { ...devices['iPhone 15 Pro'], browserName: 'webkit' } },
  ],
});
