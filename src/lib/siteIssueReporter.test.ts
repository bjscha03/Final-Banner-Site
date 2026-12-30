// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://bannersonthefly.com/design"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); localStorage.clear(); sessionStorage.clear(); window.history.replaceState({}, '', '/design'); vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 202 }))); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('operational issue reporter', () => {
  it('includes our deploy-pinned JavaScript without accepting unrelated remote scripts', async () => {
    const { isFirstPartyScriptSource } = await import('./siteIssueReporter');
    const page = 'https://bannersonthefly.com';
    const deploy = 'https://6acd5524dc72013d7b6fa4de--bannersonthefly.netlify.app/';
    expect(isFirstPartyScriptSource(page + '/assets/index.js', page, deploy)).toBe(true);
    expect(isFirstPartyScriptSource(deploy + 'assets/index.js', page, deploy)).toBe(true);
    expect(isFirstPartyScriptSource('https://example.com/assets/index.js', page, deploy)).toBe(false);
    expect(isFirstPartyScriptSource(deploy + 'unrelated.js', page, deploy)).toBe(false);
    expect(isFirstPartyScriptSource('', page, deploy)).toBe(true);
  });
  it('sends a sanitized error without waiting in the customer flow and deduplicates repeats', async () => {
    const { reportSiteIssue } = await import('./siteIssueReporter');
    reportSiteIssue('upload_error', { phase: 'direct_upload', mimeType: 'png', message: 'secret', file: 'private.png' });
    reportSiteIssue('upload_error', { phase: 'direct_upload', mimeType: 'png', message: 'secret', file: 'private.png' });
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
    expect(sent.details).toMatchObject({ phase: 'direct_upload', mimeType: 'png' });
    expect(sent.page).toBe('/design'); expect(JSON.stringify(sent)).not.toContain('secret');
  });
  it('retains a failed report and retries it without throwing or changing the report ID', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
    const { reportSiteIssue, flushSiteIssues } = await import('./siteIssueReporter');
    expect(() => reportSiteIssue('upload_timeout')).not.toThrow();
    await vi.advanceTimersByTimeAsync(1);
    const first = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
    expect(JSON.parse(sessionStorage.getItem('bof_issue_queue_v1')!)).toHaveLength(1);
    await flushSiteIssues();
    const second = JSON.parse(vi.mocked(fetch).mock.calls[1][1]!.body as string);
    expect(first.id).toBe(second.id); expect(JSON.parse(sessionStorage.getItem('bof_issue_queue_v1')!)).toEqual([]);
  });
  it('marks known internal traffic as tests and keeps admin requests out of the reporter', async () => {
    localStorage.setItem('botf_internal_traffic_device', '1');
    const { reportSiteIssue } = await import('./siteIssueReporter');
    reportSiteIssue('page_crash'); await vi.advanceTimersByTimeAsync(1);
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string).traffic).toBe('test');
    window.history.replaceState({}, '', '/admin/site-issues'); reportSiteIssue('page_error');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('bounds a burst of distinct errors so broken pages cannot flood the logger', async () => {
    const { reportSiteIssue } = await import('./siteIssueReporter');
    for (let i = 0; i < 100; i++) reportSiteIssue('page_error', { line: i });
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(10);
  });
  it('keeps a local over-limit selection as a breadcrumb without opening a site issue', async () => {
    const { trackUploadIssue } = await import('./siteIssueReporter');
    const { prepareArtworkFile, getArtworkUploadDiagnostic, getArtworkUploadEvidence } = await import('@/utils/uploadArtworkFile');
    const file = new File(['png'], 'private.png', { type: 'image/png' });
    Object.defineProperty(file, 'size', { value: 352_158_818 });
    const error = await prepareArtworkFile(file).catch(reason => reason);
    const details = { ...getArtworkUploadDiagnostic(error, file), ...getArtworkUploadEvidence(error, file) };
    expect(details).toMatchObject({ phase: 'validation', status: 413, retryable: false, fileLimitBytes: 314_572_800 });
    trackUploadIssue('upload_error', details);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).not.toHaveBeenCalled();
    trackUploadIssue('upload_timeout');
    await vi.advanceTimersByTimeAsync(1);
    const sent = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
    expect(sent.details.breadcrumbs).toContain('upload_error');
    expect(JSON.stringify(sent)).not.toContain('private.png');
  });
  it.each([
    { phase: 'chunked', fileBytes: 352_158_818 },
    { phase: 'validation', fileBytes: 314_572_800 },
    { phase: 'validation', fileBytes: undefined },
    { phase: 'validation', fileBytes: 352_158_818, retryable: true },
  ])('still reports unexpected 413s with %o', async details => {
    const { trackUploadIssue } = await import('./siteIssueReporter');
    trackUploadIssue('upload_error', { status: 413, retryable: false, fileLimitBytes: 314_572_800, ...details });
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('records elapsed upload time and only reports failure events', async () => {
    const { trackUploadIssue } = await import('./siteIssueReporter');
    trackUploadIssue('upload_start'); await vi.advanceTimersByTimeAsync(45_000); trackUploadIssue('upload_timeout');
    await vi.advanceTimersByTimeAsync(1);
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string).details.durationMs).toBe(45_000);
    trackUploadIssue('upload_success'); expect(fetch).toHaveBeenCalledTimes(1);
  });
});

