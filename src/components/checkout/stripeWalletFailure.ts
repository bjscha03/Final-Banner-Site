type Failure = { reason: 'fail' | 'invalid_payment_data'; message: string };

type WalletEvent = { paymentFailed?: (failure: Failure) => void };
const handlers = new WeakMap<WalletEvent, ReturnType<typeof newHandler>>();

/** A native wallet confirm event can be completed only once. Stripe can also
 * close it during token creation or cancellation before our server responds. */
export function createWalletFailureHandler(event: WalletEvent) {
  const existing = handlers.get(event);
  if (existing) return existing;
  const handler = newHandler(event);
  handlers.set(event, handler);
  return handler;
}

function newHandler(event: WalletEvent) {
  let completed = false;
  const fail = (failure: Failure) => {
    if (completed) return;
    completed = true;
    try {
      event.paymentFailed?.(failure);
    } catch (error) {
      // The checkout already displays/reports the underlying payment error.
      // A closed native sheet must not turn that handled error into a crash.
      // Stripe can throw an Error from its own frame. Cross-realm errors do
      // not pass instanceof Error, so inspect only this known lifecycle message.
      const message = error && typeof error === 'object' && 'message' in error
        ? error.message : null;
      if (typeof message !== 'string' || !message.startsWith('Unexpected call to paymentFailed()')) throw error;
    }
  };
  // Once elements.submit starts, Stripe owns completion of the native sheet.
  // Calling paymentFailed after token creation/server response can emit an
  // asynchronous iframe error which cannot be caught here.
  return Object.assign(fail, {
    handOff: () => { completed = true; },
    isActive: () => !completed,
  });
}
