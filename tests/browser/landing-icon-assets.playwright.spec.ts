import { expect, test } from '@playwright/test';

const baseline = process.env.ASSET_QA_BASELINE === '1';

for (const path of ['/google-ads-banner', '/design']) {
  test(`${path}: a standalone spinner failure cannot take down the builder`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('botf_internal_traffic_device', '1');
      sessionStorage.setItem('preview_access_granted', 'true');
    });
    // No customer/order writes, analytics, or third-party network dependencies.
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith('/.netlify/functions/')) {
        return route.fulfill({ json: { success: true, enabled: false, cartData: [] } });
      }
      if (url.hostname !== new URL(page.url() === 'about:blank' ? route.request().url() : page.url()).hostname
        && !url.pathname.startsWith('/assets/')) {
        return route.abort();
      }
      return route.continue();
    });

    const spinnerFailures: string[] = [];
    const assetFailures: string[] = [];
    const navigations: string[] = [];
    const crashes: string[] = [];
    page.on('response', response => {
      if (response.status() >= 400 && new URL(response.url()).pathname.startsWith('/assets/')) {
        assetFailures.push(response.url());
        if (/\/loader-circle-[^/]+\.js/.test(response.url())) spinnerFailures.push(response.url());
      }
    });
    page.on('request', request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push(request.url());
    });
    page.on('pageerror', error => crashes.push(error.message));

    await page.goto(path, { waitUntil: 'commit' });
    if (baseline) {
      // Diagnostic control: unchanged main must reproduce the reported
      // route failure/reload under the identical injected HTTP failure.
      await expect(page).toHaveURL(/_botf_refresh=/);
      await expect(page.getByRole('button', { name: 'Reload page', exact: true })).toBeVisible();
      expect(spinnerFailures.length).toBeGreaterThan(0);
      expect(navigations.filter(url => url.includes('_botf_refresh='))).toHaveLength(1);
      console.log(JSON.stringify({ path, baseline, spinnerFailures, navigations, crashes }));
      return;
    }

    await expect(page.getByLabel(/^Upload (?:your )?artwork$/i).first()).toBeVisible();
    const strip = page.locator('[data-real-orders-strip]');
    if (page.viewportSize()!.width < 1024) {
      // Both routes intentionally omit the strip in the compact mobile flow.
      // Verify that layout first, then expose the desktop strip in the same
      // document to check its icons/controls without a navigation or reload.
      await expect(strip).toHaveCount(0);
      await page.setViewportSize({ width: 1280, height: 900 });
    }
    await expect(strip).toBeVisible();
    await expect(strip.locator('img')).toHaveCount(232);
    await strip.getByRole('button', { name: 'Pause delivery photos' }).click();
    await expect(strip).toHaveAttribute('data-paused', 'true');
    await strip.getByRole('button', { name: 'Play delivery photos' }).click();
    await expect(strip).toHaveAttribute('data-paused', 'false');
    // Icons still render after moving their modules into the core chunk.
    await expect(strip.locator('button svg')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reload page', exact: true })).toHaveCount(0);
    expect(assetFailures).toEqual([]);
    expect(crashes).toEqual([]);
    expect(navigations).toHaveLength(1);
  });
}
