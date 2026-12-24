import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { createHash, randomUUID } from 'node:crypto';
import { truncate, unlink, writeFile } from 'node:fs/promises';

const path = '/google-ads-banner?product=banner&gclid=issue-regression';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('botf_internal_traffic_device', '1');
    sessionStorage.setItem('preview_access_granted', 'true');
  });
  await page.route('**/.netlify/functions/**', route => route.request().url().endsWith('/upload-file') ? route.continue() : route.fulfill({
    contentType: 'application/json', body: JSON.stringify({ success: true, enabled: false, cartData: [] }),
  }));
});

test('a transient module failure recovers an unmanaged route exactly once and preserves browser storage', async ({ page, context, baseURL }) => {
  const id = randomUUID();
  await context.addCookies([{ name: 'bof_issue_qa_case', value: id, url: baseURL! }]);
  await page.request.get(`/__issue_qa/failure/${id}?mode=transient&asset=Terms`);
  const failedAssets: string[] = [];
  page.on('response', response => { if (response.status() === 503 && response.url().includes('/assets/Terms-')) failedAssets.push(response.url()); });
  const navigations: string[] = [];
  page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push(request.url()); });
  await page.addInitScript(() => {
    if (!new URL(location.href).searchParams.has('_botf_refresh')) sessionStorage.setItem('qa-design-marker', 'keep-my-design');
  });
  await page.goto('/terms?source=issue-regression', { waitUntil: 'commit' });
  await expect(page.getByRole('heading', { name: 'Terms and Conditions', exact: true })).toBeVisible();
  expect(failedAssets).toHaveLength(1);
  expect(navigations.filter(url => url.includes('_botf_refresh='))).toHaveLength(1);
  expect(new URL(page.url()).searchParams.get('source')).toBe('issue-regression');
  expect(await page.evaluate(() => sessionStorage.getItem('qa-design-marker'))).toBe('keep-my-design');
  await expect(page.getByRole('button', { name: 'Reload page', exact: true })).toHaveCount(0);
});

test('a persistent module failure stops after one recovery and offers a working manual retry', async ({ page, context, baseURL }) => {
  const id = randomUUID();
  await context.addCookies([{ name: 'bof_issue_qa_case', value: id, url: baseURL! }]);
  await page.request.get(`/__issue_qa/failure/${id}?mode=persistent&asset=Terms`);
  const navigations: string[] = [];
  page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push(request.url()); });
  await page.goto('/terms?source=issue-regression', { waitUntil: 'commit' });
  await expect(page).toHaveURL(/_botf_refresh=/);
  await expect(page.getByRole('button', { name: 'Reload page', exact: true })).toBeVisible();
  expect(navigations.filter(url => url.includes('_botf_refresh='))).toHaveLength(1);
  await page.request.get(`/__issue_qa/failure/${id}?mode=off&asset=Terms`);
  await page.getByRole('button', { name: 'Reload page', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Terms and Conditions', exact: true })).toBeVisible();
});

async function homepageFailure(page: Page, baseURL: string, asset: string, mode: 'transient' | 'persistent') {
  const id = randomUUID();
  await page.context().addCookies([{ name: 'bof_issue_qa_case', value: id, url: baseURL }]);
  const setMode = (value: string) => page.request.get(`/__issue_qa/failure/${id}?mode=${value}&asset=${asset}`);
  await setMode(mode);
  const documents: string[] = [];
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
  });
  return {
    documents,
    status: async () => (await page.request.get(`/__issue_qa/status/${id}`)).json(),
    restore: () => setMode('off'),
  };
}

