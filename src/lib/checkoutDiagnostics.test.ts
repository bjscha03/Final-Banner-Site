import { beforeEach, describe, expect, it, vi } from 'vitest';
import { trackCheckoutDiagnostic } from './checkoutDiagnostics';
import { gtag } from './analytics';
import { sendClarity } from './trackingRuntime';
import { recordIssueAction, reportSiteIssue } from './siteIssueReporter';

vi.mock('./analytics', () => ({ gtag: vi.fn() }));
vi.mock('./trackingRuntime', () => ({ sendClarity: vi.fn() }));
vi.mock('./siteIssueReporter', () => ({ reportSiteIssue: vi.fn(), recordIssueAction: vi.fn() }));
beforeEach(() => vi.resetAllMocks());

describe('checkout diagnostics', () => {
  it('tracks a Stripe 402 for an incorrect card number without filing a site issue', () => {
    const context = { provider: 'stripe', method: 'card', code: 'incorrect_number' } as const;
    trackCheckoutDiagnostic('provider_error', context, {
      stage: 'payment_submission', status: 402, requestId: 'test-request',
    });

    expect(reportSiteIssue).not.toHaveBeenCalled();
    expect(recordIssueAction).toHaveBeenCalledWith('checkout_provider_error');
    expect(gtag).toHaveBeenCalledWith('event', 'checkout_provider_error', context);
    expect(sendClarity).toHaveBeenCalledWith('event', 'checkout_provider_error');
    expect(sendClarity).toHaveBeenCalledWith('set', 'checkout_error_code', 'incorrect_number');
  });

  it.each([
    ['stripe', 'card', 'processing_error', 402, 'payment_submission'],
    ['stripe', 'card', 'incorrect_number', 500, 'payment_submission'],
    ['stripe', 'card', 'incorrect_number', 402, 'finalize'],
    ['stripe', 'apple_pay', 'incorrect_number', 402, 'payment_submission'],
    ['paypal', 'card', 'incorrect_number', 402, 'payment_submission'],
  ] as const)('still reports %s %s %s with HTTP %i at %s', (provider, method, code, status, stage) => {
    const context = { provider, method, code };
    const evidence = { stage, status, requestId: 'test-request' };
    trackCheckoutDiagnostic('provider_error', context, evidence);
    expect(reportSiteIssue).toHaveBeenCalledWith('checkout_error', { ...context, ...evidence });
  });

  it('keeps initial failures distinct from failed retries without suppressing either report', () => {
    trackCheckoutDiagnostic('payment_fields_load_failed', {provider:'stripe',method:'card',stage:'sdk_load_error',code:'stripe_script_load_failed'},
      {attempt:0,recoveryAttempted:false,recovery:'initial_failure',errorMessage:'private raw message'});
    expect(reportSiteIssue).toHaveBeenLastCalledWith('checkout_load_error', {
      provider:'stripe',method:'card',stage:'sdk_load_error',code:'stripe_script_load_failed',
      attempt:0,recoveryAttempted:false,recovery:'initial_failure',
    });
    trackCheckoutDiagnostic('payment_fields_load_failed', {provider:'stripe',method:'card',stage:'sdk_load_error'},
      {attempt:1,recoveryAttempted:true,recovery:'retry_failed'});
    expect(reportSiteIssue).toHaveBeenLastCalledWith('checkout_load_error', expect.objectContaining({attempt:1,recoveryAttempted:true,recovery:'retry_failed'}));
    expect(reportSiteIssue).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(vi.mocked(reportSiteIssue).mock.calls)).not.toContain('private raw message');
  });
  it('sends field names and safe error codes without customer details', () => {
    const context = {
      provider: 'stripe', method: 'card', field: 'email',
      code: 'customer@example.com', email: 'customer@example.com', message: 'Jane at 123 Main',
    } as const;
    trackCheckoutDiagnostic('validation_blocked', context);
    expect(gtag).toHaveBeenCalledWith('event', 'checkout_validation_blocked', {
      provider: 'stripe', method: 'card', field: 'email',
    });
    expect(sendClarity).toHaveBeenCalledWith('event', 'checkout_validation_email');
    expect(JSON.stringify([vi.mocked(gtag).mock.calls, vi.mocked(sendClarity).mock.calls])).not.toContain('customer@example.com');
  });

  it('keeps diagnostics independent and never blocks checkout if tracking throws', () => {
    vi.mocked(gtag).mockImplementation(() => { throw new Error('unavailable'); });
    expect(() => trackCheckoutDiagnostic('pay_clicked', { provider: 'stripe' })).not.toThrow();
    expect(sendClarity).toHaveBeenCalledWith('event', 'checkout_pay_clicked');
    vi.mocked(sendClarity).mockImplementation(() => { throw new Error('unavailable'); });
    expect(() => trackCheckoutDiagnostic('payment_succeeded', { provider: 'paypal' })).not.toThrow();
  });
});
