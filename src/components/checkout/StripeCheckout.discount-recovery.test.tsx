// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import StripeCheckout from './StripeCheckout';
import { readCheckoutCustomerDraft } from './checkoutCustomerDraft';
import { useAutomaticFirstOrderDiscount } from '@/hooks/useAutomaticFirstOrderDiscount';
import { useCartStore } from '@/store/cart';
import { FIRST_ORDER_DISCOUNT } from '@/lib/firstOrderPromotion';
import { trackCheckoutDiagnostic } from '@/lib/checkoutDiagnostics';
import { clearWelcomeOfferFailure } from './checkoutDiscountPreflight';

type WalletFixture = {
  elements: { submit: ReturnType<typeof vi.fn> };
  onConfirm: (event: ReturnType<typeof walletEvent>, elements: WalletFixture['elements']) => Promise<void>;
  onCancel: () => void;
};

const mocks = vi.hoisted(() => ({
  stripe: { createConfirmationToken: vi.fn() },
  elements: { submit: vi.fn() },
  wallets: {} as Record<'applePay' | 'googlePay', WalletFixture>,
  onConfirm: null as null | ((event: any, elements: any) => Promise<void>),
  error: vi.fn(), success: vi.fn(),
}));
vi.mock('@stripe/react-stripe-js', () => ({
  Elements: ({ children }: any) => children,
  PaymentElement: ({ onReady }: any) => {
    React.useEffect(() => { onReady?.(); }, []);
    return <div>Secure card fields</div>;
  },
  useStripe: () => mocks.stripe, useElements: () => mocks.elements,
}));
vi.mock('@stripe/stripe-js/pure', () => ({ loadStripe: () => Promise.resolve(mocks.stripe) }));
vi.mock('./IsolatedExpressWallet', () => ({ default: (props: any) => {
  const wallet = props.options.paymentMethods.applePay === 'always' ? 'applePay' : 'googlePay';
  const elements = React.useMemo(() => ({ submit: vi.fn().mockResolvedValue({}) }), []);
  mocks.wallets[wallet] = { elements, onConfirm: props.onConfirm, onCancel: props.onCancel };
  if (wallet === 'applePay') mocks.onConfirm = props.onConfirm;
  return <div>Native wallet</div>;
} }));
vi.mock('./useDeliveryAddressCheck', () => ({ useDeliveryAddressCheck: () => ({ check: async () => true, checking: false, reviewPanel: null }) }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: null }), getCurrentUser: async () => null }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/hooks/useAbandonedCartCapture', () => ({ useAbandonedCartCapture: () => ({
  markPaymentStarted: vi.fn(), getCartId: () => null, getSessionId: () => null, getRecoveryAttribution: () => null,
}) }));
vi.mock('@/lib/checkoutDiagnostics', () => ({ trackCheckoutDiagnostic: vi.fn() }));
vi.mock('@/lib/analytics', () => ({ gtag: vi.fn(), trackPaymentInfoAdded: vi.fn(), trackShippingInfoEntered: vi.fn() }));
vi.mock('@/lib/serverAuth', () => ({ authorizedHeaders: async () => ({}) }));

function Harness() {
  const offer = useAutomaticFirstOrderDiscount({ user: null });
  const discount = useCartStore(state => state.discountCode);
  const total = discount ? 6063 : 7579;
  return <><p data-offer-status={offer.status}>{offer.message}</p>
    {offer.status === 'unavailable' && <button onClick={offer.retry}>Retry offer</button>}
    <StripeCheckout publishableKey="pk_test_mock" total={total}
    disabled={offer.checking} onError={mocks.error} onSuccess={mocks.success} /></>;
}
let root: Root; let host: HTMLDivElement;
const response = (status: number, body: object) => ({ ok: status < 400, status, headers: new Headers(), json: async () => body });
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks(); sessionStorage.clear(); localStorage.clear();
  ['returning@example.com', 'new-wallet@example.com', 'expired-race@example.com',
    'outage@example.com'].forEach(clearWelcomeOfferFailure);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  useCartStore.setState({ items: [{ id: 'test-banner', product_type: 'banner', width_in: 24, height_in: 63,
    material: '13oz', quantity: 1, unit_price_cents: 7150, line_total_cents: 7150, file_key: 'test/artwork.png' } as any],
    discountCode: { ...FIRST_ORDER_DISCOUNT }, sameDayHitService: false, saturdayDelivery: false });
  mocks.stripe.createConfirmationToken.mockResolvedValue({ confirmationToken: { id: 'ctoken_test' } });
  mocks.elements.submit.mockResolvedValue({});
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals();
});

