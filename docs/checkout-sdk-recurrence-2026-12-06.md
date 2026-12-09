# Stripe SDK recurrence: December 6, 1:05:55 PM ET

Reported incident: `377714ac-713d-49cd-aa60-183aa82a932e`, `/checkout`, iOS Safari 26.6.1, production build `f322fa89e68c661011865241387216dbea73709f` (PR #722 merge).

## What the incident establishes

The SDK attempt failed about 1.4 seconds after monitoring started, with `stage: sdk_load_error`, `attempt: 0`, and `recoveryAttempted: false`. This is an explicit rejected/null SDK result, **not the 30-second readiness watchdog**. The initial report is sent immediately; automatic retry runs a second later if allowed. Therefore this snapshot alone does not establish that retry never ran or that checkout ultimately failed. The supplied evidence does not contain a subsequent retry/ready outcome or the original SDK exception. We cannot attribute the initial failure to a carrier, blocker, Stripe outage or configuration problem, nor claim the following reproduced bug caused this particular customer's incident.

## Reproduced code defect

`Checkout.tsx` passes `disabled={firstOrderOffer.checking || paymentSubmissionBlocked || checkoutLocked}` to Stripe checkout. `StripeCheckout.tsx` used that same flag for payment submission, the automatic field-recovery effect, the manual retry button and the parent SDK restart callback.

While eligibility is checking, the fields cannot recover even though no payment is active. An unfinished/restored email leaves the existing eligibility hook in `checking` until the email is completed, so this can block recovery indefinitely. The eligibility behavior itself is unchanged by this PR.

Before the fix, the new regression test `recovers fields while eligibility blocks Pay, without allowing a payment` failed on production main `f322fa8`: the expected enabled retry button was disabled. The pre-existing 37 loader/customer/discount tests passed on that same code, explaining the coverage gap.

## Fix

- Give field recovery a separate `recoveryDisabled` flag. Checkout excludes only `firstOrderOffer.checking` from that flag. Actual cart blockers, unresolved payment/recovery locks, card validation, wallet confirmation and reconciliation still prevent remounts. Other callers default to the old conservative `disabled` behavior.
- Keep Pay's disabled condition and every pricing/discount calculation exactly as before. Neither validation nor payment can be bypassed by retrying fields.
- Keep PR #722's failed-promise eviction, 30-second watchdog and once-only automatic retry.
- Add `recovery: initial_failure` versus `retry_failed` to future issue reports. Do not suppress initial alerts or falsely set `recoveryAttempted: true` before an attempt occurs.
- Capture only fixed SDK failure categories (`stripe_script_load_failed`, `stripe_sdk_error`, `stripe_sdk_null`). Raw provider messages/keys never enter the diagnostic payload. These categories improve the next investigation without inventing the external cause of this incident.

## Verification

- Before fix: new eligibility/retry regression fails on main as described above.
- After fix: 177 focused checkout/diagnostic/payment-integrity tests pass; 50 Stripe server/provider/reservation tests pass.
- Browser coverage uses the compiled application with real eligibility logic, a saved unfinished email and controlled remote Stripe responses: automatic retry makes a second request; persistent failure offers manual retry; successful field recovery preserves the draft while Pay remains disabled; no payment request is sent.
- Existing browser coverage continues to test slow/stalled SDK loads, manual document recovery, bounded retries, payment-field failures and the previously affected routes in Chromium and mobile WebKit.
- A dedicated test preserves actual active-payment locks even when eligibility-independent field recovery is allowed.
- Production build and final browser CI results are recorded on the PR. Maren performs preview/live verification. Leave the PR open; do not merge. No live-fix verification or resolution of this historical customer session is claimed here.
