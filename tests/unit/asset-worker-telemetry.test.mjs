import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../public/bof-asset-retry.js', import.meta.url), 'utf8');
const site = 'https://bannersonthefly.com';
const deploy = 'https://6b33cecd1f3082f3a57b4451--bannersonthefly.netlify.app';
const article = '/assets/BlogPostPage-CHuLe73V.js';
const other = '/assets/Design-AbCd12_3.js';
const version = 'asset-retry-v4';

function worker(fetch, lookup) {
  const listeners = {};
  const messages = [];
  const client = {
    type: 'window', url: site + '/blog/how-to-clean-vinyl-banner?private=unrelated',
    postMessage(data) { messages.push(structuredClone(data)); },
  };
  const self = {
    location: new URL(site),
    clients: { get: lookup || (async id => id === 'reader' ? client : undefined) },
    addEventListener(type, listener) { listeners[type] = listener; },
  };
  runInNewContext(source, { self, URL, fetch });
  const dispatch = (url = deploy + article, overrides = {}, clientId = 'reader') => {
    const pending = [];
    const request = {
      url, method: 'GET', destination: 'script', mode: 'cors', credentials: 'same-origin',
      headers: new Headers(), signal: new AbortController().signal, ...overrides,
    };
    let response;
    listeners.fetch({
      clientId, request,
      waitUntil(work) { pending.push(work); },
      respondWith(work) { response = work; },
    });
    return { response, notified: Promise.all(pending) };
  };
  return { dispatch, messages, client, probe: listeners.message };
}

test('only the probing window gets the running worker version', () => {
  const { probe, messages, client } = worker();
  const data = { type: 'bof-asset-worker-probe' };
  probe({ data, source: { ...client, type: 'worker' } });
  probe({ data: { type: 'unrelated' }, source: client });
  probe({ data, source: null });
  probe({ data, source: client });
  assert.deepEqual(messages, [{ type: 'bof-asset-worker-ready', version }]);
});

async function assertInterruptedBody(page, path) {
  const first = new Response('partial');
  let reads = 0;
  // Deterministically expose one decoded chunk before the read rejects.
  test.mock.method(first, 'clone', () => ({ body: { getReader: () => ({
    async read() {
      if (reads++) throw new TypeError('private network error');
      return { done: false, value: new Uint8Array(7) };
    },
  }) } }));
  const second = new Response('export default 1');
  const clone = test.mock.method(second, 'clone');
  const fetch = test.mock.fn(async () => second);
  fetch.mock.mockImplementationOnce(async () => first);
  const { dispatch, messages, client } = worker(fetch);
  client.url = site + page;
  const { response, notified } = dispatch(deploy + path);
  assert.equal(await response, second);
  await notified;
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(fetch.mock.calls[1].arguments[1].cache, 'reload');
  assert.equal(clone.mock.callCount(), 0);
  assert.equal(second.bodyUsed, false);
  assert.deepEqual(messages, [{
    type: 'bof-asset-attempts', version, host: new URL(deploy).host, path,
    attempts: [{ stage: 'body', status: 200, bytes: 7 }, { stage: 'headers', status: 200, bytes: null }],
  }]);
}

test('an interrupted article body records observed bytes, with only headers known on retry', () =>
  assertInterruptedBody('/blog/how-to-clean-vinyl-banner?private=unrelated', article));

test('an interrupted banner module records observed bytes, with only headers known on retry', () =>
  assertInterruptedBody('/google-ads-banner?product=banner', '/assets/AIWorkspace-DfJnHaoZ.js'));

test('records EOF or the existing body limit, without delaying streamed responses', { timeout: 3000 }, async () => {
  const large = '/assets/index-AbCd12_3.js';
  let close;
  const limited = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(65536));
      close = () => controller.close();
    },
  }));
  const { dispatch, messages } = worker(async request => request.url.endsWith(large) ? limited : new Response('é'));
  const success = dispatch();
  const stopped = dispatch(deploy + large);
  await Promise.all([success.notified, stopped.notified]);
  assert.equal(await stopped.response, limited);
  close();
  assert.equal((await (await success.response).text()), 'é');
  assert.equal((await limited.arrayBuffer()).byteLength, 65536);
  assert.deepEqual(messages.find(m => m.path === article).attempts, [{ stage: 'complete', status: 200, bytes: 2 }]);
  assert.deepEqual(messages.find(m => m.path === large).attempts, [{ stage: 'limit', status: 200, bytes: 65536 }]);
});

test('network, HTTP, and abort outcomes stay isolated for concurrent requests and tabs', async () => {
  const error = new TypeError('private transport detail');
  const abort = new DOMException('navigation', 'AbortError');
  const gone = '/assets/Expired-CHuLe73V.js';
  const { dispatch, messages } = worker(async (request, init) => {
    if (request.url.endsWith(other)) throw abort;
    if (request.url.endsWith(gone)) return new Response('', { status: 404 });
    if (init) throw error;
    return new Response('', { status: 503 });
  });
  const fail = dispatch();
  const cancel = dispatch(site + other);
  const missing = dispatch(deploy + gone);
  const separate = dispatch(deploy + gone, {}, 'other-window');
  await assert.rejects(fail.response, e => e === error);
  await assert.rejects(cancel.response, e => e === abort);
  assert.equal((await missing.response).status, 404);
  await Promise.all([fail.notified, cancel.notified, missing.notified, separate.notified]);
  assert.equal(messages.length, 3);
  assert.deepEqual(messages.find(m => m.path === article).attempts, [
    { stage: 'headers', status: 503, bytes: null }, { stage: 'network', status: 0, bytes: null },
  ]);
  const aborted = messages.find(m => m.path === other);
  assert.equal(aborted.host, 'bannersonthefly.com');
  assert.deepEqual(aborted.attempts, [{ stage: 'abort', status: 0, bytes: null }]);
  assert.deepEqual(messages.find(m => m.path === gone).attempts, [{ stage: 'headers', status: 404, bytes: null }]);
});

test('a streamed script is delivered before the diagnostic client lookup completes or fails', { timeout: 3000 }, async () => {
  let rejectLookup;
  const lookup = new Promise((_, reject) => { rejectLookup = reject; });
  const original = new Response('export default 42');
  const clone = test.mock.method(original, 'clone');
  const { dispatch, messages } = worker(async () => original, () => lookup);
  const { response, notified } = dispatch(deploy + other);
  assert.equal(await response, original);
  rejectLookup(new Error('client gone'));
  await notified;
  assert.equal(clone.mock.callCount(), 0);
  assert.deepEqual(messages, []);
});

test('only bounded public hashed scripts are reported, without headers, query strings or sensitive paths', async () => {
  const { dispatch, messages } = worker(async () => new Response('export default 1'));
  for (const [url, options, id] of [
    [deploy + article + '?private=token'], ['https://other.example' + article],
    [deploy + article, { headers: new Headers({ Authorization: 'Bearer private' }) }],
    [deploy + article, { headers: new Headers({ Range: 'bytes=0-12' }) }],
    [site + '/assets/secret-AbCd12_3.js'], [site + '/assets/' + 'x'.repeat(132) + '-AbCd12_3.js'],
    [site + '/assets/App-AbCd12_3.css', { destination: 'style' }],
    [site + '/.netlify/functions/uploads'], [site + other, {}, ''],
  ]) {
    const { response, notified } = dispatch(url, options, id);
    await Promise.all([response, notified]);
  }
  assert.deepEqual(messages, []);
});
