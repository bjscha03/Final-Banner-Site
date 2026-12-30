import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../public/bof-asset-retry.js', import.meta.url), 'utf8');
const site = 'https://bannersonthefly.com';
const deploy = 'https://6b16dd8062df74b37cac99f1--bannersonthefly.netlify.app';
const asset = '/assets/BlogPostPage-BZ8hk6Pp.js';

function worker(fetch, clientPath) {
  let onFetch;
  const self = {
    location: new URL(site),
    clients: { get: async () => clientPath ? { url: site + clientPath } : undefined },
    addEventListener(type, listener) { if (type === 'fetch') onFetch = listener; },
  };
  runInNewContext(source, { self, URL, fetch });
  return (url = deploy + asset, changes = {}) => {
    const request = {
      url, method: 'GET', destination: 'script', headers: new Headers(),
      signal: new AbortController().signal, ...changes,
    };
    let result;
    onFetch({ request, clientId: 'reader', respondWith(promise) { result = promise; } });
    return { result, request };
  };
}

test('a successful immutable HTTP response passes through untouched', async () => {
  const response = new Response('export default 1');
  const fetch = test.mock.fn(async () => response);
  assert.equal(await worker(fetch)(site + asset).result, response);
  assert.equal(fetch.mock.callCount(), 1);
});

test('network and transient HTTP failures retry the original request once, bypassing the HTTP cache', async () => {
  for (const failure of [new TypeError('Failed to fetch'), ...[500, 502, 503, 504].map(status => new Response('', { status }))]) {
    const success = new Response('export default 1');
    const fetch = test.mock.fn(async () => success);
    fetch.mock.mockImplementationOnce(async () => {
      if (failure instanceof Error) throw failure;
      return failure;
    });
    const { result, request } = worker(fetch)();
    assert.equal(await result, success);
    assert.equal(fetch.mock.callCount(), 2);
    assert.equal(fetch.mock.calls[0].arguments[0], request);
    assert.equal(fetch.mock.calls[1].arguments[0], request);
    assert.equal(fetch.mock.calls[1].arguments[1].cache, 'reload');
  }
});

test('only a rejected anonymous deploy CORS fetch retries without inherited headers', async () => {
  const headers = new Headers({ 'Cache-Control': 'no-cache' });
  const options = { headers, mode: 'cors', credentials: 'same-origin' };
  for (const [url, overrides, firstStatus, clean] of [
    [deploy + asset, {}, 0, true],
    [deploy + asset, { credentials: 'omit' }, 0, true],
    [deploy + asset, {}, 503, false],
    [site + asset, {}, 0, false],
    [deploy + asset, { mode: 'no-cors' }, 0, false],
    [deploy + asset, { credentials: 'include' }, 0, false],
    [deploy + asset, { headers: new Headers({ Authorization: 'fixture' }) }, 0, false],
  ]) {
    const fetch = test.mock.fn(async () => new Response('export default 1'));
    fetch.mock.mockImplementationOnce(async () => {
      if (firstStatus) return new Response('', { status: firstStatus });
      throw new TypeError('Failed to fetch');
    });
    const { request, result } = worker(fetch)(url, { ...options, ...overrides });
    await result;
    assert.equal(fetch.mock.callCount(), 2);
    assert.equal(fetch.mock.calls[0].arguments.length, 1);
    assert.equal(fetch.mock.calls[1].arguments[0], request);
    const init = fetch.mock.calls[1].arguments[1];
    assert.equal(init.cache, 'reload');
    assert.equal('headers' in init, clean);
    if (clean) assert.deepEqual(Object.keys(init.headers), []);
  }
});

test('a persistent failure reaches the caller after one retry', async () => {
  const error = new TypeError('Failed to fetch');
  const fetch = test.mock.fn(async () => { throw error; });
  await assert.rejects(worker(fetch)().result, failure => failure === error);
  assert.equal(fetch.mock.callCount(), 2);
});

test('expired hashes, throttling, server retry instructions and cancellation pass through', async () => {
  for (const response of [new Response('', { status: 404 }), new Response('', { status: 429 }), new Response('', { status: 503, headers: { 'Retry-After': '60' } })]) {
    const fetch = test.mock.fn(async () => response);
    assert.equal(await worker(fetch)().result, response);
    assert.equal(fetch.mock.callCount(), 1);
  }
  const controller = new AbortController();
  const error = new TypeError('disconnected');
  const fetch = test.mock.fn(async () => { controller.abort(); throw error; });
  await assert.rejects(worker(fetch)(deploy + asset, { signal: controller.signal }).result, failure => failure === error);
  assert.equal(fetch.mock.callCount(), 1);
});

test('only complete build scripts and styles on first-party asset origins are intercepted', async () => {
  const fetch = test.mock.fn(async () => new Response(''));
  const dispatch = worker(fetch);
  for (const [url, options] of [
    [site + '/checkout', { destination: 'document' }],
    [site + '/.netlify/functions/create-order', { method: 'POST' }],
    [site + asset, { method: 'HEAD' }], [site + asset, { destination: '' }],
    [site + asset, { destination: 'image' }], [site + asset, { headers: new Headers({ Range: 'bytes=0-99' }) }],
    [site + '/assets/unknown.js'], [site + asset + '?dynamic=1'],
    ['https://js.stripe.com' + asset], [deploy.replace('https:', 'http:') + asset],
    [deploy + ':8080' + asset], [deploy.replace('.app', '.app.example') + asset],
    [deploy.replace('6b16dd8062df74b37cac99f1', 'deploy-preview-730') + asset],
  ]) assert.equal(dispatch(url, options).result, undefined, url);
  assert.equal(fetch.mock.callCount(), 0);
  await dispatch(deploy + '/assets/index-AbCd12_3.css', { destination: 'style' }).result;
  assert.equal(fetch.mock.callCount(), 1);
});

