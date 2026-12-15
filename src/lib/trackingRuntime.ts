import { isCustomerTrackingAllowed } from './trackingPolicy';
import { reportPageIssue } from './siteIssueReporter';

function callAnalytics(provider: string, method: string, call: () => void): boolean {
  try { call(); return true; }
  catch (error) {
    // Record the integration boundary, not arguments or an invented source.
    // Optional analytics must not throw into an order/upload interaction.
    reportPageIssue('page_error', error, undefined, undefined, undefined, undefined,
      { phase: 'analytics_call', provider, method });
    return false;
  }
}

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    fbq?: (...args: unknown[]) => void;
    _fbq?: (...args: unknown[]) => void;
    lintrk?: (...args: unknown[]) => void;
    clarity?: (...args: unknown[]) => void;
    _linkedin_data_partner_ids?: string[];
  }
}

export const ensureGtagQueue = (): boolean => {
  if (typeof window === 'undefined' || !isCustomerTrackingAllowed()) return false;
  window.dataLayer = window.dataLayer || [];
  if (!window.gtag) {
    // Google Tag's command parser distinguishes the native `arguments`
    // object from a JavaScript Array. Using a rest parameter here creates an
    // Array and causes `config`, `event`, `js`, and `get` commands to be
    // ignored by gtag.js even though they appear to be queued successfully.
    // Keep this function in the canonical Google shape.
    window.gtag = function gtag() {
      window.dataLayer!.push(arguments);
    };
  }
  return true;
};

export const sendGtag = (...args: unknown[]): boolean => {
  if (!ensureGtagQueue()) return false;
  return callAnalytics('google_tag', 'gtag', () => window.gtag!(...args));
};

export const ensureMetaQueue = (): boolean => {
  if (typeof window === 'undefined' || !isCustomerTrackingAllowed()) return false;
  if (!window.fbq) {
    const queue = function fbq(...args: unknown[]) {
      const target = queue as typeof queue & {
        callMethod?: (...params: unknown[]) => void;
        queue: unknown[][];
      };
      if (target.callMethod) target.callMethod(...args);
      else target.queue.push(args);
    } as typeof window.fbq & {
      push?: (...args: unknown[]) => void;
      loaded?: boolean;
      version?: string;
      queue: unknown[][];
    };
    queue.push = queue;
    queue.loaded = true;
    queue.version = '2.0';
    queue.queue = [];
    window.fbq = queue;
    window._fbq = queue;
  }
  return true;
};

export const sendMeta = (...args: unknown[]): boolean => {
  if (!ensureMetaQueue()) return false;
  return callAnalytics('meta_pixel', 'fbq', () => window.fbq!(...args));
};

export const sendClarity = (...args: unknown[]): boolean => {
  if (typeof window === 'undefined' || !isCustomerTrackingAllowed() || typeof window.clarity !== 'function') return false;
  return callAnalytics('clarity', 'clarity', () => window.clarity!(...args));
};

export const sendLinkedIn = (...args: unknown[]): boolean => {
  if (typeof window === 'undefined' || !isCustomerTrackingAllowed() || typeof window.lintrk !== 'function') return false;
  return callAnalytics('linkedin', 'lintrk', () => window.lintrk!(...args));
};
