import { expect, test, type Page } from '@playwright/test';
import { ADMIN_SESSION } from './adminSessionFixture';

// Compiled app, real useAuth and admin pages. All protected endpoints are
// fixtures; this unsigned browser identity cannot access production data.
const orders = Array.from({ length: 20 }, (_, index) => ({
  id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
  email: `scroll-${index}@example.test`, customer_name: `Scroll Customer ${index}`,
  status: 'paid', payment_method: 'stripe', subtotal_cents: 3000, tax_cents: 0,
  discount_cents: 0, total_cents: 3000, currency: 'USD', created_at: '2026-12-01T14:00:00Z',
  admin_detail_loaded: true,
  items: [{ id: `item-${index}`, product_type: 'banner', width_in: 36, height_in: 24,
    quantity: 1, material: '13oz', line_total_cents: 3000, grommets: '4-corners', rope_feet: 0 }],
}));
const metrics = { totalOrders: 20, grossSalesCents: 60000, averageOrderValueCents: 3000,
  recordedRefundsCents: 0, netSalesCents: 60000, netProfitCents: 30000,
  profitOrdersNeedingReview: 0, newCustomers: 20, repeatCustomers: 0, repeatRate: 0, identifiedCustomers: 20 };
const issues = Array.from({ length: 20 }, (_, index) => ({
  key: `issue-${index}`, id: `issue-${index}`, sessionId: `session-${index}`, kind: 'page_crash',
  status: 'new', traffic: 'customer', page: `/qa-${index}`, device: 'Mobile', browser: 'Safari', os: 'iOS',
  occurredAt: '2026-12-01T14:00:00Z', receivedAt: '2026-12-01T14:00:00Z', online: true, details: {},
}));

async function setup(page: Page) {
  const counts = { orders: 0, issues: 0 };
  const writes: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(session => {
    localStorage.setItem('banners_current_user', JSON.stringify({
      id: '00000000-0000-0000-0000-000000000001', email: 'admin@example.test', is_admin: true,
    }));
    localStorage.setItem('banners_server_session', session);
    sessionStorage.setItem('banners_server_session', session);
    localStorage.setItem('botf_internal_traffic_device', '1');
    sessionStorage.setItem('preview_access_granted', 'true');
  }, ADMIN_SESSION);
  await page.route('**/.netlify/functions/**', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET') writes.push(url.pathname);
    if (url.pathname.endsWith('/get-orders')) {
      counts.orders++;
      // Leave any unwanted background reload visible long enough to expose
      // the content-height collapse, even on a fast local machine.
      if (counts.orders > 1) await new Promise(resolve => setTimeout(resolve, 300));
      return route.fulfill({ json: { orders, metrics,
        pagination: { page: 1, pageSize: 20, totalItems: 20, totalPages: 1, hasPrevious: false, hasNext: false },
        overview: { totalOrders: 20, totalRevenueCents: 60000, pendingOrders: 20,
          inProductionOrders: 0, shippedOrders: 0, refundedOrders: 0, refundedRevenueCents: 0 },
      } });
    }
    if (url.pathname.endsWith('/get-order')) return route.fulfill({ json: { ok: true, order: orders.find(o => o.id === url.searchParams.get('id')) } });
    if (url.pathname.endsWith('/admin-site-issues')) {
      counts.issues++;
      return route.fulfill({ json: { ok: true, issues, truncated: false, checkedAt: new Date().toISOString() } });
    }
    if (url.pathname.endsWith('/get-abandoned-carts')) return route.fulfill({ json: { carts: [], analytics: {} } });
    if (url.pathname.endsWith('/admin-custom-quotes')) return route.fulfill({ json: { ok: true, quotes: [] } });
    return route.fulfill({ json: { ok: true } });
  });
  return { counts, writes, errors };
}

async function returnToTab(page: Page) {
  // Headless browsers do not consistently background pages on bringToFront.
  // Deliver the same hidden -> visible + focus lifecycle deterministically.
  await page.evaluate(async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    window.dispatchEvent(new Event('focus'));
    await new Promise(resolve => setTimeout(resolve, 100));
    delete (document as unknown as { hidden?: boolean }).hidden;
    delete (document as unknown as { visibilityState?: string }).visibilityState;
  });
}

