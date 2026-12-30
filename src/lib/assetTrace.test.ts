// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://bannersonthefly.com/google-ads-banner"}
import { afterEach, expect, it, vi } from 'vitest';

const host = '6b33cecd1f3082f3a57b4451--bannersonthefly.netlify.app';
const path = '/assets/AIWorkspace-DfJnHaoZ.js';
const version = 'asset-retry-v3';
const interrupted = { type: 'bof-asset-attempts', version, host, path, attempts: [
  { stage: 'body', status: 200, bytes: 125 }, { stage: 'headers', status: 200, bytes: null },
] };

async function setup(controlled = true) {
  const worker = { postMessage: vi.fn() };
  const workers = Object.assign(new EventTarget(), { controller: controlled ? worker : null });
  vi.stubGlobal('navigator', { serviceWorker: workers });
  const send = (data: unknown, source = worker) =>
    workers.dispatchEvent(Object.assign(new Event('message'), { source, data }));
  const api = await import('./assetTrace');
  const update = vi.fn();
  api.installAssetTrace(update);
  api.installAssetTrace();
  api.beginAssetTrace();
  return { ...api, worker, workers, send, update };
}

afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/google-ads-banner');
});

it('correlates an interrupted body and worker retry, without treating headers as a complete response', async () => {
  const { worker, send, update, getAssetTrace } = await setup();
  expect(worker.postMessage).toHaveBeenCalledWith({ type: 'bof-asset-worker-probe' });
  send(interrupted, { postMessage: vi.fn() });
  send({ ...interrupted, version: 'invalid' });
  expect(getAssetTrace()).toEqual({ swControlled: true, swVersion: 'unknown' });
  send(interrupted);
  await Promise.resolve();
  expect(update).toHaveBeenCalledTimes(1);
  expect(getAssetTrace()).toEqual({ swControlled: true, swVersion: version,
    assetTrace: `${host} ${path} worker 1 body 200 125\n${host} ${path} worker 2 headers 200 ?` });
});

it('retains first-request control and warmup history across late worker takeover and route retries', async () => {
  const t = await setup(false);
  t.traceRequest(`https://${host}${path}?token=hidden#fragment`, 'warmup', 1, 'network');
  t.workers.controller = t.worker;
  t.workers.dispatchEvent(new Event('controllerchange'));
  expect(t.worker.postMessage).toHaveBeenCalledTimes(1);
  t.send({ type: 'bof-asset-worker-ready', version });
  t.traceRequest(`https://${host}${path}`, 'warmup', 2, 'complete', 200, 67641);
  t.beginAssetTrace();
  t.traceRoute(1, 'started');
  t.traceRoute(1, 'failed');
  t.traceRequest(path, 'refresh', 1, 'complete', 200, 67641);
  t.traceRoute(2, 'ready');
  expect(t.getAssetTrace()).toEqual({ swControlled: false, swVersion: version,
    routeAttempts: '1 failed\n2 ready', assetTrace: [
      `${host} ${path} warmup 1 network 0 ?`, `${host} ${path} warmup 2 complete 200 67641`,
      `bannersonthefly.com ${path} refresh 1 complete 200 67641`,
    ].join('\n') });
  window.history.pushState({}, '', '/blog/banner');
  expect(t.getAssetTrace()).toEqual({});
  t.beginAssetTrace();
  expect(t.getAssetTrace()).toEqual({ swControlled: true, swVersion: 'unknown' });
});

it('discards malformed and unrelated request details and preserves failures under pressure', async () => {
  const t = await setup();
  for (const url of [`https://other.example${path}`, `https://user:password@${host}${path}`, '/uploads/file.jpg',
    '/assets/secret-12345678.js', '/assets/invalid.js', 'http://[']) t.traceRequest(url, 'resource', 1, 'error');
  t.send({ ...interrupted, path: path + '?secret' });
  t.send({ ...interrupted, attempts: [{ stage: 'body', status: 200, bytes: -1 }] });
  expect(t.getAssetTrace().assetTrace).toBeUndefined();
  t.send(interrupted);
  for (let i = 0; i < 150; i++) t.send({ ...interrupted, path: `/assets/helper${i}-abcdefgh.js`,
    attempts: [{ stage: 'headers', status: 200, bytes: null }] });
  const trace = t.getAssetTrace().assetTrace!;
  expect(trace.split('\n').length).toBeLessThanOrEqual(80);
  expect(trace.length).toBeLessThanOrEqual(8500);
  expect(trace).toContain(`${path} worker 1 body 200 125`);
  expect(trace).toContain(`${path} worker 2 headers 200 ?`);
  expect(trace).toContain('helper149-');
});

it('continues without worker access or an operational observer', async () => {
  vi.stubGlobal('navigator', { get serviceWorker() { throw new Error('unavailable'); } });
  const t = await import('./assetTrace');
  t.installAssetTrace(() => { throw new Error('unavailable'); });
  t.beginAssetTrace();
  t.traceRoute(1, 'timeout');
  t.traceRoute(1, 'aborted');
  await Promise.resolve();
  expect(t.getAssetTrace()).toEqual({ swControlled: false, swVersion: 'unknown', routeAttempts: '1 timeout' });
});

it('does not attribute a later worker version to a controller that never answered', async () => {
  const t = await setup();
  const replacement = { postMessage: vi.fn() };
  t.workers.controller = replacement;
  t.workers.dispatchEvent(new Event('controllerchange'));
  t.send({ type: 'bof-asset-worker-ready', version }, replacement);
  expect(t.getAssetTrace()).toEqual({ swControlled: true, swVersion: 'unknown' });
});
