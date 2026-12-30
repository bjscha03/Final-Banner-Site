import { beginAssetTrace, traceRequest } from './assetTrace';

const pinned = /^https:\/\/[0-9a-f]{24}--bannersonthefly\.netlify\.app\/?$/;
const script = /^assets\/[A-Za-z0-9_.-]+-[\w-]{8}\.js$/;
const transient = new Set([500, 502, 503, 504]);
const pending = new Map<string, Promise<void>>();

function currentRoute(path: string) {
  if (/^\/blog\/[^/]+\/?$/.test(path)) return 'BlogPostPage';
  if (/^\/(google-ads-banner|fall-festival-banners|halloween-banner)\/?$/.test(path)) return 'GoogleAdsBanner';
  if (/^\/design\/?$/.test(path)) return 'Design';
  if (path === '/') return 'Index';
}

// A failed modulepreload can poison this document's import even after a
// successful HTTP refresh. Read ordinary CORS responses to completion first.
// The browser owns the cache. Never construct or execute JavaScript here.
async function warm(url: string, signal: AbortSignal) {
  for (let attempt = 1; attempt <= 2 && !signal.aborted; attempt++) {
    let status = 0;
    let bytes = 0;
    let canRetry = true;
    try {
      const response = await fetch(url, {
        signal, mode: 'cors', credentials: 'same-origin', redirect: 'error',
        cache: attempt === 1 ? 'default' : 'reload',
      });
      status = response.status;
      canRetry = !response.headers.has('Retry-After');
      if (status !== 200) {
        traceRequest(url, 'warmup', attempt, 'headers', status);
        void response.body?.cancel().catch(() => {});
        if (canRetry && transient.has(status)) continue;
        return;
      }
      if (!/^(application|text)\/javascript(?:;|$)/i.test(response.headers.get('Content-Type') || '')) {
        traceRequest(url, 'warmup', attempt, 'mime', status);
        void response.body?.cancel().catch(() => {});
        return;
      }
      if (response.body) {
        const reader = response.body.getReader();
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
        }
      }
      traceRequest(url, 'warmup', attempt, bytes ? 'complete' : 'body', status, bytes);
      if (bytes || !canRetry) return;
    } catch (error) {
      const abort = signal.aborted || (error as Error)?.name === 'AbortError';
      traceRequest(url, 'warmup', attempt, signal.aborted ? 'timeout' : abort ? 'abort' : status ? 'body' : 'network',
        status, status ? bytes : undefined);
      if (abort || !canRetry) return;
    }
  }
}

// The speculative loader and React must await the SAME work. This only runs
// on deploy-pinned builds if there is still no controller at import time.
export function prepareRouteAssets(base = import.meta.env.BASE_URL): Promise<void> | undefined {
  if (typeof window === 'undefined') return;
  beginAssetTrace();
  try {
    if (!pinned.test(base)) return;
    const route = currentRoute(window.location.pathname);
    if (!route) return;
    if (pending.has(route)) return pending.get(route);
    try { if (navigator.serviceWorker?.controller) return; } catch { /* No worker access. */ }
    const json = document.getElementById('bof-route-assets')?.textContent;
    const files = json && JSON.parse(json)?.[route];
    if (!Array.isArray(files) || !files.length || files.length > 64 ||
        !files.every(file => typeof file === 'string' && script.test(file))) return;
    const controller = new AbortController();
    const work = new Promise<void>(resolve => {
      const deadline = setTimeout(() => { controller.abort(); resolve(); }, 3000);
      void Promise.allSettled(files.map(file => warm(new URL(file, base).href, controller.signal)))
        .then(() => { clearTimeout(deadline); resolve(); });
    });
    pending.set(route, work);
    return work;
  } catch { /* Unavailable storage or manifest: keep the native route loader. */ }
}
