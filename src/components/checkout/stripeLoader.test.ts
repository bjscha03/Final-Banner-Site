import { beforeEach, describe, expect, it, vi } from 'vitest';
const loadStripe = vi.hoisted(() => vi.fn());
vi.mock('@stripe/stripe-js/pure', () => ({ loadStripe }));
beforeEach(() => { vi.resetModules(); loadStripe.mockReset(); });
describe('recoverable Stripe SDK loading', () => {
  it('shares an in-flight load and caches a successful SDK', async () => {
    const stripe = { elements: vi.fn() };
    loadStripe.mockResolvedValue(stripe);
    const { getStripeLoad } = await import('./stripeLoader');
    const first = getStripeLoad('pk_test_one');
    expect(getStripeLoad('pk_test_one')).toBe(first);
    expect(await first.promise).toBe(stripe);
    expect(first.status).toBe('ready');
    expect(getStripeLoad('pk_test_one')).toBe(first);
    expect(loadStripe).toHaveBeenCalledTimes(1);
  });
  it('handles rejection for Elements and starts a fresh SDK request on retry', async () => {
    loadStripe.mockRejectedValueOnce(new Error('Failed to load Stripe.js')).mockResolvedValueOnce({ elements: vi.fn() });
    const { getStripeLoad } = await import('./stripeLoader');
    const failed = getStripeLoad('pk_test_retry');
    await expect(failed.promise).resolves.toBeNull();
    expect(failed.status).toBe('failed');
    const retry = getStripeLoad('pk_test_retry');
    expect(retry).not.toBe(failed);
    await retry.promise;
    expect(retry.status).toBe('ready');
    expect(loadStripe).toHaveBeenCalledTimes(2);
  });
  it('handles synchronous SDK errors and does not poison another key', async () => {
    loadStripe.mockImplementationOnce(() => { throw Error('SDK unavailable'); }).mockResolvedValue({});
    const { getStripeLoad } = await import('./stripeLoader');
    await expect(getStripeLoad('pk_test_bad').promise).resolves.toBeNull();
    expect(await getStripeLoad('pk_test_other').promise).not.toBeNull();
  });
});
