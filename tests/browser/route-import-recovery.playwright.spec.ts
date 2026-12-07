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
    sessionStorage.setItem('route-recovery-saved-design', 'unchanged');
  });
  await page.route('**/.netlify/functions/**', route => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: path.endsWith('/get-order')
      ? { ok: true, order: { id: orderId, status: 'paid', total_cents: 4200, items: [], is_test_order: true } }
      : { ok: true, success: true, enabled: false, cartData: [] } });
  });
  await page.goto(`/payment-success?orderId=${orderId}`);
  await expect(page.getByRole('button', { name: 'Order Again', exact: true })).toBeVisible();
  return { navigations, errors, writes };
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
  test(`a transient ${asset} fetch failure after payment recovers in the same document`, async ({ page, context, baseURL }) => {
    const evidence = await setup(page);
    const id = randomUUID();
    await context.addCookies([{ name: 'bof_issue_qa_case', value: id, url: baseURL! }]);
    await page.request.get(`/__issue_qa/failure/${id}?mode=transient&asset=${asset}`);
    await navigateToBanner(page);
    await expect(page.getByLabel(/^Upload (?:your )?artwork$/i).first()).toBeVisible();
    const status = await (await page.request.get(`/__issue_qa/status/${id}`)).json();
    expect(status.failed).toBe(1);
    expect(status.hits).toBeGreaterThan(1);
    expect(evidence.navigations).toHaveLength(baseline ? 2 : 1);
    if (baseline) {
      expect(new URL(page.url()).searchParams.has('_botf_refresh')).toBe(true);
      console.log(JSON.stringify({ baseline, asset, failed: status.failed, navigations: evidence.navigations }));
    }
    expect(evidence.errors).toEqual([]);
    expect(await page.evaluate(() => sessionStorage.getItem('route-recovery-saved-design'))).toBe('unchanged');
    await expect(page.getByText('This page needs a quick refresh', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0);
    expect(evidence.writes.filter(path => /create-order|capture|payment|checkout/.test(path))).toEqual([]);
  });
}

test('a persistent dependency failure stays local and Try again works after the connection recovers', async ({ page, context, baseURL }) => {
  test.skip(baseline, 'The control build has no in-page recovery UI');
  const evidence = await setup(page); const id = randomUUID();
  await context.addCookies([{ name: 'bof_issue_qa_case', value: id, url: baseURL! }]);
  await page.request.get(`/__issue_qa/failure/${id}?mode=persistent&asset=aiAnalytics`);
  await navigateToBanner(page);
  const retry = page.getByRole('button', { name: 'Try again', exact: true });
  await expect(retry).toBeVisible();
  await expect(page.getByText('This page needs a quick refresh', { exact: true })).toHaveCount(0);
  const before = await (await page.request.get(`/__issue_qa/status/${id}`)).json();
  await page.waitForTimeout(1200);
  expect(await (await page.request.get(`/__issue_qa/status/${id}`)).json()).toEqual(before);
  expect(evidence.navigations).toHaveLength(1);
  await page.request.get(`/__issue_qa/failure/${id}?mode=off&asset=aiAnalytics`);
  await retry.click();
  await expect(page.getByLabel(/^Upload (?:your )?artwork$/i).first()).toBeVisible();
  expect(evidence.navigations).toHaveLength(1);
  expect(evidence.errors).toEqual([]);
});

test('a failed /design load does not trap navigation and can load on a later visit', async ({ page, context, baseURL }) => {
  test.skip(baseline, 'The control build has no in-page recovery UI');
  const evidence = await setup(page); const id = randomUUID();
  await context.addCookies([{ name: 'bof_issue_qa_case', value: id, url: baseURL! }]);
  await page.request.get(`/__issue_qa/failure/${id}?mode=persistent&asset=aiAnalytics`);
  await page.getByRole('button', { name: 'Order Again', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Back to home', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: /We couldn’t load/ })).toHaveCount(0);
  await page.request.get(`/__issue_qa/failure/${id}?mode=off&asset=aiAnalytics`);
  await navigateToBanner(page, '/design');
  await expect(page.getByLabel(/^Upload (?:your )?artwork$/i).first()).toBeVisible();
  expect(evidence.navigations).toHaveLength(1);
  expect(evidence.errors).toEqual([]);
});
