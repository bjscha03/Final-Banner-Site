# December 1 admin issue work order

Scope: the nine open customer reports observed at `/admin/site-issues` on December 1, 2026. This change is for a pull request and Netlify preview only. Production reports remain open until the reviewed fix is published and verified. No orders, charges, coupons, or production issue statuses were changed.

## Group 1: checkout discount rejection and paired wallet lifecycle error (2 reports)

At 9:33:47 AM Eastern, BOF's `stripe-create-payment-intent` endpoint returned HTTP 400 `DISCOUNT_CODE_INVALID`. The matching hosting request log shows the failure during BOF order creation. This is a BOF/Neon discount-validation rejection, not a missing Stripe promotion-code object: BOF prices the order itself and sends Stripe a canonical amount. The captured cart now has no submitted discount and its identity has one earlier paid order, which is consistent with the NEW20 returning-customer rejection path. The rejected code/reason was not retained in the issue record, so the precise code cannot be proven from that record.

The client previously created a ConfirmationToken before authoritative order validation and only recovered rejected NEW20 offers. The catch path then invoked `paymentFailed()` after Stripe's submit/token flow had consumed the native confirm event. Catching a synchronous exception cannot prevent the asynchronous iframe error seen in Safari.

Changes:
- `src/components/checkout/checkoutDiscountPreflight.ts`: validate the selected code against the existing authoritative endpoint with the actual card/wallet email, cart items, recovery cart and authenticated session. Eight-second timeout; failed validation or unavailable validation removes the offer and asks the shopper to review the changed total.
- `src/components/checkout/StripeCheckout.tsx`: run preflight before `elements.submit`, ConfirmationToken creation and payment POST. Share this path for Apple Pay, Google Pay and card. Handle late server invalidation for any code, retain the notice across Elements remounts, and require another explicit payment action. Never automatically charge a higher amount. Do not reprice/resubmit uncertain provider-bound payments.
- `src/hooks/useAutomaticFirstOrderDiscount.ts`: do not immediately restore a rejected NEW20 for the same email; an explicit eligibility retry can recheck it.
- `src/components/checkout/stripeWalletFailure.ts`: one guard per confirm event, including duplicate handler creation. Hand off completion before `elements.submit`; never invoke `paymentFailed()` for later token/server errors. Cancel and unmount invalidate the active event. A synchronous submission lock stops duplicate confirms/card clicks.

Regression coverage includes returning-customer NEW20, expired/unknown/used/wrong-email manual codes, successful removal followed by a fresh payment request without the code, card parity, expiration between preflight and order creation, duplicate confirms, validator outages, and uncertain-payment preservation. Existing server validation, canonical totals, coupon reservations and idempotency remain enforced.

## Group 2: module-load crashes (6 reports)

| Occurred (Eastern) | Route | Symptom |
| --- | --- | --- |
| Nov 19, 7:01:24 AM | `/google-ads-banner` | Safari module import failure |
| Nov 21, 12:37:29 AM | `/` | Dynamic module fetch failure |
| Nov 21, 12:37:30 AM | `/` | Same session after recovery |
| Nov 25, 1:38:35 PM | `/design` | Dynamic module fetch failure |
| Nov 25, 6:11:09 PM | `/` | Safari module import failure |
| Nov 30, 5:47:58 AM | `/blog/banner-resolution-dpi-pixel-size-guide` | Dynamic module fetch failure |

All six identify application assets and show recovery attempted. The exact historical HTTP status was not retained, so missing obsolete chunks cannot be distinguished conclusively from transient asset/network failures. Current code already pins bundles to immutable deploy URLs and has Vite/rejection/React-boundary recovery; these protections are retained. This PR closes specific remaining gaps rather than claiming they were absent:

- `index.html`: a small inline handler runs before module entries, so entry-module download failure can recover even when the app's own recovery bundle cannot execute. Own entry modules explicitly request anonymous CORS.
- `src/lib/chunkRecovery.ts`: one automatic reload per tab session, replacing the five-minute renewable guard; manual retry does not re-arm the automatic guard. Shared pending flag prevents bootstrap/app duplicate navigation, including blocked-storage cases. Global ErrorEvent module failures join the existing Vite, rejection and React-boundary paths. Cache-busted navigation preserves route, query, fragment and saved cart. The `_botf_refresh` URL remains a second loop guard when storage is unavailable.
- `netlify.toml` and `public/_headers`: explicit no-cache/no-store/must-revalidate documents at `/`, `/index.html`, `/design`, `/checkout`, `/google-ads-banner` and HTML files. Existing hashed JS/CSS remain public, one-year immutable; missing assets retain the existing 404 routing.
- `netlify/edge-functions/social-meta-injector.ts`: clean blog HTML gets the same revalidation policy for ordinary Chrome traffic, not just the Apple/bot metadata-response path. Non-HTML responses retain their existing headers.

The WebKit CI trace reproduced an additional gap: a transient 503 was followed by a document reload without re-fetching the failed module. Safari emitted no resource-link error, so the existing failed-URL list was empty. Recovery now falls back to observed application modulepreload URLs and refreshes their HTTP cache entries before its single reload (bounded to three seconds). The bootstrap similarly refreshes a failed entry module. Third-party assets are excluded.

Tests cover Chrome/Safari signatures, duplicate events, session guard after a day and after navigation, blocked storage, entry-bundle failure before app startup, manual retry, ignored third-party errors, preserved URLs, and HTML-versus-asset cache behavior. Existing Chromium/WebKit recovery browser tests run in PR CI.

