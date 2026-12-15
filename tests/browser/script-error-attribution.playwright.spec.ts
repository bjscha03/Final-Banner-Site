import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

for (const [name, crossOrigin, cors] of [
  ['classic no-CORS', false, false],
  ['CORS response without script opt-in', false, true],
  ['anonymous CORS', true, true],
  ['unsupported anonymous CORS', true, false],
] as const) {
  test(`real browser attribution: ${name}`, async ({ page, browser }, info) => {
    const source = `http://127.0.0.1:4189/controlled.js?cors=${cors ? '1' : '0'}`;
    await page.goto('http://127.0.0.1:4188/google-ads-banner');
    await page.evaluate(({ source, crossOrigin }) => {
      const script = document.createElement('script');
      if (crossOrigin) script.crossOrigin = 'anonymous'; // Set before src (Safari).
      script.src = source;
      document.head.appendChild(script);
    }, { source, crossOrigin });
    if (crossOrigin && !cors) {
      await expect.poll(() => page.evaluate(() => (window as any).resources)).toEqual([source]);
      expect(await page.evaluate(() => (window as any).captured)).toEqual([]);
    } else {
      await expect.poll(() => page.evaluate(() => (window as any).captured.length)).toBe(1);
      const error = await page.evaluate(() => (window as any).captured[0]);
      if (crossOrigin && cors) {
        expect(error.message).toContain('BOF controlled attribution failure');
        expect(error.filename).toBe(source);
        expect(error.line).toBe(2);
        expect(error.column).toBeGreaterThan(0);
      } else {
        expect(error).toMatchObject({ message: 'Script error.', filename: '', line: 0, column: 0, error: null });
      }
    }
    console.log(JSON.stringify({ scenario: name, browser: info.project.name, version: browser.version() }));
  });
}