test('orders retain the same rows, scroll depth and search after repeated tab returns', async ({ page }) => {
  const { counts, writes, errors } = await setup(page);
  await page.goto('/admin/orders');
  const row = page.locator(`[data-admin-order-id="${orders[12].id}"]`).filter({ visible: true });
  await expect(row).toBeVisible();
  await page.getByLabel('Search full order history').fill('Scroll');
  await expect.poll(() => counts.orders).toBe(2);
  await expect(page.getByText('Loading orders...', { exact: true })).toHaveCount(0);
  const beforeRequests = counts.orders;
  const originalRow = await row.elementHandle();
  for (const index of [3, 12, 18]) {
    await page.locator(`[data-admin-order-id="${orders[index].id}"]`).filter({ visible: true }).scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(500);
    await returnToTab(page);
    const after = await page.evaluate(() => window.scrollY);
    expect(Math.abs(after - before), `scroll before=${before}, after=${after}`).toBeLessThanOrEqual(2);
    expect(await originalRow!.evaluate(node => node.isConnected)).toBe(true);
    expect(counts.orders).toBe(beforeRequests);
    await expect(page.getByLabel('Search full order history')).toHaveValue('Scroll');
  }
  expect(writes).toEqual([]); expect(errors).toEqual([]);
});

test('an open order detail dialog and its scroll survive returning to the tab', async ({ page }) => {
  const { counts, writes, errors } = await setup(page);
  await page.goto('/admin/orders');
  const row = page.locator(`[data-admin-order-id="${orders[12].id}"]`).filter({ visible: true });
  await row.getByRole('button', { name: 'View Order', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: /Order #/ });
  await expect(dialog).toBeVisible();
  const original = await dialog.elementHandle();
  const before = await dialog.evaluate(node => { node.scrollTop = 300; return node.scrollTop; });
  expect(before).toBeGreaterThan(0);
  const beforeRequests = counts.orders;
  await returnToTab(page);
  expect(await original!.evaluate(node => node.isConnected)).toBe(true);
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(node => node.scrollTop)).toBe(before);
  expect(counts.orders).toBe(beforeRequests);
  expect(writes).toEqual([]); expect(errors).toEqual([]);
});

test('site issues retain scroll and unsaved notes through focus and a stale-query refresh', async ({ page }) => {
  const { counts, writes, errors } = await setup(page);
  await page.goto('/admin/site-issues');
  const note = page.locator('#resolution-issue-12');
  await note.fill('Unsaved investigation notes must remain here.');
  const original = await note.elementHandle();
  const before = await page.evaluate(() => window.scrollY);
  const beforeRequests = counts.issues;
  // The query intentionally refreshes stale data; it must retain the current
  // rows while doing so, rather than replacing the page with a loading screen.
  await page.waitForTimeout(16_000);
  await returnToTab(page);
  await expect.poll(() => counts.issues).toBeGreaterThan(beforeRequests);
  expect(await original!.evaluate(node => node.isConnected)).toBe(true);
  expect(Math.abs(await page.evaluate(() => window.scrollY) - before)).toBeLessThanOrEqual(2);
  await expect(note).toHaveValue('Unsaved investigation notes must remain here.');
  expect(writes).toEqual([]); expect(errors).toEqual([]);
});

test('returning to the tab still removes revoked admin access', async ({ page }) => {
  await setup(page);
  await page.goto('/admin/orders');
  await expect(page.locator('[data-admin-order-id]').first()).toBeAttached();
  await page.evaluate(() => {
    const stored = JSON.parse(localStorage.getItem('banners_current_user')!);
    localStorage.setItem('banners_current_user', JSON.stringify({ ...stored, is_admin: false }));
  });
  await returnToTab(page);
  await expect(page).toHaveURL(/\/admin\/setup$/);
  await expect(page.locator('[data-admin-order-id]')).toHaveCount(0);
});
