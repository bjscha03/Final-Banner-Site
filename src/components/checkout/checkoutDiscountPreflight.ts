import { authorizedHeaders } from '@/lib/serverAuth';

export const DISCOUNT_REJECTED_EVENT = 'checkout-discount-rejected';
type WelcomeOfferFailure = 'ineligible' | 'unavailable';
const welcomeOfferFailures = new Map<string, WelcomeOfferFailure>();
const normalize = (value: string) => value.trim().toLowerCase();

// Only lasts for this document. A reload still revalidates on the server. This
// prevents the automatic offer hook from immediately restoring a rejected code.
export function rememberWelcomeOfferFailure(code: string, email: string, status: WelcomeOfferFailure) {
  if (code.trim().toUpperCase() !== 'NEW20') return;
  welcomeOfferFailures.set(normalize(email), status);
  window.dispatchEvent(new Event(DISCOUNT_REJECTED_EVENT));
}
export const clearWelcomeOfferFailure = (email: string) => welcomeOfferFailures.delete(normalize(email));
export const getWelcomeOfferFailure = (email: string) => welcomeOfferFailures.get(normalize(email));

export async function validateCheckoutDiscount(input: {
  code: string; email: string; userId: string | null; items: unknown[]; cartId: string | null; checkoutKey: string;
}): Promise<'valid' | 'invalid' | 'unavailable'> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch('/.netlify/functions/validate-discount-code', {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(await authorizedHeaders()) },
      signal: controller.signal, body: JSON.stringify(input),
    });
    const result = await response.json();
    if (!response.ok) return 'unavailable';
    return result.valid === true ? 'valid' : result.valid === false ? 'invalid' : 'unavailable';
  } catch { return 'unavailable'; }
  finally { window.clearTimeout(timeout); }
}