// Exercise the real production bundle on an isolated production-origin clone.
// Every request, including report POSTs and analytics beacons, stays in this fixture.
async function storefront(page: import('@playwright/test').Page, mode: 'google' | 'meta' | 'healthy' | 'guard' | 'snapshot') {
  const reports: any[] = [];
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://bannersonthefly.com') {
      if (url.pathname === '/.netlify/functions/report-site-issue') {
        reports.push(route.request().postDataJSON());
        return route.fulfill({ status: 202, json: { ok: true } });
      }
      if (url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: { success: true, cartData: [], enabled: false } });
      const response = await page.request.get(`http://127.0.0.1:4177${url.pathname}${url.search}`);
      return route.fulfill({ response });
    }
    let body = '';
    if (mode === 'snapshot') {
      const provider = ({ 'www.googletagmanager.com': 'google_tag', 'www.clarity.ms': 'clarity',
        'connect.facebook.net': 'meta_pixel', 't.contentsquare.net': 'contentsquare', 'snap.licdn.com': 'linkedin' } as Record<string, string>)[url.hostname];
      const roots = ['/gtag/js', '/tag/vb952a5v2f', '/en_US/fbevents.js', '/uxa/f68a18990d1b7.js', '/li.lms-analytics/insight.min.js'];
      // Replay audited public bootstraps only; all beacons and child requests
      // get empty responses. This is deliberately not a live customer session.
      if (provider && roots.includes(url.pathname)) body = await readFile(`/tmp/bof-landing-script-audit/${provider}.js`, 'utf8');
    }
    if (url.hostname === 'www.googletagmanager.com' && mode === 'google') body = "// named CORS fixture\nthrow new Error('controlled google tag failure');";
    if (url.hostname === 'connect.facebook.net') {
      if (mode === 'meta') body = "// opaque classic fixture\nthrow new Error('controlled opaque meta failure');";
      if (mode === 'guard') body = "window.fbq.callMethod = function () { throw new Error('controlled meta callback'); };";
    }
    return route.fulfill({ status: 200, contentType: 'application/javascript', body, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.goto('https://bannersonthefly.com/google-ads-banner');
  await expect(page.locator('h1:visible').first()).toBeVisible();
  return reports;
}

test('built reporter preserves native named vendor source and line', async ({ page }) => {
  const reports = await storefront(page, 'google');
  await expect.poll(() => reports.some(report => report.details.scriptProvider === 'google_tag')).toBe(true);
  const details = reports.find(report => report.details.scriptProvider === 'google_tag').details;
  expect(details).toMatchObject({ scriptHost: 'www.googletagmanager.com', scriptPath: '/gtag/js', scriptAttribution: 'browser_source', line: 2 });
  expect(details.column).toBeGreaterThan(0);
  expect(JSON.stringify(details)).not.toContain('G-2TQ6JYYZV7');
});

test('built reporter keeps opaque errors unknown with bounded candidate context', async ({ page }) => {
  const reports = await storefront(page, 'meta');
  await expect.poll(() => reports.some(report => report.details.recovery === 'browser_details_withheld')).toBe(true);
  const details = reports.find(report => report.details.recovery === 'browser_details_withheld').details;
  expect(details).toMatchObject({ errorMessage: 'Script error.', scriptAttribution: 'unknown', line: 0, column: 0 });
  expect(details.scriptProvider).toBeUndefined();
  expect(details.source).toBeUndefined();
  expect(JSON.parse(details.scriptInventory)).toContainEqual(expect.objectContaining({ scriptProvider: 'meta_pixel', cors: 'unset' }));
});

test('built storefront isolates a failing Meta API call', async ({ page }) => {
  const uncaught: string[] = [];
  page.on('pageerror', error => uncaught.push(error.message));
  const reports = await storefront(page, 'guard');
  await expect.poll(() => page.evaluate(() => typeof (window as any).fbq?.callMethod)).toBe('function');
  await page.evaluate(() => { history.pushState({}, '', '/'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await expect.poll(() => reports.some(report => report.details.phase === 'analytics_call')).toBe(true);
  const details = reports.find(report => report.details.phase === 'analytics_call').details;
  expect(details).toMatchObject({ provider: 'meta_pixel', method: 'fbq', errorMessage: 'controlled meta callback' });
  expect(uncaught).not.toContain('controlled meta callback');
  await expect(page.locator('h1:visible').first()).toBeVisible();
});

test('built landing loaders opt into CORS only for audited compatible vendors', async ({ page }) => {
  await storefront(page, 'healthy');
  await expect.poll(() => page.locator('#botf-linkedin-insight').count()).toBe(1);
  const scripts = await page.locator('script[id^="botf-"]').evaluateAll(elements => elements.map(element => ({ id: element.id, cors: (element as HTMLScriptElement).crossOrigin })));
  console.log(JSON.stringify({ landingScripts: scripts }));
  expect(scripts).toEqual(expect.arrayContaining([
    { id: 'botf-google-tag', cors: 'anonymous' }, { id: 'botf-clarity', cors: 'anonymous' },
    { id: 'botf-meta-pixel', cors: null }, { id: 'botf-contentsquare', cors: 'anonymous' },
    { id: 'botf-linkedin-insight', cors: 'anonymous' },
  ]));
});

test('audited vendor bootstraps and empty artwork selection with the incident delay', async ({ page }, info) => {
  test.skip(!process.env.CI || info.project.name !== 'mobile-safari', 'Public script snapshots are collected in hosted CI');
  test.setTimeout(180_000);
  const reports = await storefront(page, 'snapshot');
  await expect.poll(() => page.locator('#botf-linkedin-insight').count()).toBe(1);
  for (let attempt = 0; attempt < 3; attempt++) {
    // Playwright cannot dismiss physical iOS picker UI. Exercise the same
    // input's empty-selection and cancel handlers explicitly, without artwork.
    const input = page.locator('input[type="file"]').first();
    await input.setInputFiles([]);
    await input.dispatchEvent('cancel');
  }
  await page.waitForTimeout(120_000);
  const errors = reports.filter(report => report.kind === 'page_error' || report.kind === 'page_crash');
  console.log(JSON.stringify({ snapshotReplay: true, delayMs: 120000, pageErrors: errors.map(report => report.details) }));
  expect(errors).toEqual([]);
});
