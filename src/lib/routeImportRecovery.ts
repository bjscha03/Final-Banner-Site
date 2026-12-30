import { handleChunkFailureLocally, isChunkLoadFailure, refreshFailedChunkAssets } from './chunkRecovery';
import { prepareRouteAssets } from './coldRouteAssets';
import { traceRoute } from './assetTrace';
import { recoverChangedRelease } from './assetRelease';

export const ROUTE_IMPORT_ATTEMPTS = 3;
export const ROUTE_IMPORT_TIMEOUT_MS = 20_000;

export class RouteImportTimeout extends Error {
  constructor(
    readonly attempt = 0,
    readonly timeoutMs = ROUTE_IMPORT_TIMEOUT_MS,
    readonly durationMs = timeoutMs,
    readonly stage: 'import' | 'retry_backoff' = 'import',
  ) { super('The page connection timed out.'); this.name = 'RouteImportTimeout'; }
}

export const isRecoverableRouteFailure = (error: unknown): boolean =>
  error instanceof RouteImportTimeout || isChunkLoadFailure(error);

function aborted(): DOMException { return new DOMException('Route was left', 'AbortError'); }

function bounded<T>(work: Promise<T>, milliseconds: number, signal: AbortSignal, attempt: number, stage: 'import' | 'retry_backoff' = 'import'): Promise<T> {
  return new Promise((resolve, reject) => {
    const startedAt = performance.now();
    const cancel = () => finish(() => reject(aborted()));
    let settled = false;
    const finish = (complete: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      complete();
    };
    const timer = setTimeout(() => finish(() => {
      const error = new RouteImportTimeout(attempt, milliseconds, Math.max(0, performance.now() - startedAt), stage);
      // A locally generated deadline is handled by the same route recovery
      // path as a failed chunk. Preserve that fact in the issue diagnostics.
      handleChunkFailureLocally(error);
      reject(error);
    }), milliseconds);
    signal.addEventListener('abort', cancel, { once: true });
    work.then(value => finish(() => resolve(value)), error => finish(() => reject(error)));
    if (signal.aborted) cancel();
  });
}

/** Retry network/module-load failures, never evaluation or rendering bugs.
 * React.lazy caches rejection, so the route owns this promise and can start
 * a fresh attempt after a manual retry or after navigating away and back.
 */
export async function loadRouteWithRecovery<T>(
  load: () => Promise<T>,
  signal: AbortSignal,
  onAttempt: (attempt: number) => void = () => {},
  refresh: (signal: AbortSignal, attempt: number) => Promise<void | boolean> =
    (signal, attempt) => refreshFailedChunkAssets(window, signal, attempt),
): Promise<T> {
  const routeUrl = typeof window === 'undefined' ? undefined : window.location.href;
  // The worker can retry a transient fetch only before import() sees it.
  // The head script bounds this shared wait even if registration stalls.
  if (typeof window !== 'undefined' && window.__botfAssetRetryReady) await window.__botfAssetRetryReady;
  if (signal.aborted) throw aborted();
  const preparing = prepareRouteAssets();
  if (preparing) await preparing;
  for (let attempt = 0; attempt < ROUTE_IMPORT_ATTEMPTS; attempt++) {
    if (signal.aborted) throw aborted();
    traceRoute(attempt + 1, 'started');
    onAttempt(attempt);
    try {
      // Attach the handler to the actual import as well as the timeout race.
      // A late rejection after timeout/unmount must not trigger a global reload.
      const work = Promise.resolve().then(load).then(result => {
        if (!signal.aborted) traceRoute(attempt + 1, 'ready');
        return result;
      }).catch(error => {
        if (isChunkLoadFailure(error)) handleChunkFailureLocally(error);
        throw error;
      });
      return await bounded(work, ROUTE_IMPORT_TIMEOUT_MS, signal, attempt);
    } catch (error) {
      if (signal.aborted) { traceRoute(attempt + 1, 'aborted'); throw aborted(); }
      traceRoute(attempt + 1, error instanceof RouteImportTimeout ? 'timeout' : 'failed');
      if (!isRecoverableRouteFailure(error)) throw error;
      if (attempt === ROUTE_IMPORT_ATTEMPTS - 1) {
        // A late *pending* import can still succeed. Only a rejected module
        // graph warrants checking whether a different release can repair it.
        if (routeUrl && isChunkLoadFailure(error)) void recoverChangedRelease(routeUrl, signal);
        throw error;
      }
      // A short backoff avoids hammering a weak connection. Refresh only
      // observed build assets before importing again (no blob/eval rewriting).
      await bounded(new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1))), 2000, signal, attempt, 'retry_backoff');
      await refresh(signal, attempt + 1);
    }
  }
  throw new Error('Unreachable route import state');
}
