import { loadStripe } from '@stripe/stripe-js/pure';
import type { Stripe } from '@stripe/stripe-js';

export const PAYMENT_FIELDS_TIMEOUT_MS = 30_000;
export type StripeLoad = {
  promise: Promise<Stripe | null>;
  status: 'loading' | 'ready' | 'failed';
  failureCode?: 'stripe_script_load_failed' | 'stripe_sdk_error' | 'stripe_sdk_null';
};
const loads = new Map<string, StripeLoad>();

/** Cache successes/in-flight loads, never a rejected SDK. Elements only receives
 * a handled promise: its own effect does not catch a rejected stripe prop. */
export function getStripeLoad(key: string): StripeLoad {
  const cached = loads.get(key);
  if (cached) return cached;
  const load: StripeLoad = { status: 'loading', promise: Promise.resolve(null) };
  load.promise = Promise.resolve().then(() => loadStripe(key)).then(stripe => {
    load.status = stripe ? 'ready' : 'failed';
    if (!stripe) load.failureCode = 'stripe_sdk_null';
    if (!stripe && loads.get(key) === load) loads.delete(key);
    return stripe;
  }, error => {
    load.status = 'failed';
    // Send only fixed categories, never Stripe's raw message or key. A script
    // error cannot distinguish connectivity, content blocking or a CDN failure.
    load.failureCode = error instanceof Error && error.message === 'Failed to load Stripe.js'
      ? 'stripe_script_load_failed' : 'stripe_sdk_error';
    if (loads.get(key) === load) loads.delete(key);
    return null;
  });
  loads.set(key, load);
  return load;
}
