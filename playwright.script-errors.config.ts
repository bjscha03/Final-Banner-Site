import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser', testMatch: 'script-error-attribution.playwright.spec.ts',
  workers: 2, retries: 0, timeout: 45_000, expect: { timeout: 10_000 },
  reporter: [['line'], ['json', { outputFile: '/tmp/bof-script-test-results.json' }]],
  use: { serviceWorkers: 'block', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: [
    { command: 'node scripts/issue-browser-server.mjs', url: 'http://127.0.0.1:4177', reuseExistingServer: !process.env.CI },
    { command: 'node scripts/script-error-fixture-server.mjs', url: 'http://127.0.0.1:4188', reuseExistingServer: !process.env.CI },
  ],
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {} } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], browserName: 'webkit' } },
    { name: 'mobile-safari', use: { ...devices['iPhone 15 Pro'], browserName: 'webkit' } },
  ],
});
