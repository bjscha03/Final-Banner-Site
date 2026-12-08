import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const baseline = process.env.ROUTE_QA_BASELINE === '1';
const orderId = '00000000-0000-4000-8000-000000000726';

async function setup(page: Page) {
  const navigations: string[] = []; const errors: string[] = []; const writes: string[] = [];
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push(request.url());
    if (request.url().includes('/.netlify/functions/') && request.method() !== 'GET') writes.push(new URL(request.url()).pathname);
  });
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('botf_internal_traffic_device', '1');
    sessionStorage.setItem('preview_access_granted', 'true');
  });
  await page.route('**/.netlify/functions/**', route => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: path.endsWith('/get-order')
      ? { ok: true, order: { id: orderId, status: 'paid', total_cents: 4200, items: [], is_test_order: true } }
      : { ok: true, success: true, enabled: false, cartData: [] } });
  });
  await page.goto(`/payment-success?orderId=${orderId}`);
  await expect(page.getByRole('button', { name: 'Order Again', exact: true })).toBeVisible();
  // Set once after loading, not on every document: a reload must preserve it.
  await page.evaluate(() => sessionStorage.setItem('route-recovery-saved-design', 'unchanged'));
  return { navigations, errors, writes };
}

const upload = (page: Page) => page.getByLabel(/^Upload (?:your )?artwork$/i).first();
const retry = (page: Page) => page.getByRole('button', { name: 'Reload page and try again', exact: true });

async function completeRecovery(page: Page, navigations: string[]) {
  await expect(upload(page).or(retry(page))).toBeVisible();
  const manual = await retry(page).isVisible();
  if (manual) {
    // Native module maps differ across engines. A cached rejection must stay
    // local and never navigate automatically; the explicit retry clears it.
    expect(navigations).toHaveLength(1);
    await expect(page.getByText('This page needs a quick refresh', { exact: true })).toHaveCount(0);
    await retry(page).click();
  }
  await expect(upload(page)).toBeVisible();
  return manual;
}

