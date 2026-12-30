// Do the retry before the browser's module map can remember a rejected import.
// The HTTP cache and Netlify still own asset storage and deploy selection.
const hashedAsset = /^\/assets\/([A-Za-z0-9_.-]+)-[A-Za-z0-9_-]{8}\.(js|css)$/;
const deployOrigin = /^https:\/\/[0-9a-f]{24}--bannersonthefly\.netlify\.app$/;
const transientStatuses = new Set([500, 502, 503, 504]);

// Only check modules on the route that needs them. Other pages (including
// checkout) can stream shared dependencies without waiting for a body check.
const article = /^\/blog\/[^/]+\/?$/;
const banner = /^\/google-ads-banner\/?$/;
const bodyChecks = new Map([
  // Vite uses "index" for both a small helper and the large app entry.
  ['index', { page: article, limit: 64 * 1024 }],
  ['BlogPostPage', { page: article, limit: 2 * 1024 * 1024 }],
  ['posts', { page: article, limit: 2 * 1024 * 1024 }],
  ['GoogleAdsBanner', { page: banner, limit: 384 * 1024 }],
  ['SpecialtyDesigner', { page: banner, limit: 384 * 1024 }],
]);
for (const name of [
  'AIWorkspace', 'HeroDeliveryStatus', 'LightProductHero', 'ProductVisual',
  'ProductionShippingBenefits', 'RealOrdersStrip', 'RealisticBannerPreview',
  'aiAnalytics', 'checkoutPaymentState', 'grommets', 'productContext',
  'productLandingData', 'sitePolicies', 'specialtyDisplayPrice',
  'useAutomaticFirstOrderDiscount', 'useProductFirstOrderOffer',
]) bodyChecks.set(name, { page: banner, limit: 96 * 1024 });

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

// fetch() resolves at the headers. If the body breaks later, the browser
// can cache a rejected import for the rest of the document's lifetime.
// Keep the original Response (including its URL for relative imports).
async function checkModuleBody(response, clientId, { page, limit }) {
  if (Number(response.headers.get('Content-Length')) > limit) return;
  const client = await self.clients.get(clientId).catch(() => undefined);
  if (!client || !page.test(new URL(client.url).pathname)) return;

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

async function loadAsset(request, clientId, bodyCheck) {
  try {
    const response = await fetch(request);
    if (request.signal.aborted || response.headers.has('Retry-After')) return response;
    if (!transientStatuses.has(response.status)) {
      if (bodyCheck && clientId && response.status === 200 && response.body) await checkModuleBody(response, clientId, bodyCheck);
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
  const asset = hashedAsset.exec(url.pathname);
  if (url.search || !asset) return;
  if (url.origin !== self.location.origin && !deployOrigin.test(url.origin)) return;
  if (request.headers.has('Range')) return;
  const anonymousModule = asset[2] === 'js' && request.destination === 'script' && request.mode === 'cors' &&
    request.credentials !== 'include' && !request.headers.has('Authorization') &&
    url.origin !== self.location.origin;
  event.respondWith(loadAsset(request, event.clientId, anonymousModule && bodyChecks.get(asset[1])));
});
