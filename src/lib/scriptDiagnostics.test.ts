// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://bannersonthefly.com/google-ads-banner"}
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers(); localStorage.clear(); sessionStorage.clear();
  document.head.querySelectorAll('script').forEach(script => script.remove());
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 202 })));
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const reports = () => vi.mocked(fetch).mock.calls.map(call => JSON.parse(call[1]!.body as string));

it('recognizes public vendor and BOF sources without keeping queries or credentials', async () => {
  const { describeScriptSource } = await import('./scriptDiagnostics');
  expect(describeScriptSource('')).toBeUndefined();
  expect(describeScriptSource('https://scripts.clarity.ms/0.8.59/clarity.js?email=private@example.com')).toEqual({
    scriptProvider: 'clarity', scriptHost: 'scripts.clarity.ms', scriptPath: '/0.8.59/clarity.js',
  });
  expect(describeScriptSource('https://6b18f963c1a1ff7c0d084c46--bannersonthefly.netlify.app/assets/index-a.js')?.scriptProvider).toBe('bof');
  expect(describeScriptSource('https://js.stripe.com/v3/')).toMatchObject({ scriptProvider: 'stripe' });
  expect(describeScriptSource('https://www.paypal.com/sdk/js?client-token=private')).toMatchObject({ scriptProvider: 'paypal', scriptPath: '/sdk/js' });
  for (const src of ['https://evil.example/private.js', 'data:text/javascript,secret', 'https://js.stripe.com/v3/cs_live_private/foo.js']) {
    expect(describeScriptSource(src)).toBeUndefined();
  }
});

it('retains attribution through the same schema used at server ingestion and rejects forged paths', async () => {
  const { issueDetails } = await import('./siteIssueSchema');
  const valid = { scriptAttribution: 'browser_source', scriptProvider: 'clarity', scriptHost: 'scripts.clarity.ms', scriptPath: '/0.8.59/clarity.js', line: 2, column: 7 };
  expect(issueDetails(issueDetails(valid))).toEqual(valid);
  for (const forged of [{ ...valid, scriptPath: '/0.8.59/clarity.js?token=secret' }, { ...valid, scriptHost: 'evil.example' }, { ...valid, scriptProvider: 'stripe' }]) {
    expect(issueDetails(forged).scriptPath).toBeUndefined();
    expect(issueDetails(forged).scriptAttribution).toBeUndefined();
  }
});

it('bounds and validates script evidence without copying arbitrary fields', async () => {
  const { issueDetails } = await import('./siteIssueSchema');
  const entry = { scriptProvider: 'google_tag', scriptHost: 'www.googletagmanager.com', scriptPath: '/gtag/js', cors: 'anonymous', state: 'loaded', ageMs: 1.4, cookie: 'private' };
  const details = issueDetails({ scriptLoadEvents: JSON.stringify(Array(12).fill(entry)), scriptInventory: JSON.stringify([{ ...entry, scriptPath: '/gtag/js?token=private' }]) });
  expect(JSON.parse(String(details.scriptLoadEvents))).toHaveLength(8);
  expect(JSON.parse(String(details.scriptLoadEvents))[0].ageMs).toBe(1);
  expect(details.scriptLoadEvents).not.toContain('private');
  expect(details.scriptInventory).toBe('[]');
});

it('keeps opaque attribution unknown even with one recently loaded vendor, and preserves deduplication', async () => {
  const { reportPageIssue } = await import('./siteIssueReporter');
  const { recordScriptLoading } = await import('./scriptDiagnostics');
  const script = document.createElement('script'); script.src = 'https://connect.facebook.net/en_US/fbevents.js?token=private';
  document.head.appendChild(script); recordScriptLoading(script);
  reportPageIssue('page_error', 'Script error.', '', 0, 0);
  await vi.advanceTimersByTimeAsync(1);
  const first = reports()[0].details;
  expect(first).toMatchObject({ scriptAttribution: 'unknown', recovery: 'browser_details_withheld', line: 0, column: 0 });
  expect(first.scriptProvider).toBeUndefined(); expect(first.scriptPath).toBeUndefined();
  expect(JSON.parse(first.scriptInventory)[0]).toMatchObject({ scriptProvider: 'meta_pixel', cors: 'unset', state: 'loading' });
  expect(JSON.stringify(first)).not.toContain('private');
  await vi.advanceTimersByTimeAsync(500);
  reportPageIssue('page_error', 'Script error.', '', 0, 0);
  await vi.advanceTimersByTimeAsync(1);
  expect(reports()).toHaveLength(1); // Changing evidence ages do not defeat dedup.
  await vi.advanceTimersByTimeAsync(6000);
  reportPageIssue('page_error', 'Script error.', '', 0, 0);
  await vi.advanceTimersByTimeAsync(1);
  expect(reports()).toHaveLength(2);
});

it('does not attribute an unknown top frame to its recognized BOF caller', async () => {
  const { reportPageIssue } = await import('./siteIssueReporter');
  const error = new Error('vendor failure');
  error.stack = 'Error: vendor failure\n at fail (https://unknown.example/private.js:2:4)\n at caller (https://bannersonthefly.com/assets/index.js:10:20)';
  reportPageIssue('page_error', error);
  await vi.advanceTimersByTimeAsync(1);
  expect(reports()[0].details.scriptAttribution).toBe('unknown');
  expect(reports()[0].details.scriptProvider).toBeUndefined();
  expect(reports()[0].details.source).toBeUndefined();
});

it('keeps browser-named third-party errors instead of dropping them', async () => {
  const { installSiteIssueMonitoring } = await import('./siteIssueReporter');
  installSiteIssueMonitoring();
  window.dispatchEvent(new ErrorEvent('error', { message: 'named vendor failure', error: new TypeError('named vendor failure'),
    filename: 'https://scripts.clarity.ms/0.8.59/clarity.js?token=private', lineno: 2, colno: 7 }));
  await vi.advanceTimersByTimeAsync(1);
  expect(reports()[0].details).toMatchObject({ scriptAttribution: 'browser_source', scriptProvider: 'clarity', scriptHost: 'scripts.clarity.ms', scriptPath: '/0.8.59/clarity.js', line: 2, column: 7 });
  expect(JSON.stringify(reports()[0])).not.toContain('private');
});