## Group 3: opaque script error (1 report)

November 21, 9:02:35 PM Eastern, `/google-ads-banner`: `Script error.` with no source/stack and zero line/column. No fixable source can be established from this evidence. Own build modules already use CORS and the deploy asset responses allow public CORS; explicit entry attributes are retained in this PR. Analytics scripts are third-party owned. Adding anonymous CORS indiscriminately can prevent providers without CORS support from loading, and rehosting Stripe.js is not appropriate. No speculative third-party change or claim of a confirmed fix is made. The report remains visible; future opaque reports are not suppressed or automatically resolved.

## Validation and review

- Full `npm run build` passed: 31 Node checkout-release tests, 174 client checkout/recovery tests, 26 AI regression tests, generated-module checks, client/SSR builds and 20-route prerender verification.
- The final checkout release gate passed 174 client tests. The broader checkout CI unit suite passed all 149 tests after replacing two source-text assertions with behavior tests for unavailable/disabled wallets, concurrent confirms and missing-phone recovery.
- 61 server tests covering first-order eligibility, discount reservation, order rejection and Stripe payment/idempotency behavior.
- Edge cache tests live under `tests/unit`, outside Netlify’s auto-deployed edge-function directory. Regression tests added to the build's checkout release gate so future deploys exercise these paths.
- The root CI command `tsc --noEmit` passes; the stricter application-project check (`tsc --noEmit --project tsconfig.app.json`) is blocked by pre-existing syntax errors in unchanged `src/components/design/BannerEditor.tsx` and `src/lib/auth-insecure.ts`. This PR does not claim a clean whole-repository type check.
- Native Apple Pay on a physical iPhone is not a live charge test in this work order; mocked Stripe lifecycle tests and CI browser regressions provide the automated coverage. Brandon should review the preview before publishing.

References: [Stripe Express Checkout / ConfirmationToken flow](https://docs.stripe.com/elements/express-checkout-element/accept-a-payment), [Vite load-error guidance](https://vite.dev/guide/build#load-error-handling), [Netlify custom-header limitations](https://docs.netlify.com/manage/routing/headers/).

## PR 717 review follow-up

- Reserved discount preflight now carries the same persistent `checkoutKey` used by Stripe order creation. The validation endpoint forwards it to the existing authoritative validator. Same-attempt single-use/recovery reservations remain valid after a decline, while other checkout keys and mismatched email/cart identities remain rejected. No reservation or payment mutation occurs in preflight.
- NEW20 preflight failures now retain a distinct `unavailable` state for timeouts/service errors and `ineligible` only for confirmed rejection. The automatic-offer hook preserves the retryable state, exposes Retry offer, clears that failure before a fresh eligibility request, and does not restore a stale eligible result while checking. Successful retry reapplies the offer and clears the stale removal notice. Payment still requires an explicit action after repricing.
- Regression coverage executes the actual validation endpoint/shared SQL against isolated PostgreSQL for seven reservation/identity cases, and the actual Stripe checkout plus automatic-offer hook for declined-payment key reuse and HTTP 503/timeout recovery. These run in the checkout build gate.
- The previous deploy smoke failed on a temporary Stripe function OPTIONS 404 immediately after Netlify reported ready; the same endpoint subsequently returned 200. The workflow now retries safe OPTIONS only for transient availability statuses, within a fixed bound, while retaining all final initialization and payment-containment assertions.

- Follow-up review also identified that any replacement discount cleared the removal warning. The notice now remembers its original code and only clears when that same offer is restored (or the shopper explicitly starts a fresh payment). Actual checkout/hook tests verify that automatically applying NEW20 after an invalid/unavailable manual offer preserves the price-review warning and never submits a payment.

## Full CI maintenance found during review

The broad browser matrix was already failing before this PR: the November 26 run reached 185 failed cases and timed out, and an earlier December 1 run reached 214 failures before its 45-minute limit. Most repeated failures use obsolete UI controls or invalid synthetic admin sessions. The checkout job also timed out downloading Ubuntu 26 browser dependencies before running browser tests.

- Update admin fixtures to the existing browser session format, with protected responses still mocked; production authentication is unchanged.
- Follow current Fit with AI controls, artwork-help behavior, the product configurator that contains the photographic selector, and Edit order before testing full realistic previews. Retain artwork, hardware, geometry, no-payment and customer-form checks. The missing-artwork case now uses the existing local payment harness so it actually checks a usable checkout.
- Preserve every broad-matrix case across four shards, each with its own artifacts and failure traces, and pin its runner plus the checkout runner to Ubuntu 24.04. Keep failures fatal and allow all shards to finish.
- A short-viewport cart test also exposed a real layout issue: footer height used the full viewport although the panel starts below the header, leaving too little room to reveal item actions. Bound the footer using the available panel height so item actions and checkout remain scrollable.

These CI maintenance changes require the full remote browser run; their final outcome is reported in the PR.

Further CI fixture verification on December 1: the production artwork editor deliberately disables automatic fitting prompts; its browser suite now asserts that edits do not open unsolicited help. Explicit Fit with AI is tested against the isolated image provider: one generation request, approval preview, original unchanged until approval. Dialog and upload selectors match the current accessible labels. WebKit's sticky upload chooser failed on the showPicker path; native input click is now used synchronously, with showPicker only as a thrown-error fallback (7 uploader unit/interaction tests passed). Dedicated builder/fitting jobs use Ubuntu 24.04. Existing superseded-run cleanup also covers this development branch and only cancels earlier run timestamps; current/newer heads and other PRs are preserved.
