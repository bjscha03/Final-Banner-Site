import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadRouteWithRecovery, RouteImportTimeout, ROUTE_IMPORT_TIMEOUT_MS } from './routeImportRecovery';

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const failure = () => new TypeError('Importing a module script failed.');

const shell = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const workerScript = shell.match(/<script id="botf-asset-retry">([\s\S]*?)<\/script>/)![1];
const deploy = 'https://6b18f963c1a1ff7c0d084c46--bannersonthefly.netlify.app/';

function coldVisit(registration: Promise<unknown>, controlled = false, base = deploy) {
  const workers = Object.assign(new EventTarget(), {
    register: vi.fn(() => registration),
    controller: controlled ? {} : null,
  });
  const window = { isSecureContext: true, location: { href: 'https://bannersonthefly.com/blog/banner-installation-hanging-guide' } };
  vi.stubGlobal('window', window);
  runInNewContext(workerScript.replace('%BASE_URL%', base), {
    window, navigator: { serviceWorker: workers }, setTimeout, clearTimeout,
  });
  return workers;
}

it('starts the first article import after worker control, even when registration resolves earlier', async () => {
  const workers = coldVisit(Promise.resolve());
  expect(workers.register).toHaveBeenCalledWith('/bof-asset-retry.js', { updateViaCache: 'none' });
  const load = vi.fn(async () => 'article');
  const result = loadRouteWithRecovery(load, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(150);
  expect(load).not.toHaveBeenCalled();
  workers.controller = {};
  workers.dispatchEvent(new Event('controllerchange'));
  expect(await result).toBe('article');
  expect(load).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('uses one bounded startup wait and respects navigation while waiting', async () => {
  coldVisit(new Promise(() => {}));
  const controller = new AbortController();
  const abandoned = vi.fn();
  const cancelled = loadRouteWithRecovery(abandoned, controller.signal);
  const assertion = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  controller.abort();
  await vi.advanceTimersByTimeAsync(400);
  const load = vi.fn(async () => 'article');
  const result = loadRouteWithRecovery(load, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(100);
  await assertion;
  expect(abandoned).not.toHaveBeenCalled();
  expect(load).toHaveBeenCalledOnce();
  expect(await result).toBe('article');
});

it.each([
  ['denied registration', () => coldVisit(Promise.reject(new Error('Storage denied'))), 1],
  ['already controlled', () => coldVisit(new Promise(() => {}), true), 1],
  ['local build', () => coldVisit(new Promise(() => {}), false, '/'), 0],
] as const)('proceeds immediately on %s', async (_case, setup, registrations) => {
  const workers = setup();
  const load = vi.fn(async () => 'article');
  const result = loadRouteWithRecovery(load, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(0);
  expect(workers.register).toHaveBeenCalledTimes(registrations);
  expect(load).toHaveBeenCalledOnce();
  expect(await result).toBe('article');
  expect(vi.getTimerCount()).toBe(0);
});

it('recovers transient dependency failures with bounded retries and an asset-cache refresh', async () => {
  const module = { default: () => null };
  const load = vi.fn().mockRejectedValueOnce(failure()).mockRejectedValueOnce(failure()).mockResolvedValue(module);
  const attempt = vi.fn(); const refresh = vi.fn(async () => {});
  const result = loadRouteWithRecovery(load, new AbortController().signal, attempt, refresh);
  await vi.runAllTimersAsync();
  expect(await result).toBe(module);
  expect(attempt.mock.calls.flat()).toEqual([0, 1, 2]);
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(load).toHaveBeenCalledTimes(3);
});

it('stops after three unavailable imports and permits a fresh manual attempt', async () => {
  const error = failure(); const load = vi.fn().mockRejectedValue(error);
  const refresh = vi.fn(async () => {});
  const result = loadRouteWithRecovery(load, new AbortController().signal, undefined, refresh);
  const assertion = expect(result).rejects.toBe(error);
  await vi.runAllTimersAsync(); await assertion;
  expect(load).toHaveBeenCalledTimes(3);
  load.mockResolvedValue({ default: () => null });
  await expect(loadRouteWithRecovery(load, new AbortController().signal, undefined, refresh)).resolves.toHaveProperty('default');
  expect(load).toHaveBeenCalledTimes(4);
});

it('does not retry application or parse errors', async () => {
  const error = new SyntaxError('Unexpected token'); const load = vi.fn().mockRejectedValue(error);
  const refresh = vi.fn(async () => {});
  await expect(loadRouteWithRecovery(load, new AbortController().signal, undefined, refresh)).rejects.toBe(error);
  expect(load).toHaveBeenCalledOnce(); expect(refresh).not.toHaveBeenCalled();
});

it('bounds a stalled import instead of leaving an endless loading state', async () => {
  const load = vi.fn(() => new Promise(() => {}));
  const result = loadRouteWithRecovery(load, new AbortController().signal, undefined, async () => {});
  const assertion = expect(result).rejects.toBeInstanceOf(RouteImportTimeout);
  await vi.advanceTimersByTimeAsync(3 * ROUTE_IMPORT_TIMEOUT_MS + 1000); await assertion;
  expect(load).toHaveBeenCalledTimes(3);
});

it('stops retrying when the shopper leaves the route', async () => {
  const controller = new AbortController(); const load = vi.fn().mockRejectedValue(failure());
  const refresh = vi.fn(async () => {});
  const result = loadRouteWithRecovery(load, controller.signal, undefined, refresh);
  const assertion = expect(result).rejects.toMatchObject({ name: 'AbortError' });
  await vi.advanceTimersByTimeAsync(100);
  controller.abort(); await vi.runAllTimersAsync(); await assertion;
  expect(load).toHaveBeenCalledOnce(); expect(refresh).not.toHaveBeenCalled();
});

it('does not start an already-cancelled load', async () => {
  const controller = new AbortController(); controller.abort(); const load = vi.fn();
  await expect(loadRouteWithRecovery(load, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(load).not.toHaveBeenCalled();
});
