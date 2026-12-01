import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';

test('artwork help keeps its guidance and return control usable at narrow and desktop widths', async ({ page }) => {
  await installDesignerHarness(page, 'ai-help-layout');
  for (const width of [320, 390, 667, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/design', { waitUntil: 'domcontentloaded' });
    if (width < 1024) {
      await expect(page.getByRole('heading', { name: 'Build Your Banner', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Need help with your artwork?', exact: true })).toHaveCount(0);
      continue;
    }
    await page.locator('#size-section').getByRole('button', { name: /^6' × 3' —/ }).click();
    await page.getByRole('button', { name: 'Need help with your artwork?', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Artwork help', exact: true });
    await expect(dialog).toContainText('72 × 36 inches');
    await expect(dialog).toContainText('Upload a PNG, JPG, or PDF');
    await expect(dialog).toContainText('Fit shows the entire image');
    await expect(dialog.getByRole('button', { name: 'Return to my banner' })).toBeInViewport();
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await dialog.getByRole('button', { name: 'Return to my banner' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('#size-section').getByRole('button', { name: /^6' × 3' —/ })).toHaveAttribute('aria-pressed', 'true');
  }
});

async function installDesignerHarness(page: Page, scenario: string) {
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/.netlify/functions/cloudinary-upload-signature') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          apiKey: 'browser-test-key',
          cloudName: 'browser-test-cloud',
          expiresAt: Date.now() + 60_000,
          folder: 'browser-tests',
          overwrite: false,
          resourceType: 'image',
          signature: 'browser-test-signature',
          timestamp: Math.floor(Date.now() / 1000),
          uniqueFilename: true,
          uploadUrl: `http://127.0.0.1:4175/__compact-test-upload?scenario=${scenario}`,
          useFilename: true,
        }),
      });
      return;
    }
    if (url.pathname.startsWith('/.netlify/functions/')) {
      const body = url.pathname.endsWith('/cart-load')
        ? { cartData: [] }
        : url.pathname.endsWith('/paypal-config')
          ? { enabled: false }
          : { success: true };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      return;
    }
    if (url.protocol !== 'blob:' && url.protocol !== 'data:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      await route.abort();
      return;
    }
    await route.continue();
  });
}


test('artwork help follows the selected size and preserves artwork when opening and dismissing fit', async ({ page }, testInfo) => {
  test.skip((page.viewportSize()?.width ?? 0) < 1024, 'Desktop upload path; responsive help is covered separately');
  await installDesignerHarness(page, `ai-help-${testInfo.project.name}`);
  await page.goto('/design?product=banner', { waitUntil: 'domcontentloaded' });
  const size = page.locator('#size-section');
  const help = page.getByRole('button', { name: 'Need help with your artwork?', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Artwork help', exact: true });
  for (const [label, dimensions] of [[/^6' × 3' —/, '72 × 36 inches'], [/^8' × 3' —/, '96 × 36 inches']] as const) {
    await size.getByRole('button', { name: label }).click();
    await help.click();
    await expect(dialog).toContainText(dimensions);
    await dialog.getByRole('button', { name: 'Return to my banner' }).click();
  }
  await size.getByRole('button', { name: /^6' × 3' —/ }).click();
  const squareArtwork = await sharp({ create: { width: 900, height: 900, channels: 3, background: '#1d4ed8' } }).jpeg().toBuffer();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('#upload-section').getByRole('button', { name: /Upload your artwork/ }).click(),
  ]);
  await chooser.setFiles({ name: 'square-artwork.jpg', mimeType: 'image/jpeg', buffer: squareArtwork });
  const preview = page.getByAltText('Uploaded artwork preview').first();
  await expect(preview).toBeVisible({ timeout: 30_000 });
  const source = await preview.getAttribute('src');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-ai-whitespace-warning]')).toHaveCount(0);
  await help.click();
  await expect(dialog.getByRole('button', { name: 'Adjust my uploaded artwork' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Fit my design with AI', exact: true }).click();
  const fitter = page.getByRole('dialog', { name: /Fit your design to/ });
  await expect(fitter).toBeVisible();
  await fitter.getByRole('button', { name: 'Keep original', exact: true }).click();
  await expect(preview).toHaveAttribute('src', source!);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
});

test('Google Ads banner keeps the optional artwork-help dialog off the paid landing page', async ({ page }, testInfo) => {
  await installDesignerHarness(page, `ai-help-landing-${testInfo.project.name}`);
  await page.goto('/google-ads-banner?product=banner', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('button', { name: 'Need help with your artwork?', exact: true })).toHaveCount(0);
  await expect(page.locator('#upload-section')).toBeVisible();
});
