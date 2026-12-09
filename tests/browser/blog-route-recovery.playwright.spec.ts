import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const baseline = process.env.BLOG_QA_BASELINE === '1';
const articlePath = '/blog/vinyl-banner-weight-calculator?source=recovery-regression';
const article = (page: Page) => page.getByRole('heading', { name: 'Vinyl Banner Weight Calculator: Estimate Weight by Size and Material', exact: true });
const retry = (page: Page) => page.getByRole('button', { name: 'Reload page and try again', exact: true });

async function observe(page: Page) {
  const navigations: string[] = []; const errors: string[] = [];
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push(request.url());
  });
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('botf_internal_traffic_device', '1');
    sessionStorage.setItem('preview_access_granted', 'true');
    if (!new URL(location.href).searchParams.has('_botf_refresh')) sessionStorage.setItem('blog-recovery-marker', 'keep-reader-state');
  });
  await page.route('**/.netlify/functions/**', route => route.fulfill({ json: { ok: true, enabled: false, cartData: [] } }));
  return { navigations, errors };
}

for (const asset of ['BlogPostPage', 'posts']) {
  test(`a transient ${asset} failure on a direct article visit is recoverable`, async ({ page, context, baseURL }) => {
    const evidence = await observe(page); const id = randomUUID();
    await context.addCookies([{ name: 'bof_issue_qa_case', value: id, url: baseURL! }]);
    await page.request.get(`/__issue_qa/failure/${id}?mode=transient&asset=${asset}`);
    await page.goto(articlePath, { waitUntil: 'commit' });
    let manual = false;
    if (baseline) {
      await expect(page).toHaveURL(/_botf_refresh=/);
    } else {
      await expect(article(page).or(retry(page))).toBeVisible();
      // Native module maps may retain a rejection. In that case the bounded
      // attempts must end in local UI, never an automatic document reload.
      expect(evidence.navigations).toHaveLength(1);
      manual = await retry(page).isVisible();
      if (manual) await retry(page).click();
    }
    await expect(article(page)).toBeVisible();
    const status = await (await page.request.get(`/__issue_qa/status/${id}`)).json();
    expect(status.failed).toBe(1); expect(status.hits).toBeGreaterThan(1);
    expect(evidence.navigations).toHaveLength(baseline || manual ? 2 : 1);
    expect(evidence.errors).toEqual([]);
    expect(new URL(page.url()).searchParams.get('source')).toBe('recovery-regression');
    expect(await page.evaluate(() => sessionStorage.getItem('blog-recovery-marker'))).toBe('keep-reader-state');
    console.log(JSON.stringify({ baseline, asset, mode: 'transient', failed: status.failed, documentLoads: evidence.navigations.length, manual }));
  });

  test(`a persistent ${asset} failure stays local and recovers after an explicit reload`, async ({ page, context, baseURL }) => {
    const evidence = await observe(page); const id = randomUUID();
    await context.addCookies([{ name: 'bof_issue_qa_case', value: id, url: baseURL! }]);
    await page.request.get(`/__issue_qa/failure/${id}?mode=persistent&asset=${asset}`);
    await page.goto(articlePath, { waitUntil: 'commit' });
    if (baseline) {
      await expect(page).toHaveURL(/_botf_refresh=/);
      await expect(page.getByText('This page needs a quick refresh', { exact: true })).toBeVisible();
      expect(evidence.navigations).toHaveLength(2);
      expect(new URL(page.url()).searchParams.has('_botf_refresh')).toBe(true);
      console.log(JSON.stringify({ baseline, asset, mode: 'persistent', documentLoads: evidence.navigations.length, globalCrashFallback: true }));
      return;
    }
    await expect(page.getByRole('heading', { name: 'We couldn’t load the article', exact: true })).toBeVisible();
    await expect(retry(page)).toBeVisible();
    await expect(page.getByText('This page needs a quick refresh', { exact: true })).toHaveCount(0);
    await expect(page.getByText('We couldn’t load the banner designer', { exact: true })).toHaveCount(0);
    const settled = await (await page.request.get(`/__issue_qa/status/${id}`)).json();
    await page.waitForTimeout(1200);
    expect(await (await page.request.get(`/__issue_qa/status/${id}`)).json()).toEqual(settled);
    expect(evidence.navigations).toHaveLength(1);
    await page.request.get(`/__issue_qa/failure/${id}?mode=off&asset=${asset}`);
    await retry(page).click();
    await expect(article(page)).toBeVisible();
    expect(evidence.navigations).toHaveLength(2);
    expect(evidence.errors).toEqual([]);
    // Long articles exceed WebKit's full-page image dimension limit on an
    // iPhone. Capture the recovered viewport after all behavior assertions.
    await page.screenshot({ path: test.info().outputPath(`article-${asset}-recovered.png`) });
  });
}

test('a failed article entered through SPA navigation can be left without replacing the document', async ({ page, context, baseURL }) => {
  test.skip(baseline, 'Control build intentionally demonstrates global failure in the cases above');
  const evidence = await observe(page); const id = randomUUID();
  await context.addCookies([{ name: 'bof_issue_qa_case', value: id, url: baseURL! }]);
  await page.goto('/terms');
  await expect(page.getByRole('heading', { name: 'Terms and Conditions', exact: true })).toBeVisible();
  await page.request.get(`/__issue_qa/failure/${id}?mode=persistent&asset=BlogPostPage`);
  await page.evaluate(path => {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, articlePath);
  await expect(retry(page)).toBeVisible();
  await page.getByRole('link', { name: 'Back to home', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'We couldn’t load the article', exact: true })).toHaveCount(0);
  expect(evidence.navigations).toHaveLength(1);
  expect(evidence.errors).toEqual([]);
});

test('the prerendered AI article keeps its complete HTML and hydrates without errors', async ({ page }) => {
  test.skip(baseline, 'The control fixture only builds client assets');
  const evidence = await observe(page); const hydrationErrors: string[] = [];
  page.on('console', message => {
    if (message.type() === 'error' && /hydrat|Minified React error/i.test(message.text())) hydrationErrors.push(message.text());
  });
  const path = '/blog/how-to-create-vinyl-banner-with-ai/';
  const html = await (await page.request.get(path)).text();
  expect(html).toContain('data-prerendered="true"');
  expect(html.match(/<h1\b/gi)).toHaveLength(1);
  expect(html).toContain('How to design your banner with AI');
  const loaded = page.waitForResponse(response => /\/assets\/BlogPostPage-[^/]+\.js/.test(response.url()));
  await page.goto(path);
  await (await loaded).finished();
  await expect(page.getByRole('heading', { name: 'How to Create a Custom Vinyl Banner with AI', exact: true })).toBeVisible();
  // An SPA route change after hydration proves the live router, not only the
  // static article HTML, remains active.
  await page.evaluate(() => {
    history.pushState({}, '', '/terms');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByRole('heading', { name: 'Terms and Conditions', exact: true })).toBeVisible();
  expect(evidence.navigations).toHaveLength(1);
  expect(evidence.errors).toEqual([]);
  expect(hydrationErrors).toEqual([]);
});
