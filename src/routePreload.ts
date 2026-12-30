import { prepareRouteAssets } from './lib/coldRouteAssets';
import { handleChunkFailureLocally, installChunkRecovery, isChunkLoadFailure } from './lib/chunkRecovery';

// Start the active configurator download in parallel with the application
// bootstrap. React.lazy will reuse the browser's module cache when it renders
// the route, eliminating an avoidable second network waterfall on mobile.
const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
// This entry runs before main.tsx installs monitoring/React. Catch speculative
// import failures and install recovery first, including failed CSS preloads.
installChunkRecovery();
const recoverPreload = (error: unknown) => {
  if (isChunkLoadFailure(error)) handleChunkFailureLocally(error);
  // The mounted route owns retries. An optional warm-up must never navigate.
};

async function preloadConfigurator() {
  // A speculative import could otherwise cache a rejection before the
  // mounted route gets a chance to use the worker.
  if (!['/google-ads-banner', '/fall-festival-banners', '/halloween-banner', '/design'].includes(pathname)) return;
  if (window.__botfAssetRetryReady) await window.__botfAssetRetryReady;
  if (pathname !== (window.location.pathname.replace(/\/+$/, '') || '/')) return;
  await prepareRouteAssets();
  if (pathname !== (window.location.pathname.replace(/\/+$/, '') || '/')) return;
  if (pathname === '/google-ads-banner' || pathname === '/fall-festival-banners' || pathname === '/halloween-banner') {
    await import('./pages/GoogleAdsBanner');
  } else if (pathname === '/design') {
    await import('./pages/Design');
  }
}

void preloadConfigurator().catch(recoverPreload);