const article = '/blog/banner-grommet-spacing-guide';
const banner = '/google-ads-banner';
const anonymous = { mode: 'cors', credentials: 'same-origin' };

test('all 18 banner modules retry an interrupted body once on the original deploy', async () => {
  const modules = [
    'AIWorkspace', 'sitePolicies', 'HeroDeliveryStatus', 'SpecialtyDesigner', 'productLandingData',
    'productContext', 'ProductVisual', 'useAutomaticFirstOrderDiscount', 'aiAnalytics', 'checkoutPaymentState',
    'ProductionShippingBenefits', 'RealOrdersStrip', 'GoogleAdsBanner', 'grommets', 'specialtyDisplayPrice',
    'useProductFirstOrderOffer', 'RealisticBannerPreview', 'LightProductHero',
  ];
  const calls = new Map();
  const dispatch = worker(async (request, init) => {
    const count = calls.get(request.url) || 0;
    calls.set(request.url, count + 1);
    if (!count) return new Response(new ReadableStream({
      start(controller) { controller.error(new TypeError('interrupted after headers')); },
    }), { status: 200 });
    assert.equal(init.cache, 'reload');
    return new Response('export default 1');
  }, banner + '?product=banner');
  await Promise.all(modules.map(async name => {
    const url = deploy + '/assets/' + name + '-Ab_3-678.js';
    const response = await dispatch(url, anonymous).result;
    assert.equal(await response.text(), 'export default 1');
    assert.equal(calls.get(url), 2);
  }));
});

test('banner checks stay scoped to the page and anonymous deploy modules', async () => {
  const script = '/assets/AIWorkspace-DfJnHaoZ.js';
  for (const [path, url, options, checked] of [
    [banner + '/', deploy + script, {}, true],
    ['/checkout', deploy + script, {}, false],
    [article, deploy + script, {}, false],
    [banner, deploy + asset, {}, false],
    [banner, deploy + '/assets/Checkout-DfJnHaoZ.js', {}, false],
    [banner, site + script, {}, false],
    [banner, deploy + script, { credentials: 'include' }, false],
    [banner, deploy + script, { headers: new Headers({ Authorization: 'fixture' }) }, false],
  ]) {
    const response = new Response('export default 1');
    const clone = test.mock.method(response, 'clone');
    const { result } = worker(async () => response, path)(url, { ...anonymous, ...options });
    assert.equal(await result, response);
    assert.equal(clone.mock.callCount(), Number(checked));
    assert.equal(await response.text(), 'export default 1');
  }
});

test('only anonymous article modules on an article document are checked before delivery', async () => {
  for (const [path, url, options, checked] of [
    [article + '/?via=blog', deploy + asset, {}, true],
    [undefined, deploy + asset, {}, false],
    ['/checkout', deploy + '/assets/index-BKD8Dact.js', {}, false],
    [article, deploy + '/assets/Design-AbCd12_3.js', {}, false],
    [article, site + asset, {}, false],
    [article, deploy + asset, { mode: 'no-cors' }, false],
    [article, deploy + asset, { credentials: 'include' }, false],
    [article, deploy + asset, { headers: new Headers({ Authorization: 'fixture' }) }, false],
  ]) {
    const response = new Response('export default 1');
    const clone = test.mock.method(response, 'clone');
    const fetch = test.mock.fn(async () => response);
    const { result } = worker(fetch, path)(url, { ...anonymous, ...options });
    assert.equal(await result, response);
    assert.equal(clone.mock.callCount(), Number(checked));
    assert.equal(await response.text(), 'export default 1');
    assert.equal(fetch.mock.callCount(), 1);
  }
});

test('large scripts continue streaming once the decoded byte limit is reached', { timeout: 5000 }, async () => {
  for (const [page, file, limit] of [
    [article, 'index-DDZTlfaa.js', 64 * 1024],
    [article, 'posts-Bz8RQUGN.js', 2 * 1024 * 1024],
    [banner, 'AIWorkspace-DfJnHaoZ.js', 96 * 1024],
    [banner, 'GoogleAdsBanner-Ab_3-678.js', 384 * 1024],
    [banner, 'SpecialtyDesigner-wIWvbin1.js', 384 * 1024],
  ]) {
    let stream;
    const response = new Response(new ReadableStream({
      start(controller) {
        stream = controller;
        controller.enqueue(new Uint8Array(limit));
      },
    }));
    const fetch = test.mock.fn(async () => response);
    const { result } = worker(fetch, page)(deploy + '/assets/' + file, anonymous);
    assert.equal(await result, response);
    stream.enqueue(new Uint8Array([42]));
    stream.close();
    assert.equal((await response.arrayBuffer()).byteLength, limit + 1);
    assert.equal(fetch.mock.callCount(), 1);
  }
});