async function navigateToBanner(page: Page, path = '/google-ads-banner?product=banner') {
  // Match the reported popstate navigation from the existing paid-order
  // document; no reload, real payment, or order write is needed for the test.
  await page.evaluate(path => {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

for (const asset of ['GoogleAdsBanner', 'aiAnalytics', 'RealOrdersStrip']) {
  test(`a transient ${asset} failure recovers automatically or offers a working explicit retry`, async ({ page, context, baseURL }) => {
    const evidence = await setup(page);
    const id = randomUUID();
    await context.addCookies([{ name: 'bof_issue_qa_case', value: id, url: baseURL! }]);
    await page.request.get(`/__issue_qa/failure/${id}?mode=transient&asset=${asset}`);
    await navigateToBanner(page);
    const manual = await completeRecovery(page, evidence.navigations);
    const status = await (await page.request.get(`/__issue_qa/status/${id}`)).json();
    expect(status.failed).toBe(1);
    expect(status.hits).toBeGreaterThan(1);
    expect(evidence.navigations).toHaveLength(baseline || manual ? 2 : 1);
    if (baseline) {
      expect(new URL(page.url()).searchParams.has('_botf_refresh')).toBe(true);
      console.log(JSON.stringify({ baseline, asset, failed: status.failed, navigations: evidence.navigations }));
    }
    if (!baseline) console.log(JSON.stringify({ asset, recovery: manual ? 'explicit_user_reload' : 'in_place', failed: status.failed, navigations: evidence.navigations }));
    expect(evidence.errors).toEqual([]);
    expect(await page.evaluate(() => sessionStorage.getItem('route-recovery-saved-design'))).toBe('unchanged');
    await expect(page.getByText('This page needs a quick refresh', { exact: true })).toHaveCount(0);
    await expect(retry(page)).toHaveCount(0);
    expect(evidence.writes.filter(path => /create-order|capture|payment|checkout/.test(path))).toEqual([]);
  });
}

test('a persistent failure stays local and explicit retry works after the connection recovers', async ({ page, context, baseURL }) => {
  test.skip(baseline, 'The control build has no in-page recovery UI');
  const evidence = await setup(page); const id = randomUUID();
  await context.addCookies([{ name: 'bof_issue_qa_case', value: id, url: baseURL! }]);
  await page.request.get(`/__issue_qa/failure/${id}?mode=persistent&asset=aiAnalytics`);
  await navigateToBanner(page);
  await expect(retry(page)).toBeVisible();
  await expect(page.getByText('This page needs a quick refresh', { exact: true })).toHaveCount(0);
  const before = await (await page.request.get(`/__issue_qa/status/${id}`)).json();
  await page.waitForTimeout(1200);
  expect(await (await page.request.get(`/__issue_qa/status/${id}`)).json()).toEqual(before);
  expect(evidence.navigations).toHaveLength(1);
  await page.request.get(`/__issue_qa/failure/${id}?mode=off&asset=aiAnalytics`);
  await retry(page).click();
  await expect(upload(page)).toBeVisible();
  expect(evidence.navigations).toHaveLength(2);
  expect(new URL(page.url()).searchParams.has('_botf_refresh')).toBe(true);
  expect(await page.evaluate(() => sessionStorage.getItem('route-recovery-saved-design'))).toBe('unchanged');
  expect(evidence.errors).toEqual([]);
});

test('a failed /design load does not trap navigation and can load on a later visit', async ({ page, context, baseURL }) => {
  test.skip(baseline, 'The control build has no in-page recovery UI');
  const evidence = await setup(page); const id = randomUUID();
  await context.addCookies([{ name: 'bof_issue_qa_case', value: id, url: baseURL! }]);
  await page.request.get(`/__issue_qa/failure/${id}?mode=persistent&asset=aiAnalytics`);
  await page.getByRole('button', { name: 'Order Again', exact: true }).click();
  await expect(retry(page)).toBeVisible();
  await page.getByRole('link', { name: 'Back to home', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: /We couldn’t load/ })).toHaveCount(0);
  await page.request.get(`/__issue_qa/failure/${id}?mode=off&asset=aiAnalytics`);
  await navigateToBanner(page, '/design');
  const manual = await completeRecovery(page, evidence.navigations);
  expect(evidence.navigations).toHaveLength(manual ? 2 : 1);
  expect(evidence.errors).toEqual([]);
});

test('a late designer module becomes usable after all deadlines without replacing the document', async ({ page }) => {
  test.setTimeout(120_000);
  const evidence = await setup(page);
  const control = process.env.ROUTE_TIMEOUT_BASELINE === '1';
  let release!: () => void; let heldUrl = '';
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/assets\/Design-[A-Za-z0-9_-]+\.js$/, async route => {
    heldUrl = route.request().url();
    await gate;
    // A cache-refresh request can be cancelled by its own bounded deadline.
    await route.continue().catch(() => {});
  });
  try {
    await navigateToBanner(page, '/design');
    await expect.poll(() => heldUrl).not.toBe('');
    // Use the real 20-second deadlines: no accelerated browser clock.
    await expect(retry(page)).toBeVisible({ timeout: 90_000 });
    expect(evidence.navigations).toHaveLength(1);
    release();
    // Prove that the actual built module has finished, not just its HTTP fetch.
    expect(await page.evaluate(url => import(url).then(module => typeof module.default), heldUrl)).toBe('function');
    if (control) {
      await expect(retry(page)).toBeVisible();
      await expect(upload(page)).toHaveCount(0);
    } else {
      await expect(upload(page)).toBeVisible();
      await expect(retry(page)).toHaveCount(0);
    }
    expect(evidence.navigations).toHaveLength(1);
    expect(evidence.errors).toEqual([]);
    expect(await page.evaluate(() => sessionStorage.getItem('route-recovery-saved-design'))).toBe('unchanged');
    console.log(JSON.stringify({ timeoutControl: control, moduleReady: true, designerReady: !control, documentLoads: evidence.navigations.length }));
  } finally { release(); }
});
