# Daniel business-name offers

Apply `migrations/049_outreach_business_codes.sql` to the **storefront** database before deploying. Daniel's database is separate; do not apply the storefront migration there. The agent uses the same `DATABASE_URL` / `NETLIFY_DATABASE_URL` selection as checkout for issuance, while retaining `DANIEL_DATABASE_URL` for contacts and messages.

An introduction or follow-up receives its offer before approval can put it in the queue. Dispatch reconciles existing queued messages and rechecks the stored offer before claiming quota. Checkout database failures hold delivery. No signing secret or guessed business-name pattern can authorize a new offer.

`issue_outreach_business_code` is the authority: uppercase A–Z / 0–9 business name plus `25`, numeric suffixes only on collision, one row per Daniel account. It atomically creates the checkout coupon and its issuance record. Existing virtual and trade-show codes are reserved too. Retries and different contacts for the same account reuse the original code. Records include business name, account/contact IDs, issued time, and nullable redeemed-order ID/time.

The first-banner offer is single-use per business. Its 25% uses NEW20's merchandise subtotal (including finishing, before tax), never stacking with NEW20 or quantity discounts. This explicitly approved 25% also retains the same merchandise base in mixed carts. Existing NEW20 eligibility and other promotions are unchanged. Previously sent signed team offers retain their original terms; new outreach no longer issues those codes or adds their unlimited/sitewide copy.

The exact appended line is `Your code: MOMMASBBQ25 — 25% off your first banner.` Both email kinds use the stored value verbatim. Delivery metadata contains the final body; the independently reviewed draft and its hashes remain unchanged. The existing branded HTML, From, Reply-To, physical-address footer, suppression, caps, pacing, window, and manual-only reply policy remain intact.

Stripe and PayPal's shared payment-completion path records redemption idempotently. Payment reservations continue to use the existing single-use coupon lock and checkout-key retry rules. Orders keep `discount_code`, now explicitly returned by the order API and displayed in admin.

Outreach reservation locks the issuance row and requires `issued` status. Revocation blocks new reservations; if a payment already captured against an owned reservation, reconciliation still records its order while retaining revoked status. A transient issuance outage retains the exact reviewed draft for worker retry, without opening a manual approval or causing discovery to repeat the prospect. Redeemed/revoked offers remain held rather than receiving a replacement code.

Validation:

- `node --test server/daniel-agent/tests/business-offer.test.mjs`
- `node --test server/daniel-agent/*.test.mjs server/daniel-agent/tests/*.test.mjs`
- `npm run build`
- Apply the migration to a separate Neon branch and race concurrent issuance calls before production.
- Production acceptance uses a clearly labeled QA prospect and draft renders only; do not enable or run outreach to verify it.
