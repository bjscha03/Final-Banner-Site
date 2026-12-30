import { afterEach, expect, it, vi } from 'vitest';

const base = 'https://6b33cecd1f3082f3a57b4451--bannersonthefly.netlify.app/';
const banner = 'assets/AIWorkspace-DfJnHaoZ.js';
const article = 'assets/BlogPostPage-CHuLe73V.js';
const js = (body: BodyInit) => new Response(body, { headers: { 'Content-Type': 'application/javascript; charset=utf-8' } });

async function visit(path = '/google-ads-banner', files = [banner]) {
  const worker = { controller: null as object | null };
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal('window', { location: new URL(path, 'https://bannersonthefly.com') });
  vi.stubGlobal('navigator', { serviceWorker: worker });
  vi.stubGlobal('document', { getElementById: (id: string) => id === 'bof-route-assets' ? {
    textContent: JSON.stringify({ GoogleAdsBanner: files, BlogPostPage: [article] }),
  } : null });
  vi.stubGlobal('fetch', request);
  const { prepareRouteAssets } = await import('./coldRouteAssets');
  const { getAssetTrace } = await import('./assetTrace');
  return { request, worker, prepareRouteAssets, getAssetTrace };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); });

it('shares speculative warmup with React even if worker control arrives between them', async () => {
  const t = await visit();
  let finish!: () => void;
  t.request.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(js('done')); }));
  const speculative = t.prepareRouteAssets(base);
  expect(speculative).toBeInstanceOf(Promise);
  t.worker.controller = {};
  expect(t.prepareRouteAssets(base)).toBe(speculative);
  finish();
  await speculative;
  expect(t.request).toHaveBeenCalledTimes(1);
  expect(t.getAssetTrace()).toMatchObject({ swControlled: false, assetTrace: expect.stringContaining('warmup 1 complete 200 4') });
});

it('reads through a post-200 interruption and retries once on the identical deploy URL when worker access is denied', async () => {
  const t = await visit('/blog/how-to-clean-vinyl-banner');
  vi.stubGlobal('navigator', { get serviceWorker() { throw new Error('Storage denied'); } });
  let first = true;
  const broken = new ReadableStream({
    pull(controller) {
      if (!first) return controller.error(new TypeError('interrupted'));
      first = false;
      controller.enqueue(new Uint8Array(3));
    },
  });
  t.request.mockResolvedValueOnce(js(broken)).mockResolvedValueOnce(js('complete'));
  await t.prepareRouteAssets(base);
  const options = { mode: 'cors', credentials: 'same-origin', redirect: 'error' };
  expect(t.request.mock.calls).toEqual([
    [base + article, expect.objectContaining({ ...options, cache: 'default' })],
    [base + article, expect.objectContaining({ ...options, cache: 'reload' })],
  ]);
  expect(t.getAssetTrace().assetTrace).toBe([
    `${new URL(base).host} /${article} warmup 1 body 200 3`,
    `${new URL(base).host} /${article} warmup 2 complete 200 8`,
  ].join('\n'));
});

it.each([
  ['controlled', '/google-ads-banner', [banner], base],
  ['checkout', '/checkout', [banner], base],
  ['untrusted origin', '/google-ads-banner', [banner], 'https://example.com/'],
  ['foreign script', '/google-ads-banner', [banner, 'https://example.com/' + banner], base],
  ['oversized list', '/google-ads-banner', Array.from({ length: 65 }, (_, i) => `assets/file${i}-abcdefgh.js`), base],
] as const)('skips cold-start work for %s', async (reason, path, files, origin) => {
  const t = await visit(path, [...files]);
  if (reason === 'controlled') t.worker.controller = {};
  await t.prepareRouteAssets(origin);
  expect(t.request).not.toHaveBeenCalled();
});

it.each([
  ['missing', () => new Response(null, { status: 404 }), 1],
  ['abort', () => { throw new DOMException('cancelled', 'AbortError'); }, 1],
  ['Retry-After', () => new Response(null, { status: 503, headers: { 'Retry-After': '20' } }), 1],
  ['HTML fallback', () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }), 1],
  ['persistent gateway failure', () => new Response(null, { status: 502 }), 2],
] as const)('limits attempts and releases the native import for %s', async (_label, response, count) => {
  const t = await visit();
  t.request.mockImplementation(async () => response());
  await expect(t.prepareRouteAssets(base)).resolves.toBeUndefined();
  expect(t.request).toHaveBeenCalledTimes(count);
});

it('releases both callers at the deadline even if a stalled body reader ignores abort', async () => {
  const t = await visit();
  vi.useFakeTimers();
  t.request.mockResolvedValueOnce(js(new ReadableStream()));
  const released = vi.fn();
  t.prepareRouteAssets(base)!.then(released);
  t.prepareRouteAssets(base)!.then(released);
  await vi.advanceTimersByTimeAsync(2999);
  expect(released).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(t.request.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(released).toHaveBeenCalledTimes(2);
  expect(t.request).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
