// Do the retry before the browser's module map can remember a rejected import.
// The HTTP cache and Netlify still own asset storage and deploy selection.
const hashedAsset = /^\/assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.(?:js|css)$/;
const deployOrigin = /^https:\/\/[0-9a-f]{24}--bannersonthefly\.netlify\.app$/;
const transientStatuses = new Set([500, 502, 503, 504]);

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

async function loadAsset(request) {
  try {
    const response = await fetch(request);
    if (!transientStatuses.has(response.status) || response.headers.has('Retry-After') || request.signal.aborted) {
      return response;
    }
    void response.body?.cancel().catch(() => {});
  } catch (error) {
    if (request.signal.aborted || error?.name === 'AbortError') throw error;
    // Replaying extra request headers can trigger the same rejected preflight
    // twice. Only public, cross-origin deploy files can use an anonymous retry.
    // Keep the Request's URL, CORS mode, integrity, credentials and signal.
    const origin = new URL(request.url).origin;
    if (error?.name === 'TypeError' && origin !== self.location.origin && deployOrigin.test(origin) &&
        request.mode === 'cors' && request.credentials !== 'include' && !request.headers.has('Authorization')) {
      return fetch(request, { cache: 'reload', headers: {} });
    }
  }

  // Keep the exact URL (including its deploy), credentials, integrity and
  // cancellation signal. Reload bypasses cached failures and can warm a hit.
  return fetch(request, { cache: 'reload' });
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || !['script', 'style'].includes(request.destination)) return;
  const url = new URL(request.url);
  if (url.search || !hashedAsset.test(url.pathname)) return;
  if (url.origin !== self.location.origin && !deployOrigin.test(url.origin)) return;
  if (request.headers.has('Range')) return;
  event.respondWith(loadAsset(request));
});
