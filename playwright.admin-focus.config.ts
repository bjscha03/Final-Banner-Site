import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser', testMatch: 'admin-focus-scroll.playwright.spec.ts',
  workers: 2, retries: 0, timeout: 45_000, expect: { timeout: 10_000 }, reporter: 'line',
  use: { baseURL: 'http://127.0.0.1:4177', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: { command: 'node scripts/issue-browser-server.mjs', url: 'http://127.0.0.1:4177', reuseExistingServer: !process.env.CI },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {} } },
    { name: 'mobile-safari', use: { ...devices['iPhone 15 Pro'], browserName: 'webkit' } },
  ],
});
