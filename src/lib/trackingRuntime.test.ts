// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://bannersonthefly.com/google-ads-banner"}
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers(); localStorage.clear(); sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 202 })));
});
afterEach(() => {
  delete window.gtag; delete window.fbq; delete window.clarity; delete window.lintrk;
  vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals();
});

it.each([
  ['google_tag', 'gtag', 'sendGtag'], ['meta_pixel', 'fbq', 'sendMeta'],
  ['clarity', 'clarity', 'sendClarity'], ['linkedin', 'lintrk', 'sendLinkedIn'],
] as const)('contains a throwing %s integration and records its boundary without arguments', async (provider, method, name) => {
  const runtime = await import('./trackingRuntime');
  const callback = vi.fn(() => { throw new TypeError('synthetic SDK failure'); });
  window[method] = callback;
  expect(runtime[name]('track', 'fixture', { email: 'private@example.com', token: 'private-payment-token' })).toBe(false);
  expect(window[method]).toBe(callback); // No SDK monkey-patching.
  await vi.advanceTimersByTimeAsync(1);
  const report = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
  expect(report.details).toMatchObject({ phase: 'analytics_call', provider, method, scriptAttribution: 'integration_call', errorName: 'TypeError' });
  expect(JSON.stringify(report)).not.toContain('private');
});
