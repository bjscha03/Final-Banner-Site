# Review email automation

The daily trigger and the admin Orders **Run review automation now** button both use `startReviewRun` and `runReviewAutomation`. No coupon-verification action is automated.

## Schedule and execution

`netlify/functions/review-automation-scheduled.mjs` registers `config.schedule = '0 13,14 * * *'`. Cron is UTC; an America/New_York check admits only the invocation at **9 a.m. ET**, including daylight saving time. A unique ET scheduled date deduplicates that day's automatic run. Netlify schedules run only on published production deploys.

The scheduled function queues `review-automation-background` rather than trying to deliver a backlog inside the 30-second scheduler limit. The authenticated admin endpoint starts/resumes the same worker and returns a run ID and summary; GET returns saved progress and the Orders page polls until completion. The worker checkpoints each order, runs for up to ten minutes per invocation, and continues the same run if necessary. A 16-minute lease prevents overlapping workers, including platform retries. An interrupted run can be resumed by the next scheduled/admin trigger; no order is attempted twice in that run.

Worker requests are authenticated with a run-specific HMAC using the site's existing INTERNAL_JOB_SECRET, AUTH_SESSION_SECRET or CLOUDINARY_API_SECRET. Dispatch targets the trusted immutable deploy URL. The admin endpoint uses the existing signed admin session. Deploy previews perform eligibility audits only: `wouldSend` counts, no provider requests or coupon/history creation.

## Due dates and backlog

- Initial: no initial sent; the ET calendar date is at least delivery date + one calendar day.
- Follow-up: at least seven elapsed days since the latest successful initial; no follow-up sent.
- Final: at least seven elapsed days since the latest successful follow-up; no final sent. Manual final gating uses the same seven-day interval.
- Stop for any existing review coupon reward, customer completion, final already sent, in-flight send, or existing payment/refund/test/email exclusion.

Every run scans all existing orders (not the admin's current page or date filter), oldest first, and sends at most the next due step per order. An old order with no initial receives only the initial; its later steps start from that new send time. Unique per-run email and account reservations limit a customer with several orders to one message. The other eligible orders are counted as skipped and remain eligible for later runs.

There is **no separate persisted scheduled-delivery field** used by the current UI. Automation calls the same generated `getOrderDeliveryEstimate` as the storefront/admin, using saved `created_at`, hit-service/Saturday selections and order-item product types. Mixed shipments use their latest estimated arrival. Missing/invalid placement time skips an initial request. These dates are estimates, not FedEx actual delivery or later design-approval adjustments.

## Audit and failure handling

Successful sends use the existing review email renderer, provider pipeline and `review_request_history`, with the proper `email_kind`, `admin_identifier = 'automation'`, and a run ID. Every claimed step gets one provider attempt per run. A definite rejection is `failed` with its reason; the next run may retry it. Unconfirmed timeouts/5xx retain `sending`, the original payload/key and a failure reason, and are surfaced as needing verification. This preserves the existing no-duplicate guarantee when the provider may already have accepted a message. Automation never expires/resumes a `sending` record.

The existing final email includes its unconditional 30% code; that behavior remains intact. The separate **Verify Review & Send Coupon** action remains manual. Once a reward exists, automation stops even if the reward email still needs manual delivery recovery.

Migration: `migrations/050_review_email_automation.sql`. Idempotent runtime schema initialization uses the same definitions, so this change requires no separate manual migration step. No live backlog is sent by opening this PR; the first production run after deployment processes it.

## Verification

Run the review automation/request/coupon Node tests, the review gating and automation-control Vitest tests, and the desktop/mobile admin review browser suite. The review-coupon CI workflow includes these checks. Tests use local PostgreSQL-compatible PGlite and mocked delivery; they send no customer emails.
