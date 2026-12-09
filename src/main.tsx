import { reportPageIssue } from '@/lib/siteIssueReporter';
import { FormEvent, useMemo, useState } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import './admin-preview.css';
import './adminAiTestUiEnhancer';
import { isPreviewEnvironment, isProductionHost } from './lib/environment';
import { installPayPalCheckoutStorageGuard } from './lib/paypalCheckoutStorageGuard';
import { installPayPalCaptureResponseGuard } from './lib/paypalCaptureResponseGuard';
import { installChunkRecovery } from './lib/chunkRecovery';
import { canHydrateRoute } from './lib/prerenderRoute';
import { installSiteIssueMonitoring } from './lib/siteIssueReporter';
import { consumeOrderViewCredentialFromCurrentRoute } from './lib/orderViewCredential';
import { createPreviewAdminCookie, hasPreviewAdminCookie } from './lib/previewAdmin';

const PREVIEW_SESSION_KEY = 'preview_access_granted';
const CURRENT_USER_KEY = 'banners_current_user';
const BANNER_UNIT_PREFERENCE_KEY = 'banner-unit-pref';

function restoreBannerUnitDefault() {
  if (typeof window === 'undefined') return;

  try {
    // Feet is the product default. A stale persisted "in" value from an older
    // session/deploy must never override the first render of the banner builder.
    // Customers can still switch to Inches during the current visit.
    localStorage.setItem(BANNER_UNIT_PREFERENCE_KEY, 'ft');
  } catch {
    // Storage can be unavailable in hardened/private browser contexts.
  }
}

function establishPreviewAdminSession() {
  if (typeof window === 'undefined' || !isPreviewEnvironment()) return;
  if (sessionStorage.getItem(PREVIEW_SESSION_KEY) !== 'true') return;
  if (!hasPreviewAdminCookie(document.cookie)) document.cookie = createPreviewAdminCookie();
  try {
    localStorage.setItem(CURRENT_USER_KEY, JSON.stringify({ id: 'preview-admin', email: '', is_admin: true }));
  } catch {
    // The cookie remains sufficient for server authorization in storage-restricted browsers.
  }
}

declare global {
  interface Window {
    __ENV__?: {
      VITE_PREVIEW_ACCESS_PASSWORD?: string;
    };
  }
}

function getPreviewAccessPassword(): string {
  const vitePassword = import.meta.env.VITE_PREVIEW_ACCESS_PASSWORD;

  if (typeof vitePassword === 'string' && vitePassword.length > 0) {
    return vitePassword;
  }

  if (typeof window !== 'undefined') {
    const runtimePassword = window.__ENV__?.VITE_PREVIEW_ACCESS_PASSWORD;
    if (typeof runtimePassword === 'string' && runtimePassword.length > 0) {
      return runtimePassword;
    }
  }

  return '';
}

function PreviewAccessGate() {
  const expectedPassword = getPreviewAccessPassword();
  const [password, setPassword] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  if (isPreviewEnvironment()) {
    console.log('[preview-gate] env present:', !!expectedPassword);
  }

  const isConfigured = useMemo(() => {
    return typeof expectedPassword === 'string' && expectedPassword.length > 0;
  }, [expectedPassword]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!isConfigured) {
      return;
    }

    if (password === expectedPassword) {
      sessionStorage.setItem(PREVIEW_SESSION_KEY, 'true');
      establishPreviewAdminSession();
      // iOS Safari auto-zooms focused inputs below 16px and can retain that
      // visual scale across a reload. Release focus before entering the app so
      // every preview route starts at the authored viewport scale.
      const activeElement = document.activeElement;
      if (activeElement instanceof HTMLElement) activeElement.blur();
      const viewportMeta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
      if (viewportMeta) {
        viewportMeta.content = 'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover';
      }
      window.setTimeout(() => window.location.reload(), 250);
      return;
    }

    setErrorMessage('Invalid preview password.');
  };

  return (
    <main className="min-h-screen flex items-center justify-center bg-slate-100 px-4">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-xl font-semibold text-slate-900">Preview Access</h1>
        <p className="mt-2 text-sm text-slate-600">Enter the password to continue.</p>

        {!isConfigured ? (
          <p className="mt-4 text-sm font-medium text-red-600">Preview access is not configured.</p>
        ) : (
          <form className="mt-4 space-y-3" onSubmit={handleSubmit}>
            <input
              type="password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                setErrorMessage('');
              }}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-base"
              autoComplete="current-password"
              placeholder="Password"
            />
            <button
              type="submit"
              className="w-full rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Enter Preview
            </button>
            {errorMessage ? <p className="text-sm text-red-600">{errorMessage}</p> : null}
          </form>
        )}
      </div>
    </main>
  );
}

function shouldRequirePreviewGate(): boolean {
  if (typeof window === 'undefined') return false;

  const hostname = window.location.hostname;
  if (isProductionHost(hostname)) return false;
  if (!isPreviewEnvironment(hostname)) return false;

  const hasAccess = sessionStorage.getItem(PREVIEW_SESSION_KEY) === 'true';
  return !hasAccess;
}

// The banner builder must open in Feet on every fresh app load. This runs
// before React mounts so Design and GoogleAdsBanner cannot initialize from a
// stale persisted Inches preference.
restoreBannerUnitDefault();
// Remove signed email credentials from the address bar before attribution,
// analytics, or session-replay code can initialize. The credential remains
// available only in this tab and OrderDetail sends it in a dedicated header.
consumeOrderViewCredentialFromCurrentRoute();
// Install before React mounts so legacy/stale checkout locks cannot be read by
// PayPalCheckout during responsive remounts or browser-width changes.
installPayPalCheckoutStorageGuard();
// Normalize every uncertain PayPal capture response into a do-not-retry lock
// before the checkout component can interpret it as a normal payment failure.
installPayPalCaptureResponseGuard();
// An already-open tab can request an obsolete lazy chunk after a Netlify
// deploy. Refresh once to load the new chunk map instead of leaving a blank
// root-level spinner forever.
installSiteIssueMonitoring();
installChunkRecovery();
// Install the root-scoped worker only for the BOF deploy-pinned asset build.
// Private browsers can deny registration; the document still has its fallback.
const hasPinnedAssets = /^https:\/\/[0-9a-f]{24}--bannersonthefly\.netlify\.app\/?$/.test(import.meta.env.BASE_URL);
if (import.meta.env.PROD && hasPinnedAssets && window.isSecureContext) {
  void (async () => {
    try {
      await navigator.serviceWorker?.register('/bof-asset-retry.js', { updateViaCache: 'none' });
    } catch { /* Registration is optional for the storefront. */ }
  })();
}
establishPreviewAdminSession();

const RootComponent = shouldRequirePreviewGate() ? PreviewAccessGate : App;
const rootElement = document.getElementById('root')!;
const canHydrate = RootComponent === App && canHydrateRoute(
  document.documentElement.dataset.prerendered,
  document.documentElement.dataset.prerenderedPath,
  window.location.pathname,
);

if (canHydrate) {
  hydrateRoot(rootElement, <RootComponent />, {
    onRecoverableError: (error, info) => reportPageIssue('page_error', error, undefined, undefined, undefined, info.componentStack || undefined),
  });
} else {
  if (rootElement.hasChildNodes()) rootElement.replaceChildren();
  createRoot(rootElement).render(<RootComponent />);
}

import './buildId';

