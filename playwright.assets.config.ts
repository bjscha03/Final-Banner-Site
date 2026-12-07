import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.ASSET_QA_BASE_URL || 'http://127.0.0.1:4178';

export default defineConfig({
  testDir: './tests/browser',
  testMatch: 'landing-icon-assets.playwright.spec.ts',
  workers: 2,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 20_000 },
  reporter: 'line',
  outputDir: process.env.ASSET_QA_BASELINE === '1' ? 'test-results/asset-baseline' : 'test-results/asset-fix',
  use: { baseURL, trace: 'retain-on-failure' },
  webServer: process.env.ASSET_QA_BASE_URL ? undefined : {
    command: 'node scripts/asset-browser-server.mjs',
    url: baseURL,
    reuseExistingServer: false,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-safari', use: { ...devices['iPhone 15 Pro'], browserName: 'webkit' } },
  ],
});
