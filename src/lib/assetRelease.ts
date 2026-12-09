import { attemptChunkRecovery, isChunkRecoveryPending } from './chunkRecovery';

/** Consult the active site's release only after an actual module rejection.
 * Continue showing the usable error UI while checking. The marker supplies an
 * identity, never a navigation URL or code to execute. */
export async function recoverChangedRelease(
  failedRouteUrl: string,
  routeSignal: AbortSignal,
  documentRelease: string | undefined = import.meta.env.VITE_ASSET_RELEASE,
): Promise<void> {
  if (!documentRelease || routeSignal.aborted || failedRouteUrl !== window.location.href || isChunkRecoveryPending()) return;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  routeSignal.addEventListener('abort', cancel, { once: true });
  const deadline = window.setTimeout(cancel, 2500);
  try {
    const response = await window.fetch('/asset-release.json', {
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return;
    const { release } = await response.json();
    if (typeof release !== 'string' || !/^[0-9a-f]{24}$|^[0-9a-f]{40}$/i.test(release) || release === documentRelease) return;
    if (!controller.signal.aborted && failedRouteUrl === window.location.href) {
      attemptChunkRecovery(window, { newerReleaseVerified: true });
    }
  } catch { /* Unreachable, missing or older marker: preserve the manual retry. */ }
  finally {
    window.clearTimeout(deadline);
    routeSignal.removeEventListener('abort', cancel);
  }
}