it('captures actionable crash evidence and redacts sensitive URL data', async () => {
  const { reportPageIssue, recordIssueAction } = await import('./siteIssueReporter');
  window.history.replaceState({}, '', '/banner-finishing?token=private');
  recordIssueAction('upload_success');
  const error = new TypeError("Cannot read properties of undefined (reading 'width')");
  error.stack = error.message + '\n at render (https://bannersonthefly.com/assets/designer-abc.js:9:3572)';
  reportPageIssue('page_crash', error, undefined, undefined, undefined, '\n at BannerPreview');
  await vi.advanceTimersByTimeAsync(1);
  const sent = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
  expect(sent.page).toBe('/banner-finishing');
  expect(sent.details.errorMessage).toContain("reading 'width'");
  expect(sent.details.stack).toContain('/assets/designer-abc.js:9:3572');
  expect(sent.details.componentStack).toContain('BannerPreview');
  expect(sent.details.breadcrumbs).toContain('upload_success');
  expect(JSON.stringify(sent)).not.toContain('token=private');
});

it('deduplicates crashes despite intervening breadcrumbs', async () => {
  const { reportSiteIssue, recordIssueAction } = await import('./siteIssueReporter');
  reportSiteIssue('page_crash', { errorMessage: 'Unable to preload CSS for /assets/page.css' });
  recordIssueAction('button_clicked');
  reportSiteIssue('page_crash', { errorMessage: 'Unable to preload CSS for /assets/page.css' });
  await vi.advanceTimersByTimeAsync(800);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('coalesces resource, preload and boundary failures while retaining crash evidence', async () => {
  const { reportSiteIssue, reportPageIssue } = await import('./siteIssueReporter');
  reportSiteIssue('page_error', { phase: 'asset_load', source: '/assets/checkout-old.css', errorMessage: 'A required site asset failed to load.' });
  const stored = JSON.parse(sessionStorage.getItem('bof_issue_queue_v1')!);
  expect(stored).toHaveLength(1); // persisted before the coalescing delay/navigation
  const error = new Error('Unable to preload CSS for /assets/checkout-old.css');
  error.stack = 'Error: failed\n at preload (/assets/index-current.js:2:2199)';
  reportPageIssue('page_error', error);
  reportPageIssue('page_crash', error, undefined, undefined, undefined, 'at Checkout\nat Lazy');
  await vi.advanceTimersByTimeAsync(800);
  expect(fetch).toHaveBeenCalledTimes(1);
  const sent = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
  expect(sent.id).toBe(stored[0].id);
  expect(sent.kind).toBe('page_crash');
  expect(sent.details).toMatchObject({ source: '/assets/checkout-old.css', phase: 'asset_load', componentStack: 'at Checkout\nat Lazy' });
  expect(sent.details.stack).toContain('/assets/index-current.js:2:2199');
  reportPageIssue('page_error', error);
  await vi.advanceTimersByTimeAsync(800);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(5000);
  reportPageIssue('page_error', error);
  await vi.advanceTimersByTimeAsync(800);
  expect(fetch).toHaveBeenCalledTimes(2); // a later recurrence remains visible
});

it('groups related files while keeping opaque Safari errors and checkout failures visible', async () => {
  const { reportSiteIssue, reportPageIssue } = await import('./siteIssueReporter');
  reportPageIssue('page_error', new TypeError('Failed to fetch dynamically imported module: /assets/a.js'));
  reportPageIssue('page_error', new TypeError('Failed to fetch dynamically imported module: /assets/b.js'));
  reportPageIssue('page_error', 'Script error.');
  reportSiteIssue('checkout_error', { code: 'STRIPE_CHECKOUT_ERROR', provider: 'stripe' });
  await vi.advanceTimersByTimeAsync(800);
  const sent = vi.mocked(fetch).mock.calls.map(call => JSON.parse(call[1]!.body as string));
  expect(sent).toHaveLength(3);
  expect(sent[0].details).toMatchObject({ assetSources: '/assets/a.js\n/assets/b.js', assetCount: 2 });
  expect(sent.some(item => item.details.recovery === 'browser_details_withheld')).toBe(true);
  expect(sent.some(item => item.kind === 'checkout_error')).toBe(true);
});

it('flushes a persisted asset incident before the recovery navigation', async () => {
  const { reportSiteIssue, flushSiteIssues } = await import('./siteIssueReporter');
  reportSiteIssue('page_error', { phase: 'asset_load', source: '/assets/a.js' });
  expect(fetch).not.toHaveBeenCalled();
  await flushSiteIssues(); // same path as the pagehide recovery hook
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(vi.mocked(fetch).mock.calls[0][1]!.keepalive).toBe(true);
  await vi.advanceTimersByTimeAsync(800);
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('preserves asset/request evidence and strips secrets', async () => {
  const { issueDetails } = await import('./siteIssueSchema');
  const details = issueDetails({ source: '/assets/page-123.css', requestId: '01M532TRJ5XEWWYC17T0V802B2', attempt: 3, chunkIndex: 4, canonicalQuoteApplied: true, password: 'secret', errorMessage: 'Unable to preload CSS for https://deploy.netlify.app/assets/page-123.css?token=secret' });
  expect(details).toMatchObject({ source: '/assets/page-123.css', attempt: 3, chunkIndex: 4, canonicalQuoteApplied: true });
  expect(details.errorMessage).toContain('/assets/page-123.css');
  expect(JSON.stringify(details)).not.toMatch(/secret|password|token=/);
});


it('retains all files in a staggered route failure and the final crash', async () => {
  const { reportSiteIssue, reportPageIssue } = await import('./siteIssueReporter');
  for (let i = 0; i < 9; i++) {
    reportSiteIssue('page_error', { phase: 'asset_load', source: `/assets/dependency-${i}.js` });
    await vi.advanceTimersByTimeAsync(150);
  }
  reportPageIssue('page_crash', new TypeError('Importing a module script failed.'), undefined, undefined, undefined, 'at BlogPostPage');
  await vi.advanceTimersByTimeAsync(800);
  expect(fetch).toHaveBeenCalledTimes(1);
  const sent = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
  expect(sent.kind).toBe('page_crash');
  expect(sent.details.assetCount).toBe(9);
  expect(sent.details.componentStack).toBe('at BlogPostPage');
});

it('does not hide a new asset failure or a crash after an earlier report was sent', async () => {
  const { reportSiteIssue, reportPageIssue } = await import('./siteIssueReporter');
  reportSiteIssue('page_error', { phase: 'asset_load', source: '/assets/a.js' });
  await vi.advanceTimersByTimeAsync(800);
  reportSiteIssue('page_error', { phase: 'asset_load', source: '/assets/b.js' });
  await vi.advanceTimersByTimeAsync(800);
  reportPageIssue('page_crash', new TypeError('Failed to fetch dynamically imported module: /assets/b.js'));
  await vi.advanceTimersByTimeAsync(800);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(JSON.parse(vi.mocked(fetch).mock.calls[2][1]!.body as string).kind).toBe('page_crash');
});

it('keeps another route and a recovery attempt separate', async () => {
  const { reportSiteIssue } = await import('./siteIssueReporter');
  reportSiteIssue('page_error', { phase: 'asset_load', source: '/assets/a.js' });
  window.history.replaceState({}, '', '/products');
  reportSiteIssue('page_error', { phase: 'asset_load', source: '/assets/b.js' });
  window.history.replaceState({}, '', '/products?_botf_refresh=1');
  reportSiteIssue('page_error', { phase: 'asset_load', source: '/assets/b.js' });
  await vi.advanceTimersByTimeAsync(800);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('sanitizes grouped asset evidence without retaining private URLs', async () => {
  const { issueDetails } = await import('./siteIssueSchema');
  const details = issueDetails({ assetCount: 2, assetSources: '/assets/a.js\nhttps://example.com/private?token=secret\n/assets/b.css\n/assets/a.js' });
  expect(details).toMatchObject({ assetCount: 2, assetSources: '/assets/a.js\n/assets/b.css' });
  expect(JSON.stringify(details)).not.toContain('secret');
});

it('merges recovery diagnostics into the same incident while navigation is pending', async () => {
  const { reportSiteIssue, reportPageIssue, flushSiteIssues } = await import('./siteIssueReporter');
  const { attemptChunkRecovery } = await import('./chunkRecovery');
  reportSiteIssue('page_error', { phase: 'asset_load', source: '/assets/landing.js' });
  // jsdom does not navigate; this represents the interval before location.replace completes.
  attemptChunkRecovery(window);
  reportPageIssue('page_crash', new TypeError('Importing a module script failed.'), undefined, undefined, undefined, 'at Lazy');
  await flushSiteIssues();
  expect(fetch).toHaveBeenCalledTimes(1);
  const sent = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
  expect(sent.kind).toBe('page_crash');
  expect(sent.details).toMatchObject({ recoveryAttempted: true, recovery: 'reload_requested', source: '/assets/landing.js', componentStack: 'at Lazy' });
});

it('labels an in-page route retry without claiming a page crash or document reload', async () => {
  delete (window as Window & { __botfRecoveryPending?: boolean }).__botfRecoveryPending;
  const { reportPageIssue, flushSiteIssues } = await import('./siteIssueReporter');
  const { handleChunkFailureLocally } = await import('./chunkRecovery');
  const error = new TypeError('Importing a module script failed.');
  handleChunkFailureLocally(error);
  reportPageIssue('page_error', error);
  await flushSiteIssues();
  const sent = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
  expect(sent.kind).toBe('page_error');
  expect(sent.details).toMatchObject({ recoveryAttempted: true, recovery: 'route_retry' });
});

it.each([0, 1, 3])('keeps the blog import error and retry when %i resource errors arrive first', async before => {
  window.history.replaceState({}, '', '/blog/birthday-banner-size-guide');
  const { reportSiteIssue, reportPageIssue, flushSiteIssues } = await import('./siteIssueReporter');
  const { handleChunkFailureLocally } = await import('./chunkRecovery');
  const assets = ['/assets/BlogPostPage-BdOPoP80.js', '/assets/index-BKD8Dact.js', '/assets/posts-JN2Ug6dM.js'];
  const resourceError = (source: string) => reportSiteIssue('page_error', {
    phase: 'asset_load', source, errorMessage: 'A required site asset failed to load.',
  });
  assets.slice(0, before).forEach(resourceError);
  const message = 'Failed to fetch dynamically imported module: ' + assets[0];
  const error = new TypeError(message);
  handleChunkFailureLocally(error);
  reportPageIssue('page_error', error);
  assets.slice(before).forEach(resourceError);
  await flushSiteIssues();
  expect(fetch).toHaveBeenCalledOnce();
  const sent = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
  expect(sent).toMatchObject({
    kind: 'page_error', page: '/blog/birthday-banner-size-guide',
    details: {
      phase: 'asset_load', errorName: 'TypeError', errorMessage: message,
      recovery: 'route_retry', recoveryAttempted: true,
      source: assets[0], assetCount: 3, assetSources: assets.join('\n'),
    },
  });
});

it('does not infer a retry from multiple resource errors alone', async () => {
  const { reportSiteIssue, flushSiteIssues } = await import('./siteIssueReporter');
  for (const source of ['/assets/one.js', '/assets/two.js']) {
    reportSiteIssue('page_error', { phase: 'asset_load', source, errorMessage: 'A required site asset failed to load.' });
  }
  await flushSiteIssues();
  const { details } = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
  expect(details).toMatchObject({ recoveryAttempted: false, assetCount: 2 });
  expect(details.recovery).toBeUndefined();
});

it('reports route timeout stage, budget, attempt and actual handled recovery', async () => {
  const { loadRouteWithRecovery, RouteImportTimeout, ROUTE_IMPORT_TIMEOUT_MS } = await import('./routeImportRecovery');
  const { reportPageIssue } = await import('./siteIssueReporter');
  const result = loadRouteWithRecovery(() => new Promise(() => {}), new AbortController().signal, undefined, async () => {});
  const caught = result.catch(error => error);
  await vi.advanceTimersByTimeAsync(3 * ROUTE_IMPORT_TIMEOUT_MS + 1000);
  const error = await caught;
  expect(error).toBeInstanceOf(RouteImportTimeout);
  reportPageIssue('page_error', error);
  await vi.advanceTimersByTimeAsync(1);
  const sent = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
  expect(sent.details).toMatchObject({ errorName: 'RouteImportTimeout', phase: 'route_import', stage: 'import',
    attempt: 2, timeoutMs: 20_000, recovery: 'route_retry', recoveryAttempted: true });
  expect(sent.details.durationMs).toBeGreaterThanOrEqual(0);
  expect(sent.kind).toBe('page_error');
});

describe('correlated route outcomes', () => {
  const source = '/assets/BlogPostPage-CHuLe73V.js';
  const sent = () => vi.mocked(fetch).mock.calls.map(call => JSON.parse(call[1]!.body as string));
  async function setup() {
    window.history.replaceState({}, '', '/blog/how-to-clean-vinyl-banner?token=secret');
    const reporter = await import('./siteIssueReporter');
    const trace = await import('./assetTrace');
    trace.beginAssetTrace();
    trace.traceRoute(1, 'failed');
    trace.traceRequest(source + '?token=secret', 'resource', 1, 'error');
    return { ...reporter, ...trace };
  }

  it.each(['ready', 'unavailable'])('updates an already delivered incident on %s without losing the first failure', async outcome => {
    const t = await setup();
    t.reportSiteIssue('page_error', { phase: 'asset_load', source });
    await vi.advanceTimersByTimeAsync(900);
    expect(sent()[0].details.routeOutcome).toBe('pending');
    t.traceRequest(source, 'refresh', 1, 'complete', 200, 59847);
    t.traceRoute(2, outcome === 'ready' ? 'ready' : 'failed');
    t.recordIssueAction('route_import_' + outcome);
    await vi.advanceTimersByTimeAsync(900);
    const [first, last] = sent();
    expect(sent()).toHaveLength(2);
    expect(last).toMatchObject({ id: first.id, occurredAt: first.occurredAt, sessionId: first.sessionId,
      details: { source, routeOutcome: outcome, swControlled: false, routeAttempts: '1 failed\n2 ' + (outcome === 'ready' ? 'ready' : 'failed') } });
    expect(last.details.assetTrace).toContain('refresh 1 complete 200 59847');
    expect(JSON.stringify(last)).not.toContain('secret');
  });

  it('retains the final state even when the first POST is in flight', async () => {
    const t = await setup();
    let complete!: (response: Response) => void;
    vi.mocked(fetch).mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    t.reportSiteIssue('page_error', { phase: 'asset_load', source });
    await vi.advanceTimersByTimeAsync(800);
    t.recordIssueAction('route_import_unavailable');
    await vi.advanceTimersByTimeAsync(1);
    complete(new Response('{}', { status: 202 }));
    await vi.advanceTimersByTimeAsync(900);
    expect(sent().map(x => x.details.routeOutcome)).toEqual(['pending', 'unavailable']);
    expect(new Set(sent().map(x => x.id)).size).toBe(1);
  });

  it('records SPA departure on the old incident only', async () => {
    const t = await setup();
    t.reportSiteIssue('page_error', { phase: 'asset_load', source });
    window.history.pushState({}, '', '/google-ads-banner');
    t.checkAssetNavigation();
    t.beginAssetTrace();
    t.reportSiteIssue('page_error', { phase: 'asset_load', source: '/assets/AIWorkspace-DfJnHaoZ.js' });
    await vi.advanceTimersByTimeAsync(900);
    expect(sent().map(x => x.details.routeOutcome)).toEqual(['left', 'pending']);
  });

  it('sends no normal page event and reports a silent transport retry separately from alerts', async () => {
    const t = await setup();
    t.recordIssueAction('route_import_ready');
    await vi.advanceTimersByTimeAsync(900);
    expect(fetch).not.toHaveBeenCalled();
    t.traceRequest(source, 'warmup', 1, 'body', 200, 321);
    t.traceRequest(source, 'warmup', 2, 'complete', 200, 59847);
    t.traceRoute(2, 'ready');
    t.recordIssueAction('route_import_ready');
    await vi.advanceTimersByTimeAsync(900);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ kind: 'asset_recovered', details: { routeOutcome: 'ready' } });
    expect(sent()[0].details.assetTrace).toContain('warmup 1 body 200 321');
    expect(sessionStorage.getItem('bof_issue_queue_v1')).toBeNull();
  });

  it('records a completed manual reload on the original id only after the fresh route loads', async () => {
    const t = await setup();
    t.installSiteIssueMonitoring();
    t.reportSiteIssue('page_error', { phase: 'asset_load', source });
    t.recordIssueAction('route_import_unavailable');
    await vi.advanceTimersByTimeAsync(900);
    window.__botfRecoveryPending = true;
    window.dispatchEvent(new Event('pagehide'));
    delete window.__botfRecoveryPending;
    await vi.advanceTimersByTimeAsync(1);
    window.history.replaceState({}, '', '/blog/how-to-clean-vinyl-banner?_botf_refresh=123');
    vi.resetModules();
    const next = await import('./siteIssueReporter');
    next.recordIssueAction('route_import_ready');
    await vi.advanceTimersByTimeAsync(900);
    expect(sent().map(x => x.details.routeOutcome)).toEqual(['unavailable', 'reload_requested', 'reload_completed']);
    expect(new Set(sent().map(x => x.id)).size).toBe(1);
    expect(sessionStorage.getItem('bof_asset_reload_v1')).toBeNull();
  });
});