describe('wallet discount rejection recovery', () => {
  it('records a failed order save with its stable code, HTTP status and server request ID', async () => {
    const request = vi.fn(async (url: string) => {
      if (url.endsWith('stripe-create-payment-intent')) return {
        ...response(500, { error: 'ORDER_PERSISTENCE_FAILED', message: 'The order could not be safely saved before payment.' }),
        headers: new Headers({ 'x-nf-request-id': '01CHECKOUTREGRESSION' }),
      };
      if (url.endsWith('validate-discount-code')) return response(200, { valid: true, discount: FIRST_ORDER_DISCOUNT });
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', request);
    await act(async () => root.render(<Harness />));
    await act(async () => mocks.onConfirm!({
      expressPaymentType: 'apple_pay', paymentFailed: vi.fn(),
      billingDetails: { email: 'test@example.com', name: 'Test Buyer', phone: '5025550100',
        address: { line1: '123 Test St', city: 'Louisville', state: 'KY', postal_code: '40299', country: 'US' } },
      shippingAddress: { name: 'Test Buyer', address: { line1: '123 Test St', city: 'Louisville', state: 'KY', postal_code: '40299', country: 'US' } },
    }, mocks.elements));
    expect(trackCheckoutDiagnostic).toHaveBeenCalledWith('provider_error',
      expect.objectContaining({ provider: 'stripe', code: 'ORDER_PERSISTENCE_FAILED' }),
      expect.objectContaining({ status: 500, requestId: '01CHECKOUTREGRESSION', stage: 'payment_submission' }));
    expect(mocks.success).not.toHaveBeenCalled();
    expect(request.mock.calls.filter(([url]) => url.endsWith('stripe-create-payment-intent'))).toHaveLength(1);
  });

  it('rejects the wallet discount BEFORE submitting Elements or creating a token and requires a new payment action', async () => {
    const request = vi.fn(async (url: string) => {
      if (url.endsWith('stripe-create-payment-intent')) return response(400, { error: 'DISCOUNT_CODE_INVALID', message: 'New customers only' });
      if (url.endsWith('validate-discount-code')) return response(200, { valid: false });
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', request);
    await act(async () => root.render(<Harness />));
    const paymentFailed = vi.fn();
    await act(async () => mocks.onConfirm!({
      expressPaymentType: 'apple_pay', paymentFailed,
      billingDetails: { email: 'returning@example.com', name: 'Returning Customer', phone: '5025550100',
        address: { line1: '123 Test St', city: 'Louisville', state: 'KY', postal_code: '40299', country: 'US' } },
      shippingAddress: { name: 'Returning Customer', address: { line1: '123 Test St', city: 'Louisville', state: 'KY', postal_code: '40299', country: 'US' } },
    }, mocks.elements));
    expect(readCheckoutCustomerDraft().email).toBe('returning@example.com');
    expect(paymentFailed).toHaveBeenCalledTimes(1);
    expect(mocks.error.mock.calls[0][0].message).toContain('Review the updated total');
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(useCartStore.getState().discountCode).toBeNull();
    expect(host.textContent).toContain('Pay $75.79');
    expect(host.textContent).toContain('price has been updated');
    expect(host.querySelector<HTMLInputElement>('#stripe-email')?.value).toBe('returning@example.com');
    expect(request.mock.calls.filter(([url]) => url.endsWith('stripe-create-payment-intent'))).toHaveLength(0);
    expect(mocks.stripe.createConfirmationToken).not.toHaveBeenCalled();
    expect(mocks.elements.submit).not.toHaveBeenCalled();
    expect(mocks.success).not.toHaveBeenCalled();
  });
  it('keeps an uncertain provider-bound payment locked instead of repricing or resubmitting', async () => {
    const request = vi.fn(async (url: string) => {
      if (url.endsWith('validate-discount-code')) return response(200, { valid: true, discount: FIRST_ORDER_DISCOUNT });
      if (url.endsWith('stripe-create-payment-intent')) return response(503, {
        error: 'DISCOUNT_CODE_INVALID', details: { paymentStatusUnknown: true, orderId: 'order-test', paymentIntentId: 'pi_test' },
      });
      if (url.endsWith('stripe-payment-status')) return response(200, {
        status: 'requires_action', requiresAction: true, clientSecret: 'pi_test_secret_test',
        orderId: 'order-test', paymentIntentId: 'pi_test',
      });
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', request);
    await act(async () => root.render(<Harness />));
    await act(async () => mocks.onConfirm!({
      expressPaymentType: 'apple_pay', paymentFailed: vi.fn(),
      billingDetails: { email: 'returning@example.com', name: 'Returning Customer', phone: '5025550100' },
    }, mocks.elements));
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(useCartStore.getState().discountCode?.code).toBe('NEW20');
    expect(readCheckoutCustomerDraft().email).toBe('');
    expect(host.textContent).toContain('Resume secure authentication');
    expect(request.mock.calls.filter(([url]) => url.endsWith('stripe-create-payment-intent'))).toHaveLength(1);
    expect(request.mock.calls.filter(([url]) => url.endsWith('validate-discount-code'))).toHaveLength(1);
    expect(mocks.error).not.toHaveBeenCalled();
    expect(mocks.success).not.toHaveBeenCalled();
  });
});

const walletEvent = (paymentFailed = vi.fn(), email = 'new-wallet@example.com') => ({
  expressPaymentType: 'apple_pay', paymentFailed,
  billingDetails: { email, name: 'Test Buyer', phone: '5025550100',
    address: { line1: '123 Test St', city: 'Louisville', state: 'KY', postal_code: '40299', country: 'US' } },
  shippingAddress: { name: 'Test Buyer', address: { line1: '123 Test St', city: 'Louisville', state: 'KY', postal_code: '40299', country: 'US' } },
});

it.each(['create_confirmation_token', 'elements_submit'])('replaces only the stalled Apple Pay group after a %s timeout', async operation => {
  const preflights: string[] = [];
  const payments: Array<{ checkoutKey: string; confirmationTokenId: string; expectedTotalCents: number; discountCode: { code: string } }> = [];
  const request = vi.fn(async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    if (url.endsWith('validate-discount-code')) {
      preflights.push(body.checkoutKey);
      return response(200, { valid: true });
    }
    if (url.endsWith('stripe-create-payment-intent')) {
      payments.push(body);
      return response(200, { ok: true, paid: true, finalized: true, orderId: 'order_test', confirmationToken: 'test' });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', request);
  await act(async () => root.render(<StripeCheckout publishableKey="pk_test_mock" total={6063}
    onError={mocks.error} onSuccess={mocks.success} />));
  const { applePay: old, googlePay } = mocks.wallets;
  const card = host.querySelector('.checkout-pay-button');
  const event = walletEvent();
  let resolveLate!: (result: object) => void;
  const pending = new Promise(resolve => { resolveLate = resolve; });
  const stalled = operation === 'elements_submit' ? old.elements.submit : mocks.stripe.createConfirmationToken;
  stalled.mockReturnValueOnce(pending);
  let first!: Promise<void>;
  await act(async () => { first = old.onConfirm(event, old.elements); });
  await act(async () => { await vi.advanceTimersByTimeAsync(14_999); });
  expect(stalled).toHaveBeenCalledOnce();
  expect(mocks.wallets.applePay.elements).toBe(old.elements);
  expect(mocks.error).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); await first; });
  const fresh = mocks.wallets.applePay;
  expect(fresh.elements).not.toBe(old.elements);
  expect(mocks.wallets.googlePay.elements).toBe(googlePay.elements);
  expect(host.querySelector('.checkout-pay-button')).toBe(card);
  expect(host.querySelector('#stripe-checkout-error')?.textContent).toContain('No payment was sent');
  expect(event.paymentFailed).not.toHaveBeenCalled();
  expect(trackCheckoutDiagnostic).toHaveBeenCalledWith('provider_error',
    { provider: 'stripe', method: 'apple_pay', code: 'PAYMENT_STAGE_TIMEOUT' },
    expect.objectContaining({ operation, timeoutMs: 15_000, recoveryAttempted: true }));
  expect(vi.mocked(trackCheckoutDiagnostic).mock.calls.filter(([name]) => name === 'provider_error')).toHaveLength(1);
  expect(request).toHaveBeenCalledOnce();

  await act(async () => {
    old.onCancel();
    await old.onConfirm(walletEvent(), old.elements);
    resolveLate({ confirmationToken: { id: 'ctoken_late' } });
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(host.querySelector('#stripe-checkout-error')).not.toBeNull();
  expect(old.elements.submit).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledOnce();
  expect(fresh.elements.submit).not.toHaveBeenCalled();
  expect(mocks.success).not.toHaveBeenCalled();

  await act(async () => fresh.onConfirm(walletEvent(), fresh.elements));
  expect(fresh.elements.submit).toHaveBeenCalledOnce();
  expect(preflights).toEqual([expect.any(String), preflights[0]]);
  expect(payments).toEqual([expect.objectContaining({
    checkoutKey: preflights[0], confirmationTokenId: 'ctoken_test', expectedTotalCents: 6063,
    discountCode: { code: FIRST_ORDER_DISCOUNT.code },
  })]);
  expect(mocks.success).toHaveBeenCalledOnce();
});

it.each(['create_confirmation_token', 'elements_submit'])('ignores a late %s after leaving wallet checkout', async operation => {
  useCartStore.setState({ discountCode: null });
  vi.stubGlobal('fetch', vi.fn());
  await act(async () => root.render(<StripeCheckout publishableKey="pk_test_mock" total={7579}
    onError={mocks.error} onSuccess={mocks.success} />));
  const { googlePay } = mocks.wallets;
  const event = { ...walletEvent(), expressPaymentType: 'google_pay' };
  let finish!: (result: object) => void;
  const stalled = operation === 'elements_submit' ? googlePay.elements.submit : mocks.stripe.createConfirmationToken;
  stalled.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  let attempt!: Promise<void>;
  await act(async () => { attempt = googlePay.onConfirm(event, googlePay.elements); });
  expect(stalled).toHaveBeenCalledOnce();
  await act(async () => root.render(null));
  await act(async () => { finish({ confirmationToken: { id: 'ctoken_unmounted' } }); await attempt; });
  expect(fetch).not.toHaveBeenCalled();
  expect(mocks.stripe.createConfirmationToken).toHaveBeenCalledTimes(operation === 'elements_submit' ? 0 : 1);
  expect(event.paymentFailed).not.toHaveBeenCalled();
  expect(mocks.success).not.toHaveBeenCalled();
  expect(mocks.error).not.toHaveBeenCalled();
});

it.each(['RESERVED50', 'RECOVERY25'])('preserves %s and its checkout key when retrying a declined payment', async code => {
  useCartStore.setState({ discountCode: { ...FIRST_ORDER_DISCOUNT, code } });
  const preflights: any[] = []; const payments: any[] = [];
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    const body = JSON.parse(String(options?.body));
    if (url.endsWith('validate-discount-code')) {
      preflights.push(body);
      // Once reserved by the first submission, only that checkout may use it.
      return response(200, { valid: !payments.length || body.checkoutKey === payments[0].checkoutKey });
    }
    if (url.endsWith('stripe-create-payment-intent')) {
      payments.push(body);
      return response(402, { error: 'card_declined', message: 'Try a different card.' });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', request);
  await act(async () => root.render(<StripeCheckout publishableKey="pk_test_mock" total={6063}
    onError={mocks.error} onSuccess={mocks.success} />));
  await act(async () => mocks.onConfirm!(walletEvent(), mocks.elements));
  await act(async () => mocks.onConfirm!(walletEvent(), mocks.elements));
  expect(payments).toHaveLength(2);
  expect(preflights).toHaveLength(2);
  expect(preflights[0].checkoutKey).toBeTruthy();
  expect(preflights.map(body => body.checkoutKey)).toEqual(payments.map(body => body.checkoutKey));
  expect(payments[1].checkoutKey).toBe(payments[0].checkoutKey);
  expect(payments.every(body => body.discountCode.code === code)).toBe(true);
  expect(useCartStore.getState().discountCode?.code).toBe(code);
});

it.each(['service failure', 'timeout'])('keeps a NEW20 preflight %s retryable and restores the offer after recovery', async failure => {
  let outage = true;
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith('validate-discount-code')) {
      if (outage && failure === 'timeout') return new Promise((_resolve, reject) => {
        options!.signal!.addEventListener('abort', () => reject(new Error('Timeout')));
      });
      if (outage) return response(503, { valid: false, error: 'Validator unavailable' });
      return response(200, { valid: true, discount: FIRST_ORDER_DISCOUNT });
    }
    if (url.endsWith('stripe-create-payment-intent')) return response(402, { error: 'card_declined' });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', request);
  await act(async () => root.render(<Harness />));
  const failed = vi.fn(); let confirm!: Promise<void>;
  await act(async () => { confirm = mocks.onConfirm!(walletEvent(failed, 'outage@example.com'), mocks.elements); });
  await act(async () => { if (failure === 'timeout') await vi.advanceTimersByTimeAsync(30_000); await confirm; });
  await act(async () => { await vi.advanceTimersByTimeAsync(350); });
  expect(failed).toHaveBeenCalledOnce();
  expect(host.querySelector('[data-offer-status]')?.getAttribute('data-offer-status')).toBe('unavailable');
  expect(host.textContent).toContain('Retry offer');
  expect(host.textContent).not.toContain('not available for this customer');
  expect(useCartStore.getState().discountCode).toBeNull();
  expect(mocks.elements.submit).not.toHaveBeenCalled();
  expect(mocks.stripe.createConfirmationToken).not.toHaveBeenCalled();
  expect(request.mock.calls.filter(([url]) => url.endsWith('stripe-create-payment-intent'))).toHaveLength(0);
  expect(mocks.error.mock.calls[0][0].code).toBe('DISCOUNT_VALIDATION_UNAVAILABLE');

  outage = false;
  const retry = Array.from(host.querySelectorAll('button')).find(button => button.textContent === 'Retry offer')!;
  await act(async () => retry.click());
  expect(host.querySelector('[data-offer-status]')?.getAttribute('data-offer-status')).toBe('checking');
  expect(useCartStore.getState().discountCode).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(350); });
  expect(host.querySelector('[data-offer-status]')?.getAttribute('data-offer-status')).toBe('eligible');
  expect(useCartStore.getState().discountCode?.code).toBe('NEW20');
  expect(host.textContent).not.toContain('removed for now');
  expect(host.textContent).toContain('Pay $60.63');
  await act(async () => mocks.onConfirm!(walletEvent(vi.fn(), 'outage@example.com'), mocks.elements));
  expect(mocks.elements.submit).toHaveBeenCalledOnce();
  expect(mocks.stripe.createConfirmationToken).toHaveBeenCalledOnce();
  expect(request.mock.calls.filter(([url]) => url.endsWith('stripe-create-payment-intent'))).toHaveLength(1);
});

it.each(['EXPIRED25', 'UNKNOWN', 'USED50', 'WRONGEMAIL'])('removes rejected manual code %s and permits a fresh payment without it', async code => {
  useCartStore.setState({ discountCode: { ...FIRST_ORDER_DISCOUNT, code } });
  const request = vi.fn(async (url: string, _options?: RequestInit) => {
    if (url.endsWith('validate-discount-code')) return response(200, { valid: false });
    if (url.endsWith('stripe-create-payment-intent')) return response(400, { error: 'TEST_STOP', message: 'End of test' });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', request);
  // No automatic promotion hook here: prove removal of an arbitrary manual code.
  const Manual = () => { const discount = useCartStore(state => state.discountCode); return <StripeCheckout
    publishableKey="pk_test_mock" total={discount ? 6063 : 7579} onError={mocks.error} onSuccess={mocks.success} />; };
  await act(async () => root.render(<Manual />));
  const failed = vi.fn();
  await act(async () => mocks.onConfirm!(walletEvent(failed), mocks.elements));
  expect(failed).toHaveBeenCalledOnce();
  expect(mocks.elements.submit).not.toHaveBeenCalled();
  expect(mocks.stripe.createConfirmationToken).not.toHaveBeenCalled();
  expect(useCartStore.getState().discountCode).toBeNull();
  expect(host.textContent).toContain('Review the updated total');
  expect(host.textContent).toContain('Pay $75.79');
  const retryFailed = vi.fn();
  await act(async () => mocks.onConfirm!(walletEvent(retryFailed), mocks.elements));
  expect(mocks.stripe.createConfirmationToken).toHaveBeenCalledOnce();
  const submission = request.mock.calls.find(([url]) => url.endsWith('stripe-create-payment-intent'))!;
  expect(JSON.parse((submission as any)[1].body)).toMatchObject({ discountCode: null, expectedTotalCents: 7579 });
  expect(retryFailed).not.toHaveBeenCalled(); // Stripe owns completion after submit/token.
});

it.each(['invalid', 'unavailable'])('keeps the %s manual-code warning when NEW20 is automatically applied instead', async result => {
  useCartStore.setState({ discountCode: { ...FIRST_ORDER_DISCOUNT, code: 'RECOVERY50', discountPercentage: 50 } });
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    const body = JSON.parse(String(options?.body));
    if (url.endsWith('validate-discount-code')) {
      return body.code === 'NEW20'
        ? response(200, { valid: true, discount: FIRST_ORDER_DISCOUNT })
        : response(result === 'unavailable' ? 503 : 200, { valid: false });
    }
    throw new Error(`Unexpected payment request: ${url}`);
  });
  vi.stubGlobal('fetch', request);
  await act(async () => root.render(<Harness />));
  await act(async () => mocks.onConfirm!(walletEvent(vi.fn(), 'manual-replacement@example.com'), mocks.elements));
  await act(async () => { await vi.advanceTimersByTimeAsync(350); });
  expect(useCartStore.getState().discountCode?.code).toBe('NEW20');
  expect(host.querySelector('[role="status"]')?.textContent).toContain('removed');
  expect(host.querySelector('[role="status"]')?.textContent).toMatch(/review the updated total/i);
  expect(mocks.elements.submit).not.toHaveBeenCalled();
  expect(mocks.stripe.createConfirmationToken).not.toHaveBeenCalled();
  expect(request.mock.calls.every(([url]) => url.endsWith('validate-discount-code'))).toBe(true);
});

it('handles a discount expiring between preflight and order creation without calling paymentFailed after tokenization', async () => {
  const request = vi.fn(async (url: string) => {
    if (url.endsWith('validate-discount-code')) return response(200, { valid: true });
    if (url.endsWith('stripe-create-payment-intent')) return response(400, { error: 'DISCOUNT_CODE_INVALID', message: 'Expired' });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', request);
  await act(async () => root.render(<Harness />));
  const failed = vi.fn();
  await act(async () => mocks.onConfirm!(walletEvent(failed, 'expired-race@example.com'), mocks.elements));
  expect(mocks.stripe.createConfirmationToken).toHaveBeenCalledOnce();
  expect(failed).not.toHaveBeenCalled();
  expect(useCartStore.getState().discountCode).toBeNull();
  expect(host.textContent).toContain('Review the updated total');
  expect(mocks.success).not.toHaveBeenCalled();
});

it('does not submit an expired code through card checkout either', async () => {
  useCartStore.setState({ discountCode: { ...FIRST_ORDER_DISCOUNT, code: 'EXPIRED-CARD' } });
  const { writeCheckoutCustomerDraft, createEmptyCheckoutCustomer } = await import('./checkoutCustomerDraft');
  writeCheckoutCustomerDraft({ ...createEmptyCheckoutCustomer('card@example.com'), firstName: 'Test', lastName: 'Buyer',
    phone: '5025550100', street: '123 Test St', city: 'Louisville', state: 'KY', zip: '40299' });
  vi.stubGlobal('fetch', vi.fn(async () => response(200, { valid: false })));
  await act(async () => root.render(<StripeCheckout publishableKey="pk_test_mock" total={6063} onError={mocks.error} onSuccess={mocks.success} />));
  await act(async () => host.querySelector<HTMLButtonElement>('.checkout-pay-button')!.click());
  expect(useCartStore.getState().discountCode).toBeNull();
  expect(mocks.elements.submit).not.toHaveBeenCalled();
  expect(mocks.stripe.createConfirmationToken).not.toHaveBeenCalled();
});

it('ignores duplicate confirms and rejects a competing wallet while preflight is pending', async () => {
  let finishValidation!: (value: any) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { finishValidation = resolve; })));
  await act(async () => root.render(<StripeCheckout publishableKey="pk_test_mock" total={6063} onError={mocks.error} onSuccess={mocks.success} />));
  const event = walletEvent(vi.fn(), 'duplicate@example.com');
  let first!: Promise<void>;
  await act(async () => { first = mocks.onConfirm!(event, mocks.elements); });
  await act(async () => mocks.onConfirm!(event, mocks.elements));
  const competing = walletEvent();
  await act(async () => mocks.onConfirm!(competing, mocks.elements));
  expect(competing.paymentFailed).toHaveBeenCalledOnce();
  expect(event.paymentFailed).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledOnce();
  await act(async () => { finishValidation(response(200, { valid: false })); await first; });
  expect(event.paymentFailed).toHaveBeenCalledOnce();
  expect(mocks.elements.submit).not.toHaveBeenCalled();
});

it.each(['unavailable', 'disabled'])('releases an %s wallet once without creating a payment', async reason => {
  const request = vi.fn(); vi.stubGlobal('fetch', request);
  await act(async () => root.render(<StripeCheckout publishableKey="pk_test_mock" total={6063}
    disabled={reason === 'disabled'} onError={mocks.error} onSuccess={mocks.success} />));
  const event = walletEvent();
  await act(async () => mocks.onConfirm!(event, reason === 'unavailable' ? null : mocks.elements));
  await act(async () => mocks.onConfirm!(event, mocks.elements));
  expect(event.paymentFailed).toHaveBeenCalledOnce();
  expect(request).not.toHaveBeenCalled();
  expect(mocks.elements.submit).not.toHaveBeenCalled();
  expect(mocks.stripe.createConfirmationToken).not.toHaveBeenCalled();
});

it('requests a missing wallet phone before any token or payment and exposes an accessible fallback', async () => {
  const request = vi.fn(); vi.stubGlobal('fetch', request);
  await act(async () => root.render(<StripeCheckout publishableKey="pk_test_mock" total={6063}
    onError={mocks.error} onSuccess={mocks.success} />));
  const event = walletEvent(); event.billingDetails.phone = '';
  await act(async () => mocks.onConfirm!(event, mocks.elements));
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  expect(event.paymentFailed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'invalid_payment_data' }));
  expect(host.textContent).toContain('No payment was created.');
  expect(host.querySelector<HTMLInputElement>('#stripe-wallet-phone')?.getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement?.id).toBe('stripe-checkout-error');
  expect(request).not.toHaveBeenCalled();
  expect(mocks.elements.submit).not.toHaveBeenCalled();
  expect(mocks.stripe.createConfirmationToken).not.toHaveBeenCalled();
});
