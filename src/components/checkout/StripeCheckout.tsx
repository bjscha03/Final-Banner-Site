import { useDeliveryAddressCheck } from './useDeliveryAddressCheck';
import { CheckoutAddressInput, applySuggestedAddress, type SuggestedAddress } from './CheckoutAddressInput';
import { trackCheckoutDiagnostic } from '@/lib/checkoutDiagnostics';
import {readBofReferral} from '@/lib/bofCash';
import {authorizedHeaders} from '@/lib/serverAuth';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Elements,
  PaymentElement,
  useElements,
  useStripe,
} from '@stripe/react-stripe-js';
import { type StripeElements, type StripeElementsOptions } from '@stripe/stripe-js';
import { getStripeLoad, PAYMENT_FIELDS_TIMEOUT_MS } from './stripeLoader';
import { CircleAlert, Clock3, CreditCard, Lock, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/lib/auth';
import { useAbandonedCartCapture } from '@/hooks/useAbandonedCartCapture';
import { getStoredAttribution } from '@/lib/attribution';
import {
  awaitBoundedAbandonedCartSnapshot,
  selectAbandonedCartPaymentAttribution,
  splitCaptureName,
  writeStoredAbandonedCartRecoveryAttribution,
  paymentSnapshotRequiredButMissing,
} from '@/lib/abandonedCartCapture';
import {
  trackPaymentInfoAdded,
  trackShippingInfoEntered,
  type AnalyticsItem,
} from '@/lib/analytics';
import { getItemDisplayName, getProductCategory } from '@/lib/product-display';
import { useCartStore, type CanonicalCartQuote } from '@/store/cart';
import {
  type CustomerFormState,
  validateCheckoutCustomer,
} from './checkoutCustomer';
import {
  clearCheckoutCustomerDraft,
  readCheckoutCustomerDraft,
  writeCheckoutCustomerDraft,
} from './checkoutCustomerDraft';
import {
  buildStripeCheckoutSignature,
  clearStripeCheckoutState,
  createStripeCheckoutState,
  isStripeKeyOnlyRecovery,
  observeStripeKeyOnlyAbsence,
  readStripeCheckoutState,
  type StoredStripeCheckout,
  writeStripeCheckoutState,
} from './stripeCheckoutState';
import type {
  ActiveCheckoutMarker,
  CheckoutPaymentPhase,
  CheckoutPaymentStateEvent,
} from './checkoutPaymentState';
import { getStripeExpressShippingRates } from './stripeExpressShipping';
import { isValidCheckoutPhone, selectWalletCheckoutPhone } from './stripeWalletPhone';
import { stripeCardPaymentElementOptions } from './stripePaymentElementOptions';
import { CheckoutCardDivider } from './CheckoutCardDivider';
import IsolatedExpressWallet from './IsolatedExpressWallet';
import { useExpressWalletReadiness } from './useExpressWalletReadiness';
import CheckoutPaymentBar from './CheckoutPaymentBar';
import { createWalletFailureHandler } from './stripeWalletFailure';
import { rememberWelcomeOfferFailure, validateCheckoutDiscount } from './checkoutDiscountPreflight';

interface StripeCheckoutProps {
  orderIntro?: React.ReactNode;
  orderSummary?: React.ReactNode;
  alternativePayment?: React.ReactNode;
  publishableKey: string;
  total: number;
  onSuccess: (orderId: string, orderData?: any) => void;
  onError: (error: any) => void;
  disabled?: boolean;
  /** Loading fields is safe while eligibility is pending; actual cart/payment
   * locks still prevent remounting. Defaults to disabled for other callers. */
  recoveryDisabled?: boolean;
  resumeCheckout?: ActiveCheckoutMarker | null;
  onPaymentStateChange?: (state: CheckoutPaymentStateEvent) => void;
  onCanonicalQuote?: (quote: CanonicalCartQuote, serverTotalCents: number) => boolean;
}

type SubmittedCustomer = {
  email: string;
  name: string;
  phone: string;
  billingAddress: Address;
  shippingAddress: Address;
};

type Address = {
  name: string;
  street: string;
  street2: string;
  city: string;
  state: string;
  zip: string;
  country: string;
};

type WalletDetails = {
  expressPaymentType?: string;
  billingDetails?: any;
  shippingAddress?: any;
};

const CREATE_ENDPOINT = '/.netlify/functions/stripe-create-payment-intent';
const FINALIZE_ENDPOINT = '/.netlify/functions/stripe-finalize-order';
const STATUS_ENDPOINT = '/.netlify/functions/stripe-payment-status';
const POLL_INTERVAL_MS = 2000;
const POLL_ATTEMPTS = 15;
const APP_REQUEST_TIMEOUT_MS = 25_000;
const STATUS_REQUEST_TIMEOUT_MS = 8_000;
const POLL_TOTAL_TIMEOUT_MS = 35_000;
const STRIPE_STAGE_TIMEOUT_MS = 15_000;
const CARD_FIELDS_LOAD_ERROR = 'We could not connect to the secure payment form. Your cart and contact details are saved. Retry the payment form or choose PayPal.';

const readJson = async (response: Response): Promise<any> => {
  try {
    return await response.json();
  } catch {
    return {};
  }
};

const sleep = (milliseconds: number) => new Promise((resolve) => window.setTimeout(resolve, milliseconds));

type StripeOperation = 'elements_submit' | 'create_confirmation_token';

// Only our own pre-request timer may retire a wallet. A server response with
// a similar error code must still go through normal payment reconciliation.
class StripeStageTimeout extends Error {
  readonly code = 'PAYMENT_STAGE_TIMEOUT';

  constructor(readonly operation: StripeOperation) {
    super('The secure payment form did not respond in time. No payment was sent; close it and try again.');
  }
}

const withStripeStageTimeout = async <T,>(operation: Promise<T>, step: StripeOperation = 'elements_submit'): Promise<T> => {
  let timeout: number | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<T>((_, reject) => {
        timeout = window.setTimeout(() => reject(new StripeStageTimeout(step)), STRIPE_STAGE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timeout !== undefined) window.clearTimeout(timeout);
  }
};

const fetchWithTimeout = async (
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> => {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw Object.assign(new Error('The secure payment request timed out.'), {
        code: 'PAYMENT_REQUEST_TIMEOUT',
      });
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
};

const countSupportedWallets = (event: any): number => {
  const methods = event?.availablePaymentMethods || event?.paymentMethods || {};
  const available = (value: any) => value === true || value?.available === true;
  return Number(available(methods.applePay)) + Number(available(methods.googlePay));
};

const humanizeStripeError = (error: any): string => {
  const code = String(
    error?.details?.declineCode
    || error?.decline_code
    || error?.details?.providerCode
    || error?.providerCode
    || error?.code
    || '',
  ).toLowerCase();
  if (code === 'card_declined' || code === 'generic_decline') {
    return 'Your card was declined. Try another card or choose PayPal.';
  }
  if (code === 'insufficient_funds') {
    return 'This card has insufficient funds. Try another payment method.';
  }
  if (code === 'test_mode_live_card') {
    return 'This is a Stripe test checkout. Use test card 4242 4242 4242 4242, any future expiration date, and any CVC. No charge was made.';
  }
  if (code === 'expired_card') return 'This card has expired. Check the date or try another card.';
  if (code === 'incorrect_cvc') return 'The card security code is incorrect. Check it and try again.';
  if (code === 'processing_error') return 'The payment network could not process this card. Please try again.';
  if (code === 'payment_intent_unexpected_state') {
    return 'This payment session expired. Your cart is safe—please try again.';
  }
  if (typeof error?.message === 'string' && error.message.trim()) return error.message.trim();
  return 'We could not complete the payment. Your cart is safe—please try again.';
};

const isDefinitivePaymentFailure = (error: any): boolean => {
  if (error?.paymentStatusUnknown === true || error?.doNotRetry === true) return false;
  const code = String(
    error?.details?.declineCode
    || error?.decline_code
    || error?.details?.providerCode
    || error?.providerCode
    || error?.code
    || '',
  ).toLowerCase();
  const status = String(error?.payment_intent?.status || '').toLowerCase();
  return error?.type === 'card_error'
    || status === 'requires_payment_method'
    || status === 'canceled'
    || [
      'card_declined',
      'expired_card',
      'incorrect_cvc',
      'insufficient_funds',
      'test_mode_live_card',
      'payment_intent_authentication_failure',
      'payment_intent_unexpected_state',
    ].includes(code);
};

const normalizeWalletAddress = (raw: any, fallbackName = ''): Address => ({
  name: raw?.name || fallbackName || '',
  street: raw?.address?.line1 || raw?.line1 || raw?.addressLine?.[0] || '',
  street2: raw?.address?.line2 || raw?.line2 || raw?.addressLine?.[1] || '',
  city: raw?.address?.city || raw?.city || raw?.locality || '',
  state: raw?.address?.state || raw?.state || raw?.administrativeArea || '',
  zip: raw?.address?.postal_code || raw?.postal_code || raw?.postalCode || '',
  country: raw?.address?.country || raw?.country || raw?.countryCode || 'US',
});

const walletCustomer = (event: WalletDetails, fallbackPhone: string): SubmittedCustomer => {
  const billing = event.billingDetails || {};
  const name = billing.name || event.shippingAddress?.name || '';
  const billingAddress = normalizeWalletAddress(billing, name);
  const shippingAddress = normalizeWalletAddress(event.shippingAddress, name);
  return {
    email: billing.email || '',
    name,
    phone: selectWalletCheckoutPhone({
      billingPhone: billing.phone,
      shippingPhone: event.shippingAddress?.phone,
      fallbackPhone,
    }),
    billingAddress,
    shippingAddress,
  };
};

const formCustomer = (customer: CustomerFormState): SubmittedCustomer => {
  const name = `${customer.firstName.trim()} ${customer.lastName.trim()}`.trim();
  const billingAddress: Address = {
    name,
    street: customer.street.trim(),
    street2: customer.street2.trim(),
    city: customer.city.trim(),
    state: customer.state.trim(),
    zip: customer.zip.trim(),
    country: customer.country.trim().toUpperCase(),
  };
  const shippingAddress: Address = customer.shippingSame
    ? billingAddress
    : {
        name: customer.shippingName.trim(),
        street: customer.shippingStreet.trim(),
        street2: customer.shippingStreet2.trim(),
        city: customer.shippingCity.trim(),
        state: customer.shippingState.trim(),
        zip: customer.shippingZip.trim(),
        country: customer.shippingCountry.trim().toUpperCase(),
      };
  return {
    email: customer.email.trim(),
    name,
    phone: customer.phone.trim(),
    billingAddress,
    shippingAddress,
  };
};

const isPaidPayload = (payload: any): boolean => Boolean(
  payload?.ok === true
  && payload?.paid === true
  && (payload?.finalized === true || payload?.order?.payment_status === 'paid')
  && (payload?.orderId || payload?.order?.id)
  && payload?.confirmationToken,
);

const StripeCheckoutForm: React.FC<Omit<StripeCheckoutProps, 'publishableKey'> & {
  signature: string;
  restartCardFields: () => void;
  autoRecoverFields: () => void;
  sdkFailed: boolean;
  sdkFailureCode?: string;
  recoveryAttempt: number;
  onDiscountNotice: (message: string) => void;
}> = ({
  total,
  onSuccess,
  onError,
  disabled = false,
  recoveryDisabled = disabled,
  resumeCheckout,
  onPaymentStateChange,
  onCanonicalQuote,
  signature,
  restartCardFields,
  autoRecoverFields,
  sdkFailed,
  sdkFailureCode,
  recoveryAttempt,
  onDiscountNotice,
  orderIntro,
  orderSummary,
  alternativePayment,
}) => {
  const stripe = useStripe();
  const elements = useElements();
  const { user } = useAuth();
  const { items, discountCode, sameDayHitService, saturdayDelivery } = useCartStore();
  const resumedStripe = resumeCheckout?.provider === 'stripe' ? resumeCheckout : null;
  const { availability: walletAvailability, ready: walletsReady, report: reportWallet } = useExpressWalletReadiness();
  const availableWalletCount = Object.values(walletAvailability).filter(Boolean).length;
  const walletsAvailable = availableWalletCount > 0;
  const [walletPhoneRequired, setWalletPhoneRequired] = useState(false);
  const [walletVersions, setWalletVersions] = useState({ applePay: 0, googlePay: 0 });
  const walletVersionsRef = useRef(walletVersions);
  const [cardReady, setCardReady] = useState(false);
  const [cardNeedsReload, setCardNeedsReload] = useState(false);
  const [isPreparingCard, setIsPreparingCard] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isPolling, setIsPolling] = useState(false);
  const [verificationMessage, setVerificationMessage] = useState<string | null>(() => (
    resumedStripe
      ? (resumedStripe.phase === 'requires_action'
          ? 'Restoring the bank authentication required for this payment…'
          : 'Restoring and securely verifying your payment…')
      : null
  ));
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [checkoutNotice, setCheckoutNotice] = useState<string | null>(null);
  const [pendingNextAction, setPendingNextAction] = useState<{
    paymentIntentId: string;
    clientSecret: string;
  } | null>(null);
  const [customer, setCustomer] = useState<CustomerFormState>(() => (
    readCheckoutCustomerDraft(user?.email || '')
  ));
  const addressCheck = useDeliveryAddressCheck(customer, setCustomer);
  const {
    markPaymentStarted,
    getCartId: getAbandonedCartId,
    getSessionId: getAbandonedCartSessionId,
    getRecoveryAttribution: getAbandonedCartRecoveryAttribution,
  } = useAbandonedCartCapture({
    customer,
    estimatedTotalCents: total,
  });
  const initialState = useMemo(() => {
    const stored = readStripeCheckoutState(signature) || createStripeCheckoutState(signature);
    if (!resumedStripe?.checkoutKey) return stored;
    return {
      ...stored,
      checkoutKey: resumedStripe.checkoutKey,
      orderId: resumedStripe.orderId || stored.orderId,
      paymentIntentId: resumedStripe.paymentIntentId || stored.paymentIntentId,
      phase: resumedStripe.phase === 'requires_action'
        ? 'requires_action' as const
        : resumedStripe.phase === 'verifying' || resumedStripe.phase === 'processing'
          ? 'verifying' as const
          : 'confirming' as const,
      updatedAt: resumedStripe.updatedAt,
    };
  }, [resumedStripe?.checkoutKey, resumedStripe?.orderId, resumedStripe?.paymentIntentId, resumedStripe?.phase, resumedStripe?.updatedAt, signature]);
  // Recovery present when this form mounts is the only state that may start an
  // automatic status poll. A normal payment click synchronously updates the
  // parent recovery prop; treating that update as startup recovery would begin
  // polling mid-confirmation and tear down the wallet Element before Stripe can
  // create its ConfirmationToken.
  const startupRecoveryRef = useRef<StoredStripeCheckout>(initialState);
  const recoveryRef = useRef<StoredStripeCheckout>(initialState);
  const paymentFlightRef = useRef<Promise<void> | null>(null);
  const cardSubmissionRef = useRef(false);
  const walletSubmissionRef = useRef(false);
  const activeWalletRef = useRef<ReturnType<typeof createWalletFailureHandler> | null>(null);
  const handledWalletEventsRef = useRef(new WeakSet<object>());
  const pollingFlightRef = useRef<Promise<void> | null>(null);
  const initialPollStartedForKeyRef = useRef<string | null>(null);
  const keyOnlyRecoveryRef = useRef(isStripeKeyOnlyRecovery(initialState));
  const nextActionFlightRef = useRef<Promise<void> | null>(null);
  const nextActionAttemptedRef = useRef(new Set<string>());
  const mountedRef = useRef(true);
  const customerDetailsRef = useRef<HTMLDivElement>(null);
  const checkoutErrorRef = useRef<HTMLDivElement>(null);
  const walletPhoneRef = useRef<HTMLInputElement>(null);
  const submittedCustomerRef = useRef<SubmittedCustomer | null>(null);
  const shippingTrackedRef = useRef(false);
  const paymentTrackedRef = useRef(new Set<string>());

  const analyticsItems = useMemo<AnalyticsItem[]>(() => items.map((item) => {
    const quantity = Math.max(1, Number(item.quantity || 1));
    return {
      item_id: String(item.id),
      item_name: getItemDisplayName(item),
      item_category: getProductCategory(item.product_type),
      item_variant: item.material || item.product_type || 'banner',
      price: Math.round(Number(item.line_total_cents || 0) / quantity),
      quantity,
    };
  }), [items]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeWalletRef.current?.handOff();
    };
  }, []);

  useEffect(() => {
    if (!checkoutError) return;
    window.requestAnimationFrame(() => {
      checkoutErrorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      checkoutErrorRef.current?.focus({ preventScroll: true });
    });
  }, [checkoutError]);

  useEffect(() => {
    if (!customer.email && user?.email) {
      setCustomer((current) => {
        const next = { ...current, email: user.email || '' };
        writeCheckoutCustomerDraft(next);
        return next;
      });
    }
  }, [customer.email, user?.email]);

  useEffect(() => {
    if (cardNeedsReload) return;
    if (verificationMessage) {
      // Status recovery removes the card iframe. A newly mounted iframe must
      // report its own readiness before another card attempt can start.
      setCardReady(false);
      return;
    }
    if (stripe && elements && cardReady) {
      setCheckoutError((current) => current === CARD_FIELDS_LOAD_ERROR ? null : current);
      return;
    }
    const fail = () => {
      trackCheckoutDiagnostic('payment_fields_load_failed', {
        provider: 'stripe', method: 'card', stage: sdkFailed ? 'sdk_load_error' : stripe && elements ? 'card_ready_timeout' : 'sdk_timeout',
        ...(sdkFailed && sdkFailureCode ? { code: sdkFailureCode } : {}),
      }, { attempt: recoveryAttempt, recoveryAttempted: recoveryAttempt > 0,
        // This report is sent before automatic recovery. It is not its outcome.
        recovery: recoveryAttempt > 0 ? 'retry_failed' : 'initial_failure' });
      setCheckoutError(CARD_FIELDS_LOAD_ERROR);
    };
    if (sdkFailed) { fail(); return; }
    const timeout = window.setTimeout(fail, PAYMENT_FIELDS_TIMEOUT_MS);
    return () => window.clearTimeout(timeout);
  }, [cardNeedsReload, cardReady, elements, stripe, verificationMessage, sdkFailed, sdkFailureCode, recoveryAttempt]);

  const persistRecovery = useCallback((updates: Partial<StoredStripeCheckout>) => {
    const next: StoredStripeCheckout = {
      ...recoveryRef.current,
      ...updates,
      signature,
      updatedAt: Date.now(),
    };
    recoveryRef.current = next;
    writeStripeCheckoutState(next);
    const phase: CheckoutPaymentPhase = next.phase === 'confirming'
      ? 'authorizing'
      : next.phase === 'requires_action'
        ? 'requires_action'
        : 'verifying';
    onPaymentStateChange?.({
      active: next.phase !== 'idle',
      provider: 'stripe',
      checkoutKey: next.checkoutKey,
      phase,
      orderId: next.orderId,
      paymentIntentId: next.paymentIntentId,
      totalCents: total,
    });
  }, [onPaymentStateChange, signature, total]);

  const clearRecovery = useCallback(() => {
    const completedCheckoutKey = recoveryRef.current.checkoutKey;
    clearStripeCheckoutState(signature);
    recoveryRef.current = createStripeCheckoutState(signature);
    nextActionAttemptedRef.current.clear();
    keyOnlyRecoveryRef.current = false;
    setPendingNextAction(null);
    onPaymentStateChange?.({
      active: false,
      provider: 'stripe',
      checkoutKey: completedCheckoutKey,
      phase: 'verifying',
      totalCents: total,
    });
  }, [onPaymentStateChange, signature, total]);

  const rotateRecovery = useCallback(() => {
    const abandonedCheckoutKey = recoveryRef.current.checkoutKey;
    clearStripeCheckoutState(signature);
    const next = createStripeCheckoutState(signature);
    recoveryRef.current = next;
    writeStripeCheckoutState(next);
    nextActionAttemptedRef.current.clear();
    keyOnlyRecoveryRef.current = false;
    setPendingNextAction(null);
    onPaymentStateChange?.({
      active: false,
      provider: 'stripe',
      checkoutKey: abandonedCheckoutKey,
      phase: 'verifying',
      totalCents: total,
    });
  }, [onPaymentStateChange, signature, total]);

  const resetForRetry = useCallback((message?: string | null) => {
    nextActionAttemptedRef.current.clear();
    keyOnlyRecoveryRef.current = false;
    persistRecovery({ paymentIntentId: null, phase: 'idle' });
    setPendingNextAction(null);
    if (mountedRef.current) {
      setIsProcessing(false);
      setIsPolling(false);
      setVerificationMessage(null);
      setCheckoutError(message || null);
    }
  }, [persistRecovery]);

  const selectAddress = (address: SuggestedAddress, shipping: boolean) => {
    setCustomer(current => {
      const next = applySuggestedAddress(current, address, shipping);
      writeCheckoutCustomerDraft(next);
      return next;
    });
    setCheckoutError(null);
  };

  const updateCustomer = <K extends keyof CustomerFormState>(
    field: K,
    value: CustomerFormState[K],
  ) => {
    setCustomer((current) => {
      const next = { ...current, [field]: value };
      writeCheckoutCustomerDraft(next);
      return next;
    });
    setCheckoutError(null);
  };

  const finishPaid = useCallback((payload: any) => {
    if (!isPaidPayload(payload)) {
      throw new Error('The payment was received, but the order is still being verified.');
    }
    const orderId = payload.orderId || payload.order.id;
    const order = payload.order || {};
    clearRecovery();
    writeStoredAbandonedCartRecoveryAttribution(null);
    setIsProcessing(false);
    setIsPolling(false);
    setVerificationMessage(null);
    setCheckoutError(null);
    clearCheckoutCustomerDraft();
    trackCheckoutDiagnostic('payment_succeeded', { provider: 'stripe' });
    onSuccess(orderId, {
      ...order,
      orderId,
      orderNumber: payload.orderNumber || order.order_number || null,
      orderConfirmationToken: payload.confirmationToken,
      shippingAddress: payload.shippingAddress
        || order.shippingAddress
        || order.shipping_address
        || submittedCustomerRef.current?.shippingAddress
        || null,
      customerEmail: payload.customerEmail || order.customer_email || submittedCustomerRef.current?.email || null,
      customerName: payload.customerName || order.customer_name || submittedCustomerRef.current?.name || null,
      customerPhone: payload.customerPhone || order.customer_phone || submittedCustomerRef.current?.phone || null,
      subtotal_cents: order.subtotal_cents,
      tax_cents: order.tax_cents,
      shipping_cents: order.shipping_cents,
      total_cents: order.total_cents,
      applied_discount_cents: order.applied_discount_cents,
      applied_discount_label: order.applied_discount_label,
      applied_discount_type: order.applied_discount_type,
    });
  }, [clearRecovery, onSuccess]);

  const pollPaymentStatus = useCallback(async (attempts = POLL_ATTEMPTS): Promise<void> => {
    if (pollingFlightRef.current) return pollingFlightRef.current;
    const flight = (async () => {
      const { checkoutKey } = recoveryRef.current;
      if (!checkoutKey) return;
      setIsPolling(true);
      setIsProcessing(false);
      setCheckoutError(null);
      setVerificationMessage('Your payment is being securely verified. Please keep this page open.');
      persistRecovery({ phase: 'verifying' });
      let absentKeyObservations = 0;
      const pollingStartedAt = Date.now();

      for (let attempt = 0; attempt < attempts && mountedRef.current; attempt += 1) {
        if (Date.now() - pollingStartedAt >= POLL_TOTAL_TIMEOUT_MS) break;
        try {
          const response = await fetchWithTimeout(STATUS_ENDPOINT, {
            method: 'POST',
            credentials: 'same-origin',
            headers: authorizedHeaders({ 'Content-Type': 'application/json', Accept: 'application/json' }),
            body: JSON.stringify({ checkoutKey }),
          }, STATUS_REQUEST_TIMEOUT_MS);
          const payload = await readJson(response);
          if (response.ok && isPaidPayload(payload)) {
            finishPaid(payload);
            return;
          }

          const boundOrderId = typeof payload?.orderId === 'string' ? payload.orderId : null;
          const boundPaymentIntentId = typeof payload?.paymentIntentId === 'string'
            ? payload.paymentIntentId
            : null;
          if (boundOrderId || boundPaymentIntentId) {
            if (boundPaymentIntentId || payload?.activePayment === true) {
              keyOnlyRecoveryRef.current = false;
            }
            persistRecovery({
              orderId: boundOrderId || recoveryRef.current.orderId,
              paymentIntentId: boundPaymentIntentId || recoveryRef.current.paymentIntentId,
              phase: payload?.status === 'requires_action' ? 'requires_action' : 'verifying',
            });
          }

          if (
            payload?.status === 'requires_action'
            && payload?.requiresAction === true
            && typeof payload?.clientSecret === 'string'
            && payload.clientSecret
            && boundPaymentIntentId
          ) {
            // Never surprise the customer by reopening a wallet/3DS sheet from
            // a poll or reload. Authentication resumes only from their button.
            setPendingNextAction({
              paymentIntentId: boundPaymentIntentId,
              clientSecret: payload.clientSecret,
            });
            setIsPolling(false);
            setIsProcessing(false);
            setVerificationMessage('Your bank needs one more authentication step. Select Resume secure authentication to continue.');
            return;
          }

          const keyIsNotStarted = response.status === 404 || payload?.status === 'not_started';
          if (keyOnlyRecoveryRef.current && keyIsNotStarted) {
            // A lost browser response can race the server's first durable
            // order write. This state is reconstructed after a reload as well
            // as after an in-page fetch failure. Require the full bounded
            // absence window before declaring the flight safe to retry.
            const observation = observeStripeKeyOnlyAbsence(absentKeyObservations);
            absentKeyObservations = observation.observations;
            if (observation.safeToRetry) {
              keyOnlyRecoveryRef.current = false;
              resetForRetry();
              return;
            }
          } else if (response.status === 404 || payload?.safeToRetry === true) {
            keyOnlyRecoveryRef.current = false;
            resetForRetry();
            return;
          } else {
            absentKeyObservations = 0;
          }

          const verificationLocked = payload?.doNotRetry === true
            || payload?.paymentStatusUnknown === true
            || payload?.details?.doNotRetry === true
            || payload?.details?.paymentStatusUnknown === true;
          const terminal = !verificationLocked && (
            response.status === 409
            || ['requires_payment_method', 'canceled'].includes(payload?.status)
          );
          if (terminal) {
            const message = humanizeStripeError(payload);
            resetForRetry(message);
            onError(Object.assign(new Error(message), {
              userMessage: message,
              code: payload?.code || payload?.error || null,
              providerCode: payload?.providerCode || payload?.details?.providerCode || null,
              decline_code: payload?.declineCode || payload?.details?.declineCode || null,
            }));
            return;
          }
        } catch {
          // A transient status failure is safe to retry. Stripe/webhooks remain
          // authoritative and the persisted identifiers survive a refresh.
        }
        if (attempt < attempts - 1) await sleep(POLL_INTERVAL_MS);
      }

      if (mountedRef.current) {
        setIsPolling(false);
        setVerificationMessage('Verification is taking longer than usual. Your cart is safe, and you will not be charged twice.');
      }
    })().finally(() => {
      pollingFlightRef.current = null;
    });
    pollingFlightRef.current = flight;
    return flight;
  }, [finishPaid, onError, persistRecovery, resetForRetry]);

  useEffect(() => {
    const startupRecovery = startupRecoveryRef.current;
    if (!startupRecovery.checkoutKey || startupRecovery.phase === 'idle') return;
    if (initialPollStartedForKeyRef.current === startupRecovery.checkoutKey) return;
    initialPollStartedForKeyRef.current = startupRecovery.checkoutKey;
    void pollPaymentStatus();
  }, [pollPaymentStatus]);

  useEffect(() => {
    if (!resumedStripe?.checkoutKey) return;
    const current = recoveryRef.current;
    const resumedPhase = resumedStripe.phase === 'requires_action'
      ? 'requires_action'
      : resumedStripe.phase === 'authorizing'
        ? 'confirming'
        : 'verifying';
    const changed = current.checkoutKey !== resumedStripe.checkoutKey
      || (!current.orderId && Boolean(resumedStripe.orderId))
      || (!current.paymentIntentId && Boolean(resumedStripe.paymentIntentId))
      || current.phase !== resumedPhase;
    if (!changed) return;
    const next: StoredStripeCheckout = {
      ...current,
      checkoutKey: resumedStripe.checkoutKey,
      orderId: resumedStripe.orderId || current.orderId,
      paymentIntentId: resumedStripe.paymentIntentId || current.paymentIntentId,
      phase: resumedPhase,
      updatedAt: resumedStripe.updatedAt,
    };
    recoveryRef.current = next;
    writeStripeCheckoutState(next);
    void pollPaymentStatus();
  }, [pollPaymentStatus, resumedStripe?.checkoutKey, resumedStripe?.orderId, resumedStripe?.paymentIntentId, resumedStripe?.phase, resumedStripe?.updatedAt]);

  const trackCheckoutDetails = useCallback((method: string) => {
    if (!shippingTrackedRef.current) {
      shippingTrackedRef.current = trackShippingInfoEntered({
        items: analyticsItems,
        value: total,
        coupon: discountCode?.code.startsWith('BOFCASH-') ? 'BOFCASH' : discountCode?.code || null,
      });
    }
    if (!paymentTrackedRef.current.has(method)) {
      const queued = trackPaymentInfoAdded({
        paymentType: 'stripe',
        items: analyticsItems,
        value: total,
        coupon: discountCode?.code.startsWith('BOFCASH-') ? 'BOFCASH' : discountCode?.code || null,
      });
      if (queued) paymentTrackedRef.current.add(method);
    }
  }, [analyticsItems, discountCode?.code, total]);

  const postJson = useCallback(async (url: string, body: Record<string, unknown>) => {
    const response = await fetchWithTimeout(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: authorizedHeaders({ 'Content-Type': 'application/json', Accept: 'application/json' }),
      body: JSON.stringify(body),
    }, APP_REQUEST_TIMEOUT_MS);
    const payload = await readJson(response);
    return { response, payload };
  }, []);

  const finalizeOrder = useCallback(async () => {
    const { paymentIntentId, orderId, checkoutKey } = recoveryRef.current;
    if (!paymentIntentId || !orderId) throw new Error('Payment verification details are missing.');
    try {
      const { response, payload } = await postJson(FINALIZE_ENDPOINT, {
        paymentIntentId,
        orderId,
        checkoutKey,
      });
      if (response.ok && isPaidPayload(payload)) {
        finishPaid(payload);
        return;
      }
      if (response.status === 202 || payload?.status === 'processing') {
        await pollPaymentStatus();
        return;
      }
      const verificationLocked = payload?.doNotRetry === true
        || payload?.paymentStatusUnknown === true
        || payload?.details?.doNotRetry === true
        || payload?.details?.paymentStatusUnknown === true;
      const terminal = !verificationLocked && (
        response.status === 409
        || ['requires_payment_method', 'canceled'].includes(payload?.status)
      );
      if (terminal) {
        const message = humanizeStripeError(payload);
        trackCheckoutDiagnostic('provider_error', { provider: 'stripe', stage: 'finalize', code: payload?.code || payload?.details?.providerCode });
        resetForRetry(message);
        onError(Object.assign(new Error(message), {
          userMessage: message,
          code: payload?.code || payload?.error || null,
          providerCode: payload?.providerCode || payload?.details?.providerCode || null,
          decline_code: payload?.declineCode || payload?.details?.declineCode || null,
        }));
        return;
      }
      await pollPaymentStatus();
    } catch {
      await pollPaymentStatus();
    }
  }, [finishPaid, onError, pollPaymentStatus, postJson, resetForRetry]);

  const resumeRequiredAction = useCallback((): Promise<void> => {
    if (nextActionFlightRef.current) return nextActionFlightRef.current;
    const pending = pendingNextAction;
    if (!stripe || !pending) return Promise.resolve();

    const flight = (async () => {
      setIsProcessing(true);
      setCheckoutError(null);
      setVerificationMessage('Opening your bank’s secure authentication…');
      persistRecovery({
        paymentIntentId: pending.paymentIntentId,
        phase: 'requires_action',
      });
      nextActionAttemptedRef.current.add(pending.paymentIntentId);
      const actionResult = await stripe.handleNextAction({ clientSecret: pending.clientSecret });
      if (actionResult.error) {
        if (isDefinitivePaymentFailure(actionResult.error)) {
          const message = humanizeStripeError(actionResult.error);
          resetForRetry(message);
          onError(Object.assign(new Error(message), {
            userMessage: message,
            code: actionResult.error.code || null,
            providerCode: actionResult.error.code || null,
            decline_code: actionResult.error.decline_code || null,
          }));
          return;
        }
        // Network/browser interruption is ambiguous. Keep the exact binding
        // and explicit resume button; never auto-open authentication again.
        setVerificationMessage('Authentication was interrupted before we received a final result. Check payment status, then resume only if prompted.');
        setCheckoutError(null);
        persistRecovery({ phase: 'requires_action' });
        return;
      }

      setPendingNextAction(null);
      persistRecovery({ phase: 'verifying' });
      await finalizeOrder();
    })().finally(() => {
      nextActionFlightRef.current = null;
      if (mountedRef.current) setIsProcessing(false);
    });
    nextActionFlightRef.current = flight;
    return flight;
  }, [finalizeOrder, onError, pendingNextAction, persistRecovery, resetForRetry, stripe]);

  const completePayment = useCallback(async (
    method: string,
    submittedCustomer: SubmittedCustomer,
    paymentElements: StripeElements | null = elements,
  ) => {
    if (!stripe || !paymentElements) throw new Error('Secure payment fields are still loading.');
    if (disabled) throw new Error('Please resolve the cart issue above before paying.');

    // Redirect-based authentication returns to checkout, where the persisted
    // PaymentIntent/order binding is verified server-side before we navigate
    // to the success page. The success page is never used as fulfillment.
    const returnUrl = `${window.location.origin}/checkout?stripe_return=1`;

    // Do not mutate React or parent recovery state while Stripe is turning the
    // mounted wallet/card Element into a ConfirmationToken. That avoids a
    // rerender during the native wallet handshake. This bounded stage is also
    // safely retryable: no PaymentIntent or charge exists until the POST below.
    const submittedName = splitCaptureName(submittedCustomer.name);
    const paymentSnapshot = markPaymentStarted({
      email: submittedCustomer.email,
      phone: submittedCustomer.phone,
      ...submittedName,
    });
    const tokenResult = await withStripeStageTimeout(stripe.createConfirmationToken({
      elements: paymentElements,
      params: {
        payment_method_data: {
          billing_details: {
            name: submittedCustomer.name || undefined,
            email: submittedCustomer.email || undefined,
            phone: submittedCustomer.phone || undefined,
            address: {
              line1: submittedCustomer.billingAddress.street || undefined,
              line2: submittedCustomer.billingAddress.street2 || undefined,
              city: submittedCustomer.billingAddress.city || undefined,
              state: submittedCustomer.billingAddress.state || undefined,
              postal_code: submittedCustomer.billingAddress.zip || undefined,
              country: submittedCustomer.billingAddress.country || 'US',
            },
          },
        },
        shipping: {
          name: submittedCustomer.shippingAddress.name || submittedCustomer.name,
          phone: submittedCustomer.phone || undefined,
          address: {
            line1: submittedCustomer.shippingAddress.street,
            line2: submittedCustomer.shippingAddress.street2 || undefined,
            city: submittedCustomer.shippingAddress.city,
            state: submittedCustomer.shippingAddress.state,
            postal_code: submittedCustomer.shippingAddress.zip,
            country: submittedCustomer.shippingAddress.country || 'US',
          },
        },
        return_url: returnUrl,
      },
    }), 'create_confirmation_token');
    if (tokenResult.error || !tokenResult.confirmationToken) {
      throw tokenResult.error || new Error('Could not securely prepare this payment.');
    }

    // Let the payment-stage snapshot finish while Stripe prepares its native
    // confirmation token. This closes the first-snapshot race without delaying
    // the wallet handshake indefinitely.
    const capturedSnapshot = await awaitBoundedAbandonedCartSnapshot(paymentSnapshot);
    // A dismissed wallet form cannot start a payment from a late token.
    // Once the POST starts, reconciliation must still run even after unmount.
    if (method !== 'card' && !mountedRef.current) return;
    const recoveryAttribution = getAbandonedCartRecoveryAttribution();
    const storedCartId = getAbandonedCartId();
    const abandonedCartSessionId = getAbandonedCartSessionId();
    if (paymentSnapshotRequiredButMissing({
      capturedCartId: capturedSnapshot?.cartId,
      storedCartId,
      sessionId: abandonedCartSessionId,
      recoveryAttribution,
    })) {
      throw new Error('We could not secure this cart before payment. Please try payment again.');
    }
    const abandonedCartAttribution = selectAbandonedCartPaymentAttribution({
      recoveryAttribution,
      capturedCartId: capturedSnapshot?.cartId,
      storedCartId,
      sessionId: abandonedCartSessionId,
    });

    submittedCustomerRef.current = submittedCustomer;
    setCheckoutError(null);
    setCheckoutNotice(null);
    onDiscountNotice('');
    setVerificationMessage(null);
    setIsProcessing(true);
    persistRecovery({ phase: 'confirming' });
    trackCheckoutDetails(method);

    let createResult: Awaited<ReturnType<typeof postJson>>;
    try {
      createResult = await postJson(CREATE_ENDPOINT, {
        confirmationTokenId: tokenResult.confirmationToken.id,
        checkoutKey: recoveryRef.current.checkoutKey,
        items,
        expectedTotalCents: total,
        userId: user?.id || null,
        ...abandonedCartAttribution,
        customer: {
          email: submittedCustomer.email,
          name: submittedCustomer.name,
          phone: submittedCustomer.phone,
        },
        billingAddress: submittedCustomer.billingAddress,
        shippingAddress: submittedCustomer.shippingAddress,
        discountCode: discountCode?.code ? { code: discountCode.code } : null,
        bofReferralCode: readBofReferral(),
        sameDayHitService,
        saturdayDelivery,
        attribution: getStoredAttribution(),
      });
    } catch (error) {
      // The POST may have reached the server even when its response was lost.
      // Keep the checkout-key-only marker and ask the server for its bound
      // state; a 404/not_started response is what safely unlocks a retry.
      persistRecovery({ phase: 'verifying' });
      throw Object.assign(
        error instanceof Error ? error : new Error('Payment confirmation response was interrupted.'),
        { paymentStatusUnknown: true, checkoutKeyOnlyRecovery: true },
      );
    }
    const { response, payload } = createResult;
    if (response.ok && isPaidPayload(payload)) {
      finishPaid(payload);
      return;
    }
    const recoveryDetails = payload?.details || {};
    if (
      response.status === 409
      && (payload?.error === 'STALE_CART_TOTAL' || payload?.code === 'STALE_CART_TOTAL')
      && recoveryDetails.restartCheckout === true
      && recoveryDetails.canonicalQuote
    ) {
      const serverTotalCents = Number(recoveryDetails.serverTotalCents);
      const applied = onCanonicalQuote?.(
        recoveryDetails.canonicalQuote as CanonicalCartQuote,
        serverTotalCents,
      ) === true;
      rotateRecovery();
      throw Object.assign(new Error(applied
        ? 'The server found updated pricing. Review the new total before submitting a fresh payment.'
        : 'The server found updated pricing, but this cart could not be updated safely. Refresh checkout before paying.'), {
        code: 'STALE_CART_TOTAL',
        canonicalQuoteApplied: applied,
        expectedTotalCents: total, serverTotalCents,
        requestId: response.headers.get('x-nf-request-id') || undefined,
      });
    }
    if (
      payload?.error === 'CHECKOUT_DETAILS_CHANGED'
      && recoveryDetails.restartCheckout === true
    ) {
      // The cart is unchanged but the recipient/contact details were edited.
      // The old idempotency key is deliberately abandoned so the next click
      // creates a new, correctly bound pending order. Declines never use this.
      rotateRecovery();
      throw Object.assign(new Error(payload?.message || 'Checkout details changed. Review them and try again.'), {
        code: 'CHECKOUT_DETAILS_CHANGED',
      });
    }
    const recoveryOrderId = recoveryDetails.orderId || payload?.orderId;
    const recoveryPaymentIntentId = recoveryDetails.paymentIntentId || payload?.paymentIntentId;
    if (
      typeof recoveryOrderId === 'string'
      && typeof recoveryPaymentIntentId === 'string'
      && recoveryPaymentIntentId.startsWith('pi_')
    ) {
      // Persist even when the create/confirm response is a 503. The server may
      // have confirmed the payment before its Stripe request failed, so status
      // recovery must win over presenting another charge button.
      persistRecovery({
        orderId: recoveryOrderId,
        paymentIntentId: recoveryPaymentIntentId,
        phase: response.ok ? 'confirming' : 'verifying',
      });
    }
    if (!response.ok || !payload?.clientSecret || !payload?.paymentIntentId || !payload?.orderId) {
      const message = payload?.message || payload?.error || 'The cart changed before payment. Review your total and try again.';
      throw Object.assign(new Error(message), {
        type: response.status === 402 ? 'card_error' : undefined,
        status: response.status,
        requestId: response.headers.get('x-nf-request-id') || undefined,
        code: response.status === 402
          ? (recoveryDetails.providerCode || recoveryDetails.stripeCode || recoveryDetails.code || 'card_declined')
          : (payload?.code || payload?.error),
        payment_intent: recoveryDetails.status
          ? { status: recoveryDetails.status }
          : undefined,
        paymentStatusUnknown: recoveryDetails.paymentStatusUnknown === true,
        doNotRetry: recoveryDetails.doNotRetry === true,
      });
    }
    if (Number(payload.amount) !== total || String(payload.currency).toLowerCase() !== 'usd') {
      throw new Error('Your total changed before payment. Review the updated cart and try again.');
    }

    persistRecovery({ orderId: payload.orderId, paymentIntentId: payload.paymentIntentId, phase: 'confirming' });

    // The server creates *and confirms* the PaymentIntent with the
    // ConfirmationToken. Stripe.js is only responsible for a customer action
    // (for example 3DS) when Stripe explicitly reports requires_action. A
    // second client-side confirmation would be incompatible with that flow.
    if (payload.status === 'requires_action') {
      nextActionAttemptedRef.current.add(payload.paymentIntentId);
      persistRecovery({ phase: 'requires_action' });
      const actionResult = await stripe.handleNextAction({
        clientSecret: payload.clientSecret,
      });
      if (actionResult.error) {
        if (isDefinitivePaymentFailure(actionResult.error)) throw actionResult.error;
        setPendingNextAction({
          paymentIntentId: payload.paymentIntentId,
          clientSecret: payload.clientSecret,
        });
        setVerificationMessage('Authentication was interrupted before we received a final result. Check payment status, then resume only if prompted.');
        persistRecovery({ phase: 'requires_action' });
        return;
      }
    } else if (['requires_payment_method', 'canceled'].includes(payload.status)) {
      throw Object.assign(new Error('The payment method was not accepted. Try another card or choose PayPal.'), {
        code: 'card_declined',
        payment_intent: { status: payload.status },
      });
    }
    await finalizeOrder();
  }, [
    disabled,
    discountCode?.code,
    elements,
    finalizeOrder,
    finishPaid,
    getAbandonedCartId,
    getAbandonedCartRecoveryAttribution,
    getAbandonedCartSessionId,
    items,
    markPaymentStarted,
    onCanonicalQuote,
    onDiscountNotice,
    persistRecovery,
    postJson,
    rotateRecovery,
    sameDayHitService,
    saturdayDelivery,
    stripe,
    total,
    trackCheckoutDetails,
    user?.id,
  ]);

  const recoverRejectedDiscount = useCallback((submittedCustomer: SubmittedCustomer, unavailable = false) => {
    const code = discountCode?.code;
    const message = unavailable
      ? 'We could not verify your discount code, so it has been removed for now. You can retry the offer or review the updated total before choosing your payment method again. No payment was taken.'
      : 'Your discount code could not be applied and has been removed. Review the updated total, then choose your payment method again. No payment was taken.';
    // The caller settles the wallet BEFORE any state changes can remount it.
    resetForRetry(message);
    if (code) rememberWelcomeOfferFailure(code, submittedCustomer.email, unavailable ? 'unavailable' : 'ineligible');
    const draft = { ...readCheckoutCustomerDraft(), email: submittedCustomer.email };
    writeCheckoutCustomerDraft(draft);
    setCustomer(draft);
    onDiscountNotice(message);
    if (useCartStore.getState().discountCode?.code === code) useCartStore.getState().removeDiscountCode();
    return message;
  }, [discountCode?.code, onDiscountNotice, resetForRetry]);

  const checkDiscountBeforePayment = async (submitted: SubmittedCustomer, method: string,
    failWallet?: ReturnType<typeof createWalletFailureHandler>) => {
    if (!discountCode?.code) return true;
    const validation = await validateCheckoutDiscount({
      code: discountCode.code, email: submitted.email, userId: user?.id || null, items,
      cartId: getAbandonedCartRecoveryAttribution()?.cartId || getAbandonedCartId() || null,
      checkoutKey: recoveryRef.current.checkoutKey,
    });
    if (!mountedRef.current || (failWallet && !failWallet.isActive())) return false;
    if (validation === 'valid') return true;
    failWallet?.({ reason: 'fail', message: 'The discount could not be applied. Review the updated total before paying.' });
    const code = validation === 'unavailable' ? 'DISCOUNT_VALIDATION_UNAVAILABLE' : 'DISCOUNT_CODE_INVALID';
    trackCheckoutDiagnostic('validation_blocked', { provider: 'stripe', method, stage: 'discount_preflight', code });
    const message = recoverRejectedDiscount(submitted, validation === 'unavailable');
    onError(Object.assign(new Error(message), { userMessage: message, code }));
    return false;
  };

  const startPayment = useCallback((method: string, submittedCustomer: SubmittedCustomer, paymentElements?: StripeElements) => {
    if (paymentFlightRef.current) return paymentFlightRef.current;
    const flight = completePayment(method, submittedCustomer, paymentElements)
      .catch(async (error) => {
        const hasProviderBinding = Boolean(
          recoveryRef.current.paymentIntentId && recoveryRef.current.orderId,
        );
        const requiresKeyOnlyRecovery = error?.checkoutKeyOnlyRecovery === true
          || error?.paymentStatusUnknown === true
          || error?.doNotRetry === true;
        if (!hasProviderBinding && requiresKeyOnlyRecovery) keyOnlyRecoveryRef.current = true;
        if ((hasProviderBinding || requiresKeyOnlyRecovery) && !isDefinitivePaymentFailure(error)) {
          setCheckoutError(null);
          trackCheckoutDiagnostic('payment_verifying', { provider: 'stripe', method });
          setVerificationMessage('We are checking whether the payment completed. Please do not submit it again.');
          await pollPaymentStatus();
          return;
        }
        // Let the originating wallet replace its own Elements group and
        // report the timeout once, with the exact operation that stalled.
        if (paymentElements && error instanceof StripeStageTimeout) throw error;
        const rejectedDiscount = error?.code === 'DISCOUNT_CODE_INVALID' && !hasProviderBinding;
        const message = rejectedDiscount
          ? recoverRejectedDiscount(submittedCustomer)
          : humanizeStripeError(error);
        trackCheckoutDiagnostic(rejectedDiscount ? 'validation_blocked' : 'provider_error', { provider: 'stripe', method, code: error?.code || error?.details?.providerCode }, {
          expectedTotalCents: error?.expectedTotalCents, serverTotalCents: error?.serverTotalCents,
          canonicalQuoteApplied: error?.canonicalQuoteApplied, requestId: error?.requestId,
          status: error?.status,
          stage: rejectedDiscount ? 'discount_review_before_charge' : error?.code === 'STALE_CART_TOTAL' ? 'price_review_before_charge' : 'payment_submission',
        });
        resetForRetry(message);
        onError(Object.assign(new Error(message), {
          userMessage: message,
          code: error?.code || null,
          providerCode: error?.providerCode || error?.details?.providerCode || null,
          decline_code: error?.decline_code || error?.details?.declineCode || null,
        }));
        throw error;
      })
      .finally(() => {
        paymentFlightRef.current = null;
        if (mountedRef.current) setIsProcessing(false);
      });
    paymentFlightRef.current = flight;
    return flight;
  }, [completePayment, onError, pollPaymentStatus, recoverRejectedDiscount, resetForRetry]);

  const submitCard = async () => {
    if (disabled || busy || !stripe || !elements || !cardReady || cardNeedsReload || cardSubmissionRef.current || walletSubmissionRef.current || paymentFlightRef.current) return;
    trackCheckoutDiagnostic('pay_clicked', { provider: 'stripe', method: 'card' });
    const validation = validateCheckoutCustomer(customer);
    if (validation) {
      trackCheckoutDiagnostic('validation_blocked', { provider: 'stripe', method: 'card', field: validation.field });
      setCheckoutError(validation.message);
      window.requestAnimationFrame(() => {
        if (validation.field === 'phone' && walletPhoneRequired) {
          walletPhoneRef.current?.focus();
          return;
        }
        customerDetailsRef.current?.querySelector<HTMLInputElement>(
          `[data-stripe-field="${validation.field}"]`,
        )?.focus();
      });
      return;
    }
    // Lock synchronously before the first await, including address and card
    // validation. React's next render alone cannot prevent two rapid clicks.
    cardSubmissionRef.current = true;
    setIsPreparingCard(true);
    try {
      if (!(await addressCheck.check()) || !mountedRef.current) return;
      if (!(await checkDiscountBeforePayment(formCustomer(customer), 'card'))) return;
      let submitResult;
      try {
        submitResult = await withStripeStageTimeout(elements.submit());
      } catch (error) {
        trackCheckoutDiagnostic('provider_error', { provider: 'stripe', method: 'card', stage: 'elements_submit', code: error?.code });
        if (mountedRef.current) {
          if (error?.code === 'PAYMENT_STAGE_TIMEOUT') {
            // A timeout cannot cancel Stripe's pending iframe operation. Do
            // not call submit again on that instance. Reload only at this
            // pre-token stage, before any server payment request was sent.
            setCardReady(false);
            setCardNeedsReload(true);
            setCheckoutError('The secure payment form did not respond. No payment was sent. Reload the secure card fields to try again; your contact and delivery details are saved.');
          } else setCheckoutError(humanizeStripeError(error));
        }
        return;
      }
      if (!mountedRef.current) return;
      if (submitResult.error) {
        trackCheckoutDiagnostic('validation_blocked', { provider: 'stripe', method: 'card', stage: 'payment_fields', code: submitResult.error.code });
        setCheckoutError(humanizeStripeError(submitResult.error));
        return;
      }
      await startPayment('card', formCustomer(customer)).catch(() => undefined);
    } finally {
      cardSubmissionRef.current = false;
      if (mountedRef.current) setIsPreparingCard(false);
    }
  };

  const customerFields: Array<{
    field: keyof CustomerFormState;
    label: string;
    type?: React.HTMLInputTypeAttribute;
    inputMode?: React.InputHTMLAttributes<HTMLInputElement>['inputMode'];
    autoComplete?: string;
    wide?: boolean;
  }> = [
    { field: 'email', label: 'Email', type: 'email', inputMode: 'email', autoComplete: 'email', wide: true },
    { field: 'firstName', label: 'First name', autoComplete: 'given-name' },
    { field: 'lastName', label: 'Last name', autoComplete: 'family-name' },
    { field: 'phone', label: 'Phone', type: 'tel', inputMode: 'tel', autoComplete: 'tel', wide: true },
    { field: 'street', label: 'Street address', autoComplete: 'address-line1', wide: true },
    { field: 'street2', label: 'Apartment / suite (optional)', autoComplete: 'address-line2', wide: true },
    { field: 'city', label: 'City', autoComplete: 'address-level2', wide: true },
    { field: 'state', label: 'State', autoComplete: 'address-level1' },
    { field: 'zip', label: 'ZIP code', inputMode: 'numeric', autoComplete: 'postal-code' },
  ];

  const shippingFields: Array<{
    field: keyof CustomerFormState;
    label: string;
    autoComplete?: string;
    inputMode?: React.InputHTMLAttributes<HTMLInputElement>['inputMode'];
    wide?: boolean;
  }> = [
    { field: 'shippingName', label: 'Shipping name', autoComplete: 'shipping name', wide: true },
    { field: 'shippingStreet', label: 'Shipping address', autoComplete: 'shipping address-line1', wide: true },
    { field: 'shippingStreet2', label: 'Shipping apartment / suite (optional)', autoComplete: 'shipping address-line2', wide: true },
    { field: 'shippingCity', label: 'Shipping city', autoComplete: 'shipping address-level2', wide: true },
    { field: 'shippingState', label: 'Shipping state', autoComplete: 'shipping address-level1' },
    { field: 'shippingZip', label: 'Shipping ZIP code', inputMode: 'numeric', autoComplete: 'shipping postal-code' },
  ];

  const currentValidation = checkoutError ? validateCheckoutCustomer(customer) : null;
  const busy = isPreparingCard || isProcessing || isPolling || addressCheck.checking || Boolean(verificationMessage);
  // Retry an explicit SDK/iframe failure once. Never tear down a payment that
  // is submitting, awaiting authentication, or being reconciled.
  useEffect(() => {
    if (checkoutError !== CARD_FIELDS_LOAD_ERROR || cardNeedsReload || recoveryDisabled || busy) return;
    const timer = window.setTimeout(() => {
      if (!paymentFlightRef.current && !cardSubmissionRef.current && !walletSubmissionRef.current) autoRecoverFields();
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [checkoutError, cardNeedsReload, recoveryDisabled, busy, autoRecoverFields]);
  const expressCheckoutVisible = walletsAvailable && !verificationMessage;
  const isCurrentWallet = (wallet: keyof typeof walletVersions) =>
    mountedRef.current && walletVersionsRef.current[wallet] === walletVersions[wallet];
  const recoverWalletTimeout = (wallet: keyof typeof walletVersions, method: string, error: StripeStageTimeout) => {
    if (!isCurrentWallet(wallet)) return;
    // Promise.race cannot cancel Stripe's pending work. Retire this
    // instance synchronously, before releasing the submission lock.
    const next = { ...walletVersionsRef.current, [wallet]: walletVersions[wallet] + 1 };
    walletVersionsRef.current = next;
    reportWallet(wallet, false);
    setWalletVersions(next);
    const name = wallet === 'applePay' ? 'Apple Pay' : 'Google Pay';
    const message = `${name} timed out. No payment was sent. Try ${name} again or choose another payment method.`;
    trackCheckoutDiagnostic('provider_error', {
      provider: 'stripe', method, code: 'PAYMENT_STAGE_TIMEOUT',
    }, {
      stage: 'payment_submission', operation: error.operation, timeoutMs: STRIPE_STAGE_TIMEOUT_MS,
      recoveryAttempted: true, recovery: 'wallet_remount',
    });
    setCheckoutError(message);
    onError(Object.assign(new Error(message), { userMessage: message, code: error.code }));
  };
  const walletPhoneIsInvalid = walletPhoneRequired && !isValidCheckoutPhone(customer.phone);
  const focusWalletPhone = () => {
    window.requestAnimationFrame(() => walletPhoneRef.current?.focus());
  };
  const requireWalletPhone = () => {
    const message = 'Your wallet did not share a phone number. Enter a phone number for order updates, then select the wallet again. No payment was created.';
    trackCheckoutDiagnostic('validation_blocked', { provider: 'stripe', method: 'wallet', field: 'phone' });
    setWalletPhoneRequired(true);
    setCheckoutError(message);
    focusWalletPhone();
    return message;
  };

  return (
    <div className="checkout-stripe relative space-y-5">
      {!verificationMessage && <p className="checkout-express-label">Express checkout</p>}
          {walletPhoneRequired ? (
            <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
              <label htmlFor="stripe-wallet-phone" className="block text-sm font-semibold text-slate-900">
                Phone number for wallet checkout *
              </label>
              <Input
                ref={walletPhoneRef}
                id="stripe-wallet-phone"
                className="mt-1 h-11 bg-white text-base sm:text-sm"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                required
                aria-invalid={walletPhoneIsInvalid || undefined}
                aria-describedby="stripe-wallet-phone-help stripe-checkout-error"
                value={customer.phone}
                onChange={(event) => updateCustomer('phone', event.target.value)}
              />
              <p id="stripe-wallet-phone-help" className="mt-1 text-xs text-slate-700">
                Google Pay may not share a phone number. We use this only for your order and delivery updates.
              </p>
            </div>
          ) : null}
      <div className={`checkout-express-options ${expressCheckoutVisible ? 'has-wallet' : ''} ${availableWalletCount > 1 ? 'has-multiple-wallets' : ''}`}>
      {!verificationMessage && alternativePayment}
      <section
        aria-labelledby="express-checkout-heading"
        aria-hidden={walletsReady && !expressCheckoutVisible}
        aria-busy={!walletsReady}
        className={`checkout-wallet-region ${walletsReady && !expressCheckoutVisible ? 'invisible pointer-events-none' : ''}`}
      >
        {!walletsReady && <p role="status" className="checkout-wallet-loading"><Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" /><span>Loading wallets…</span></p>}
        <div className={!walletsReady ? 'invisible' : undefined}>
          <div className="sr-only">
            <h3 id="express-checkout-heading" className="text-base font-bold text-[#0B1F3A]">
              Express checkout
            </h3>
            <p className="mt-0.5 text-xs text-slate-600">Pay instantly with an available wallet.</p>
          </div>
          <div className="checkout-native-wallets relative min-h-[48px]">
            {(['applePay', 'googlePay'] as const).map((wallet) => (
            <div key={wallet} className={walletAvailability[wallet] ? 'checkout-native-wallet' : 'checkout-native-wallet absolute invisible pointer-events-none'}>
              <IsolatedExpressWallet
                key={walletVersions[wallet]}
                stripe={stripe}
                amount={total}
                options={{
                  allowedShippingCountries: ['US'],
                  billingAddressRequired: true,
                  buttonHeight: 48,
                  buttonTheme: { applePay: 'black', googlePay: 'black' },
                  buttonType: { applePay: 'plain', googlePay: 'plain' },
                  emailRequired: true,
                  // Each independent native wallet stays in one compact slot.
                  layout: { maxColumns: 1, maxRows: 0, overflow: 'never' },
                  paymentMethodOrder: ['apple_pay', 'google_pay'],
                  paymentMethods: {
                    applePay: wallet === 'applePay' ? 'always' : 'never',
                    googlePay: wallet === 'googlePay' ? 'always' : 'never',
                    link: 'never',
                    paypal: 'never',
                    amazonPay: 'never',
                    klarna: 'never',
                  },
                  phoneNumberRequired: true,
                  shippingAddressRequired: true,
                  shippingRates: getStripeExpressShippingRates(),
                }}
                onReady={(event: any) => {
                  if (!isCurrentWallet(wallet)) return;
                  reportWallet(wallet, countSupportedWallets(event) > 0);
                  if (countSupportedWallets(event)) trackCheckoutDiagnostic('payment_fields_ready', { provider: 'stripe', method: 'wallet' });
                }}
                onAvailablePaymentMethodsChange={(event: any) => {
                  if (!isCurrentWallet(wallet)) return;
                  reportWallet(wallet, countSupportedWallets(event) > 0);
                }}
                onLoadError={() => {
                  if (!isCurrentWallet(wallet)) return;
                  trackCheckoutDiagnostic('payment_fields_load_failed', { provider: 'stripe', method: 'wallet' });
                  reportWallet(wallet, false);
                }}
                onClick={(event: any) => {
                  if (!isCurrentWallet(wallet)) { event.reject?.(); return; }
                  trackCheckoutDiagnostic('pay_clicked', { provider: 'stripe', method: event.expressPaymentType || 'wallet' });
                  if (disabled || busy || cardSubmissionRef.current || walletSubmissionRef.current || paymentFlightRef.current) {
                    const message = busy
                      ? 'Another payment is already being securely verified. Check its status before trying again.'
                      : 'Please resolve the cart issue above before paying.';
                    event.reject?.();
                    setCheckoutError(message);
                    return;
                  }
                  if (walletPhoneRequired && !isValidCheckoutPhone(customer.phone)) {
                    event.reject?.();
                    requireWalletPhone();
                    return;
                  }
                  event.resolve?.({ shippingRates: getStripeExpressShippingRates() });
                }}
                onShippingAddressChange={(event: any) => event.resolve?.({
                  shippingRates: getStripeExpressShippingRates(),
                })}
                onCancel={() => {
                  if (!isCurrentWallet(wallet)) return;
                  activeWalletRef.current?.handOff();
                  trackCheckoutDiagnostic('wallet_cancelled', { provider: 'stripe', method: 'wallet' });
                  if (!busy) {
                    setCheckoutError(null);
                    setCheckoutNotice('Express checkout was closed. No payment was completed. You can try again whenever you’re ready.');
                    window.setTimeout(() => {
                      if (mountedRef.current) setCheckoutNotice(null);
                    }, 4000);
                  }
                }}
                onConfirm={async (event: any, walletElements) => {
                  if (!isCurrentWallet(wallet) || handledWalletEventsRef.current.has(event)) return;
                  handledWalletEventsRef.current.add(event);
                  const failWallet = createWalletFailureHandler(event);
                  if (!walletElements || disabled || busy || cardSubmissionRef.current || walletSubmissionRef.current || paymentFlightRef.current) {
                    failWallet({ reason: 'fail', message: 'Payment is not ready. Review checkout and try again.' });
                    return;
                  }
                  walletSubmissionRef.current = true;
                  activeWalletRef.current = failWallet;
                  try {
                    const submitted = walletCustomer(event, customer.phone);
                    if (!isValidCheckoutPhone(submitted.phone)) {
                      failWallet({ reason: 'invalid_payment_data', message: 'Enter a phone number for order updates.' });
                      requireWalletPhone();
                      return;
                    }
                    if (!(await addressCheck.check())) {
                      failWallet({ reason: 'invalid_payment_data', message: 'Review your delivery address before trying again.' });
                      return;
                    }
                    if (!(await checkDiscountBeforePayment(submitted, event.expressPaymentType || 'wallet', failWallet))) return;
                    if (!mountedRef.current || !failWallet.isActive()) return;
                    // Stripe owns sheet completion from elements.submit onward.
                    // Server/token failures belong in the checkout UI, never in
                    // a second paymentFailed call on an already consumed event.
                    failWallet.handOff();
                    const result = await withStripeStageTimeout(walletElements.submit());
                    if (!isCurrentWallet(wallet)) return;
                    if (result.error) { setCheckoutError(humanizeStripeError(result.error)); return; }
                    await startPayment(event.expressPaymentType || 'wallet', submitted, walletElements);
                  } catch (error) {
                    if (error instanceof StripeStageTimeout) {
                      recoverWalletTimeout(wallet, event.expressPaymentType || 'wallet', error);
                      return;
                    }
                    failWallet({ reason: 'fail', message: humanizeStripeError(error) });
                    if (mountedRef.current) setCheckoutError(humanizeStripeError(error));
                  } finally {
                    walletSubmissionRef.current = false;
                    if (activeWalletRef.current === failWallet) activeWalletRef.current = null;
                  }
                }}
              />
            </div>
            ))}
          </div>
        </div>
      </section>
      </div>

      {!verificationMessage && (walletsAvailable || alternativePayment) ? (
        <CheckoutCardDivider />
      ) : null}

      {orderIntro}

      {verificationMessage ? (
        <div className="rounded-lg border border-blue-200 bg-blue-50 p-4" role="status" aria-live="polite">
          <div className="flex items-start gap-2">
            {isPolling
              ? <Loader2 className="mt-0.5 h-4 w-4 flex-none animate-spin text-blue-700" />
              : <Clock3 className="mt-0.5 h-4 w-4 flex-none text-blue-700" />}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-blue-900">{verificationMessage}</p>
              {pendingNextAction && !isPolling ? (
                <Button
                  type="button"
                  size="sm"
                  className="mt-3 bg-[#18448D] text-white hover:bg-[#12366f]"
                  disabled={isProcessing}
                  onClick={() => void resumeRequiredAction()}
                >
                  {isProcessing
                    ? <><Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />Opening authentication…</>
                    : 'Resume secure authentication'}
                </Button>
              ) : null}
              {!isPolling && recoveryRef.current.paymentIntentId ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={`${pendingNextAction ? 'ml-2' : ''} mt-3 border-blue-300 bg-white text-blue-800 hover:bg-blue-100`}
                  onClick={() => void pollPaymentStatus()}
                >
                  <RefreshCw className="mr-2 h-3.5 w-3.5" />
                  Check payment status
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {checkoutError ? (
        <div ref={checkoutErrorRef} id="stripe-checkout-error" role="alert" aria-live="assertive" tabIndex={-1} className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-800 outline-none focus:ring-2 focus:ring-red-400 focus:ring-offset-2">
          <CircleAlert className="mt-0.5 h-4 w-4 flex-none" aria-hidden="true" />
          <span>{checkoutError}</span>
        </div>
      ) : null}
      {(cardNeedsReload || checkoutError === CARD_FIELDS_LOAD_ERROR) && <Button
        type="button" variant="outline" disabled={recoveryDisabled || busy}
        onClick={() => {
          if (!recoveryDisabled && !busy && !paymentFlightRef.current && !cardSubmissionRef.current && !walletSubmissionRef.current) restartCardFields();
        }}
      ><RefreshCw className="mr-2 h-4 w-4" />Retry payment form</Button>}

      {checkoutNotice ? (
        <div role="status" aria-live="polite" className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm font-medium text-slate-700">
          {checkoutNotice}
        </div>
      ) : null}

      {!verificationMessage ? (
        <section aria-labelledby="card-payment-heading" className="space-y-4">
          <h3 id="card-payment-heading" className="sr-only">Pay securely by card</h3>

          <div ref={customerDetailsRef} className="checkout-contact">
            <div className="checkout-section-title">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#071C35] text-xs font-bold text-white" aria-hidden="true">1</span>
              <h4 className="text-sm font-bold text-[#0B1F3A]">Contact</h4>
              {!user && <a href="/sign-in?from=checkout&next=/checkout" className="checkout-sign-in">Sign in</a>}
            </div>
            <div className="grid grid-cols-2 gap-3">
              {customerFields
                .filter(({ field }) => field !== 'phone' || !walletPhoneRequired)
                .map(({ field, label, type = 'text', inputMode, autoComplete, wide }) => {
                if (field === 'street') return (
                  <div key={field} className="col-span-2 text-sm font-medium text-slate-800">
                    <div className="checkout-section-title checkout-address-title"><span aria-hidden="true">2</span><h4>{customer.shippingSame ? 'Shipping address' : 'Billing address'}</h4></div>
                    <label htmlFor="stripe-street">{label}{label.includes('*') ? '' : ' *'}</label>
                    <CheckoutAddressInput id="stripe-street" name="billing-street" data-stripe-field="street"
                      className="mt-1 h-11 bg-white text-base sm:text-sm" placeholder="Start typing your street address"
                      autoComplete="billing address-line1" required value={customer.street}
                      aria-invalid={currentValidation?.field === 'street' || undefined}
                      onChange={event => { updateCustomer('street', event.target.value); setCheckoutError(null); }}
                      onAddressSelected={address => selectAddress(address, false)} />
                  </div>
                );
                const required = field !== 'street2';
                const isInvalid = currentValidation?.field === field;
                const fieldInput = (
                  <label key={field} htmlFor={`stripe-${field}`} className={`text-sm font-medium text-slate-800 ${wide ? 'col-span-2' : ''}`}>
                    {label}{required ? ' *' : ''}
                    <Input
                      id={`stripe-${field}`}
                      name={`billing-${field}`}
                      placeholder={field === 'email' ? 'you@example.com' : field === 'phone' ? '(555) 555-5555' : field === 'street' ? 'Street address' : label}
                      data-stripe-field={field}
                      className="mt-1 h-11 bg-white text-base sm:text-sm"
                      type={type}
                      inputMode={field === 'zip' && customer.country.trim().toUpperCase() !== 'US' ? 'text' : inputMode}
                      autoComplete={autoComplete}
                      autoCapitalize={field === 'state' || field === 'country' ? 'characters' : undefined}
                      required={required}
                      aria-invalid={isInvalid || undefined}
                      aria-describedby={isInvalid ? 'stripe-checkout-error' : undefined}
                      value={String(customer[field])}
                      onChange={(event) => updateCustomer(field, event.target.value as never)}
                    />
                    {field === 'phone' && <span className="sr-only">For delivery or artwork questions.</span>}
                    {field === 'email' && <span className="sr-only">For your receipt and order updates.</span>}
                  </label>
                );
                return field === 'street2' ? (
                  <details key={field} className="col-span-2" open={customer.street2 ? true : undefined}>
                    <summary className="min-h-11 cursor-pointer py-3 text-xs font-medium text-[#18448D]">Add apartment / suite (optional)</summary>
                    {fieldInput}
                  </details>
                ) : fieldInput;
              })}

              <div className="col-span-2 checkout-country"><span>Country</span><p>United States</p></div>

              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium text-slate-800 col-span-2">
                <input
                  type="checkbox"
                  className="h-5 w-5 flex-none accent-[#ec5700]"
                  checked={customer.shippingSame}
                  onChange={(event) => updateCustomer('shippingSame', event.target.checked)}
                />
                Billing address is the same as shipping
              </label>

              {!customer.shippingSame ? <>
                {shippingFields.map(({ field, label, inputMode, autoComplete, wide }) => {
                if (field === 'shippingStreet') return (
                    <div key={field} className="col-span-2 text-sm font-medium text-slate-800">
                      <label htmlFor="stripe-shippingStreet">{label}{label.includes('*') ? '' : ' *'}</label>
                      <CheckoutAddressInput id="stripe-shippingStreet" name="shipping-street" data-stripe-field="shippingStreet"
                        className="mt-1 h-11 bg-white text-base sm:text-sm" placeholder="Start typing the shipping address"
                        autoComplete="shipping address-line1" required value={customer.shippingStreet}
                        aria-invalid={currentValidation?.field === 'shippingStreet' || undefined}
                        onChange={event => { updateCustomer('shippingStreet', event.target.value); setCheckoutError(null); }}
                        onAddressSelected={address => selectAddress(address, true)} />
                    </div>
                  );
                  const required = field !== 'shippingStreet2';
                const isInvalid = currentValidation?.field === field;
                return (
                  <label key={field} htmlFor={`stripe-${field}`} className={`text-sm font-medium text-slate-800 ${wide ? 'col-span-2' : ''}`}>
                    {label}{required ? ' *' : ''}
                    <Input
                      id={`stripe-${field}`}
                      data-stripe-field={field}
                      className="mt-1 h-11 bg-white text-base sm:text-sm"
                      inputMode={field === 'shippingZip' && customer.shippingCountry.trim().toUpperCase() !== 'US' ? 'text' : inputMode}
                      autoComplete={autoComplete}
                      autoCapitalize={field === 'shippingState' || field === 'shippingCountry' ? 'characters' : undefined}
                      required={required}
                      aria-invalid={isInvalid || undefined}
                      aria-describedby={isInvalid ? 'stripe-checkout-error' : undefined}
                      value={String(customer[field])}
                      onChange={(event) => updateCustomer(field, event.target.value as never)}
                    />
                  </label>
                );
                })}
                <div className="text-sm font-medium text-slate-800">
                  Shipping country *
                  <div className="mt-1 flex h-11 items-center rounded-md border border-slate-200 bg-slate-100 px-3 text-slate-700" aria-label="Shipping country: United States">
                    United States
                  </div>
                </div>
              </> : null}
            </div>
          </div>

          {addressCheck.reviewPanel}

          <div className="checkout-card-fields">
            <div className="checkout-section-title">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#071C35] text-xs font-bold text-white" aria-hidden="true">3</span>
              <h4 className="text-sm font-bold text-[#0B1F3A]">Payment</h4>
            </div>
            <PaymentElement
              options={stripeCardPaymentElementOptions}
              onReady={() => {
                setCardReady(true);
                trackCheckoutDiagnostic('payment_fields_ready', { provider: 'stripe', method: 'card' });
              }}
              onLoadError={() => {
                setCardReady(false);
                trackCheckoutDiagnostic('payment_fields_load_failed', { provider: 'stripe', method: 'card', stage: 'card_load_error' }, {
                  attempt: recoveryAttempt, recoveryAttempted: recoveryAttempt > 0,
                  recovery: recoveryAttempt > 0 ? 'retry_failed' : 'initial_failure',
                });
                setCheckoutError(CARD_FIELDS_LOAD_ERROR);
              }}
            />
          </div>

          {orderSummary}

          <CheckoutPaymentBar total={total}>
          <Button
            type="button"
            size="lg"
            className="checkout-pay-button h-12 w-full bg-brand-orange text-base font-bold text-white hover:bg-brand-orange-hover focus-visible:ring-[#18448D]"
            disabled={disabled || busy || !stripe || !elements || !cardReady || cardNeedsReload}
            onClick={() => void submitCard()}
          >
            {isProcessing
              ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Completing secure payment…</>
              : isPreparingCard
                ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Checking payment details…</>
                : cardNeedsReload || checkoutError === CARD_FIELDS_LOAD_ERROR
                  ? <><Lock className="mr-2 h-4 w-4" aria-hidden="true" />Retry payment form to continue</>
                  : !cardReady
                    ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Loading secure payment…</>
                    : <><Lock className="mr-2 h-4 w-4" aria-hidden="true" />{`Pay $${(total / 100).toFixed(2)}`}</>}
          </Button>
          </CheckoutPaymentBar>
        </section>
      ) : null}

    </div>
  );
};

const StripeCheckout: React.FC<StripeCheckoutProps> = ({ publishableKey, total, ...props }) => {
  const [cardFieldsVersion, setCardFieldsVersion] = useState(0);
  const [discountNotice, setDiscountNotice] = useState<{ message: string; code: string | null } | null>(null);
  const { items, discountCode, sameDayHitService, saturdayDelivery } = useCartStore();
  const onDiscountNotice = useCallback((message: string | null) => {
    setDiscountNotice(message ? { message, code: discountCode?.code || null } : null);
  }, [discountCode?.code]);
  useEffect(() => {
    // Only restoring the rejected offer clears its warning. An automatic NEW20
    // replacement must not hide the loss of a manual/recovery discount.
    if (discountCode?.code) setDiscountNotice(current => current?.code === discountCode.code ? null : current);
  }, [discountCode?.code]);
  const signature = useMemo(() => buildStripeCheckoutSignature({
    total,
    discountCode,
    sameDayHitService,
    saturdayDelivery,
    items,
  }), [discountCode, items, sameDayHitService, saturdayDelivery, total]);
  const stripeLoad = useMemo(() => getStripeLoad(publishableKey), [publishableKey, cardFieldsVersion]);
  const [, notifySdkSettled] = useState(0);
  const automaticRecoveryUsed = useRef(false);
  useEffect(() => {
    let current = true;
    void stripeLoad.promise.then(() => { if (current) notifySdkSettled(version => version + 1); });
    return () => { current = false; };
  }, [stripeLoad]);
  const restartCardFields = useCallback((automatic = false) => {
    if (props.recoveryDisabled ?? props.disabled) return;
    if (automatic) {
      if (automaticRecoveryUsed.current || stripeLoad.status === 'loading') return;
      automaticRecoveryUsed.current = true;
    }
    trackCheckoutDiagnostic('payment_fields_retry', { provider: 'stripe', method: 'card', stage: automatic ? 'automatic' : 'manual' });
    if (stripeLoad.status === 'loading') {
      // Stripe exposes no cancellation/reset API for a request that never
      // settles. Only a shopper action reloads that document; no reload loop.
      window.location.reload();
      return;
    }
    setCardFieldsVersion(version => version + 1);
  }, [props.disabled, props.recoveryDisabled, stripeLoad]);
  const autoRecoverFields = useCallback(() => restartCardFields(true), [restartCardFields]);
  const options = useMemo<StripeElementsOptions>(() => ({
    mode: 'payment',
    amount: total,
    currency: 'usd',
    allowedPaymentMethodTypes: ['card'],
    appearance: {
      theme: 'stripe',
      variables: {
        colorPrimary: '#071C35',
        colorBackground: '#ffffff',
        colorText: '#0B1F3A',
        colorDanger: '#B42318',
        fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
        borderRadius: '12px',
        spacingUnit: '4px',
      },
      rules: {
        '.Input': { border: '1px solid #CBD5E1', boxShadow: 'none', padding: '12px' },
        '.Input:focus': { border: '1px solid #18448D', boxShadow: '0 0 0 2px rgba(24,68,141,0.12)' },
        '.Label': { fontWeight: '600', color: '#334155' },
      },
    },
    loader: 'auto',
  }), [total]);

  if (!publishableKey || total <= 0) return null;

  return (
    <>
    {discountNotice && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-slate-900">{discountNotice.message}</p>}
    <Elements key={`${signature}:${cardFieldsVersion}`} stripe={stripeLoad.promise} options={options}>
      <StripeCheckoutForm {...props} total={total} signature={signature} onDiscountNotice={onDiscountNotice}
        restartCardFields={() => restartCardFields()} autoRecoverFields={autoRecoverFields}
        sdkFailed={stripeLoad.status === 'failed'} sdkFailureCode={stripeLoad.failureCode} recoveryAttempt={cardFieldsVersion} />
    </Elements>
    </>
  );
};

export default StripeCheckout;