for (const asset of ['Index', 'productLandingData']) {
  test(`homepage waits for worker control and recovers a transient ${asset} module failure`, async ({ page, baseURL }) => {
    const failure = await homepageFailure(page, baseURL!, asset, 'transient');
    // The local build has no deploy URL. Hold the head script's readiness
    // signal until the real worker claims this fresh browser context.
    await page.addInitScript(() => {
      window.__botfAssetRetryReady = new Promise(resolve => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
      });
    });
    await page.goto('/?source=home-recovery', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Loading...', { exact: true })).toBeVisible();
    expect(await failure.status()).toMatchObject({ hits: 0, failed: 0 });
    await page.evaluate(async () => { await navigator.serviceWorker.register('/bof-asset-retry.js'); });
    await expect(page.locator('[data-homepage-hero] h1')).toBeVisible();
    expect(await failure.status()).toMatchObject({ hits: 2, failed: 1 });
    expect(failure.documents).toHaveLength(1);
  });

  test(`homepage recovers a transient ${asset} module failure without a worker`, async ({ page, baseURL }) => {
    const failure = await homepageFailure(page, baseURL!, asset, 'transient');
    await page.goto('/?source=home-recovery', { waitUntil: 'commit' });
    await expect(page.locator('[data-homepage-hero] h1')).toBeVisible();
    const status = await failure.status();
    expect(status.failed).toBe(1);
    expect(status.hits).toBeGreaterThan(1);
    // A browser that retains the rejected import needs one fresh document.
    expect(failure.documents.length).toBeLessThanOrEqual(2);
    if (failure.documents.length === 2) expect(failure.documents[1]).toContain('_botf_refresh=');
    expect(new URL(page.url()).searchParams.get('source')).toBe('home-recovery');
  });

  test(`persistent homepage ${asset} module failure stays local until explicit retry`, async ({ page, baseURL }) => {
    const failure = await homepageFailure(page, baseURL!, asset, 'persistent');
    await page.goto('/?source=home-recovery', { waitUntil: 'commit' });
    await expect(page.getByRole('heading', { name: 'We couldn’t load the homepage' })).toBeVisible();
    await expect(page.locator('[data-site-header]')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Back to home', exact: true })).toHaveCount(0);
    expect(failure.documents).toHaveLength(1);
    expect(await page.evaluate(() => sessionStorage.getItem('botf_chunk_recovery_at'))).toBeNull();
    await failure.restore();
    await page.getByRole('button', { name: 'Reload page and try again' }).click();
    await expect(page.locator('[data-homepage-hero] h1')).toBeVisible();
    expect(failure.documents).toHaveLength(2);
    expect(new URL(page.url()).searchParams.get('source')).toBe('home-recovery');
  });
}

test('an oversized PNG offers a fresh picker and never retries a previous banner', async ({ page }, testInfo) => {
  const uploads: string[] = [];
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (/\/(upload-file|cloudinary-upload-signature|artwork-original-upload)$/.test(pathname)) uploads.push(pathname);
  });
  // A sparse file gives the native chooser the reported byte count without allocating a 336 MiB image.
  const oversized = testInfo.outputPath('oversized.png');
  await writeFile(oversized, Buffer.from('89504e470d0a1a0a', 'hex'));
  try {
    await truncate(oversized, 352_158_818);
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    await page.getByLabel(/^Upload (?:your )?artwork$/i).first().setInputFiles(oversized);
    const dialog = page.getByRole('dialog', { name: 'This file is too large' });
    await expect(dialog).toContainText('336 MB');
    await expect(dialog).toContainText('300 MB');
    await expect(dialog.getByRole('link')).toHaveAttribute('href', /^mailto:support@bannersonthefly\.com\?/);
    expect(uploads).toHaveLength(0);

    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), dialog.getByLabel('Choose a smaller file').click()]);
    const artwork = await sharp({ create: { width: 1200, height: 600, channels: 4, background: '#18448d' } }).webp().toBuffer();
    const name = `recovered-${randomUUID()}.webp`;
    await page.route('https://res.cloudinary.com/issue-regression/**', route => route.fulfill({ contentType: 'image/webp', headers: { 'access-control-allow-origin': '*' }, body: artwork }));
    await chooser.setFiles({ name, mimeType: 'image/webp', buffer: artwork });
    await expect(dialog).toHaveCount(0);
    const replace = page.getByLabel('Replace uploaded artwork');
    await expect(replace).toBeEnabled();
    await replace.setInputFiles(oversized);
    await expect(dialog).toContainText('Your previous artwork is still selected.');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /Retry upload/i })).toHaveCount(0);
    expect(uploads).toHaveLength(1);
  } finally {
    await unlink(oversized);
  }
});

test('WebP goes through the banner uploader unchanged and displays a usable preview', async ({ page }) => {
  const artwork = await sharp({ create: { width: 1200, height: 600, channels: 4, background: '#f97316' } }).webp({ lossless: true }).toBuffer();
  const name = `webp-regression-${randomUUID()}.webp`;
  await page.route('https://res.cloudinary.com/issue-regression/**', route => route.fulfill({ contentType: 'image/webp', headers: { 'access-control-allow-origin': '*' }, body: artwork }));
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  const picker = page.getByLabel(/^Upload (?:your )?artwork$/i).first();
  await expect(picker).toBeVisible();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), picker.click()]);
  await chooser.setFiles({ name, mimeType: 'image/webp', buffer: artwork });
  await expect.poll(async () => (await page.request.get(`/__issue_qa/upload/${name}`)).json()).toEqual({
    name, mimeType: 'image/webp', bytes: artwork.length, sha256: createHash('sha256').update(artwork).digest('hex'), count: 1,
  });
  await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel('Replace uploaded artwork')).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Retry upload', exact: true })).toHaveCount(0);
  await expect(page.getByAltText('Uploaded artwork preview').first()).toBeVisible();
});

for (const product of ['banner', 'yard-signs']) {
  test(`${product} native chooser allows the advertised WebP format`, async ({ page }) => {
    await page.goto(`/google-ads-banner?product=${product}&gclid=issue-regression`);
    const action = page.getByLabel(/^Upload (?:your )?artwork$/i).first();
    await expect(action).toBeVisible();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), action.click()]);
    expect(await chooser.element().getAttribute('accept')).toContain('image/webp');
    expect(await chooser.element().getAttribute('accept')).toContain('.webp');
  });
}
