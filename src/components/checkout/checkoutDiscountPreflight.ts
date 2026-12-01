import { authorizedHeaders } from '@/lib/serverAuth';

export const DISCOUNT_REJECTED_EVENT = 'checkout-discount-rejected';
const rejectedWelcomeEmails = new Set<string>();
const normalize = (value: string) => value.trim().toLowerCase();

// Only lasts for this document. A reload still revalidates on the server. This
// prevents the automatic offer hook from immediately restoring a rejected code.
export function rememberRejectedWelcomeOffer(code: string, email: string) {
  if (code.trim().toUpperCase() !== 'NEW20') return;
  rejectedWelcomeEmails.add(normalize(email));
  window.dispatchEvent(new Event(DISCOUNT_REJECTED_EVENT));
}
export const clearRejectedWelcomeOffer = (email: string) => rejectedWelcomeEmails.delete(normalize(email));
export const wasWelcomeOfferRejected = (email: string) => rejectedWelcomeEmails.has(normalize(email));

export async function validateCheckoutDiscount(input: {
  code: string; email: string; userId: string | null; items: unknown[]; cartId: string | null;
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
