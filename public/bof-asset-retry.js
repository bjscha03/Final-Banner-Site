// Do the retry before the browser's module map can remember a rejected import.
// The HTTP cache and Netlify still own asset storage and deploy selection.
const hashedAsset = /^\/assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.(?:js|css)$/;
const deployOrigin = /^https:\/\/[0-9a-f]{24}--bannersonthefly\.netlify\.app$/;
const transientStatuses = new Set([500, 502, 503, 504]);

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

// fetch() resolves at the headers. If the body breaks later, the browser
// can cache a rejected import for the rest of the document's lifetime.
// Keep the original Response (including its URL for relative imports).
async function checkArticleBody(response, clientId, requestUrl) {
  // Vite names both the 28 KiB shared helper and the much larger app entry
  // "index". Let the entry stream early. The posts bundle is 1.7 MiB decoded.
  const limit = new URL(requestUrl).pathname.startsWith('/assets/index-') ? 64 * 1024 : 2 * 1024 * 1024;
  if (Number(response.headers.get('Content-Length')) > limit) return;
  const client = await self.clients.get(clientId).catch(() => undefined);
  if (!client || !/^\/blog\/[^/]+\/?$/.test(new URL(client.url).pathname)) return;

  // Bound the queued bytes even for compressed or unknown-length responses.
  const reader = response.clone().body.getReader();
  let bytes = 0;
  while (bytes < limit) {
    const { done, value } = await reader.read();
    if (done) return;
    bytes += value.byteLength;
  }
  // Cancelling a tee branch can wait for the original to finish reading.
  void reader.cancel().catch(() => {});
}

async function loadAsset(request, clientId) {
  try {
    const response = await fetch(request);
    if (request.signal.aborted || response.headers.has('Retry-After')) return response;
    if (!transientStatuses.has(response.status)) {
      if (clientId && response.status === 200 && response.body) await checkArticleBody(response, clientId, request.url);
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
  const articleModule = request.destination === 'script' && request.mode === 'cors' &&
    request.credentials !== 'include' && !request.headers.has('Authorization') &&
    url.origin !== self.location.origin && /^\/assets\/(?:BlogPostPage|posts|index)-[\w-]{8}\.js$/.test(url.pathname);
  event.respondWith(loadAsset(request, articleModule ? event.clientId : undefined));
});
