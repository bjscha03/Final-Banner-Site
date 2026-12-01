// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateCheckoutDiscount } from './checkoutDiscountPreflight';
vi.mock('@/lib/serverAuth', () => ({ authorizedHeaders: async () => ({ 'X-Test-Session': 'fixture' }) }));
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const input = { code: 'RECOVERY25', email: 'buyer@example.com', userId: null, items: [{ id: 'banner', quantity: 2 }], cartId: 'recovery-cart', checkoutKey: 'checkout-reserved-attempt-12345' };
describe('checkout discount preflight', () => {
  it.each([[true, 'valid'], [false, 'invalid'], [undefined, 'unavailable']] as const)('interprets valid=%s', async (valid, expected) => {
    const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ valid }) }));
    vi.stubGlobal('fetch', fetch);
    expect(await validateCheckoutDiscount(input)).toBe(expected);
    expect(fetch).toHaveBeenCalledWith('/.netlify/functions/validate-discount-code', expect.objectContaining({
      body: JSON.stringify(input), headers: { 'Content-Type': 'application/json', 'X-Test-Session': 'fixture' },
    }));
  });
  it('does not trust a valid flag in a failing response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({ valid: true }) })));
    expect(await validateCheckoutDiscount(input)).toBe('unavailable');
  });
  it('bounds a network timeout so the shopper can review the undiscounted price', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('Timeout')));
    })));
    const validation = validateCheckoutDiscount(input);
    await vi.advanceTimersByTimeAsync(8000);
    expect(await validation).toBe('unavailable');
  });
});
