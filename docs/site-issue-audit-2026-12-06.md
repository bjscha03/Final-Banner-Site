# December 6 site-issue audit

Read directly from the production admin issue log on December 6. All timestamps below are Eastern. The 19 rows are not 19 independent failures. The seven checkout rows are two sessions; the four repair-blog rows are one Safari 15.6.8 session. No customer/payment data is included here.

## Confirmed checkout loading defect

`StripeCheckout.tsx` cached the `loadStripe()` promise permanently, including rejected promises. Its existing "Reload secure card fields" button remounted Elements with that same rejected promise. React Stripe Elements does not catch rejection of its `stripe` prop, explaining the paired "Failed to load Stripe.js" page error. An eight-second field watchdog was also too short: session A subsequently reported fields ready roughly 26 seconds after monitoring began.

The initial network failure itself cannot be attributed to a particular carrier, blocker or Stripe incident from these reports. Other sales later that day do not prove which external dependency failed.

Changes: load through `@stripe/stripe-js/pure`, attach rejection handling before passing the promise to Elements, evict failed loads, preserve successful/in-flight loads, allow 30 seconds, retry an explicit SDK/iframe failure once, and retain a visible **Retry payment form** action. A permanently pending SDK request uses a shopper-initiated document reload because Stripe exposes no cancellation API. Saved cart/contact drafts survive recovery. Automatic retry cannot interrupt an active payment, wallet confirmation or reconciliation. No payment/discount calculation or server charging logic changes.

`recoveryAttempted: false` previously reflected chunk recovery, not payment-field retry. Checkout diagnostics now include the retry attempt and preserve that recovery flag. It is inaccurate to infer from the old flag alone that the shopper never pressed retry.

## Confirmed Safari blog parser defect

`remark-gfm` brings in `mdast-util-gfm-autolink-literal@2.0.1`, whose email matcher contains regex lookbehind unsupported by Safari 15.6.8. This matches all four `Invalid regular expression: invalid group specifier name` reports. Pin only that transitive dependency to compatible `2.0.0`; retain the existing renderer and GFM behavior. Regression coverage checks the loaded parser has no lookbehind and renders both reported articles, links, tables and formatting.

Upstream confirmation: https://github.com/syntax-tree/mdast-util-gfm-autolink-literal/issues/10

## Other clusters and limits

Five page crashes are failed lazy-module downloads. All five already recorded `recovery: reload_requested`, with assets pinned to the document's immutable Netlify deploy. Existing recovery has a one-reload guard and manual fallback; index HTML is no-cache and hashed assets immutable. They do not establish a Google Ads rendering bug or iOS memory crash. Retest the affected routes and existing transient/persistent failure recovery; do not invent a product-code fix or claim the original network cause is proven.

Three `Script error.` reports contain no usable source, stack or line (browser withheld details). Own module scripts already use cross-origin loading correctly. No actionable attribution to a specific third-party script; leave reviewed/unresolved rather than claiming a fix.

The 10:52:29 checkout submission report has no error code, request ID or provider message. Its session had already reported fields ready at 10:49:43. The later payment failure therefore cannot safely be declared fixed by the SDK-loading change.

## Per-report disposition

"Fixed" below means a confirmed code defect addressed by this PR, pending preview/production verification. Other rows remain reviewed, without a claimed code fix. The admin's actual date for `a04c62e7` is **December 4**, not November 21 in the work-order summary.

| Report ID | Occurred ET | Route / event | Disposition / verification |
| --- | --- | --- | --- |
| b00c970e-a83f-4a86-87a3-620942394d69 | Dec 6 2:58:01 AM | print-ready blog / crash | Module download; existing guarded reload requested. Retest route and recovery; original network cause unproven. |
| fa9d30bb-b461-457b-9be1-652ff11f0714 | Dec 6 12:22:57 AM | Google Ads / crash | Module download; same disposition. |
| a973d18c-662a-4fc1-95ba-ff568d7b3740 | Dec 5 2:24:06 PM | design / crash | Module download; same disposition. |
| 2a485150-2cac-491d-9c86-c8b45f369c64 | Dec 5 10:52:55 AM | checkout / SDK timeout | Fixed: handled SDK load, longer watchdog, bounded recovery and manual retry. |
| f70e77cc-8aa7-4e83-a5bf-edd3b3410e16 | Dec 5 10:52:54 AM | checkout / Stripe.js script error | Fixed: rejected SDK promise is caught and evicted; retry makes a fresh load. |
| 390bb9a1-3c70-44d5-a10e-f2adf0739fbc | Dec 5 10:52:29 AM | checkout / payment submission | Reviewed, inconclusive. Fields ready before Pay; no usable provider code/request ID. No claim of resolution. |
| bb2c9e4b-0602-4c5b-bb13-dfa2da8fc9ea | Dec 5 10:49:31 AM | checkout / SDK timeout | Fixed: same SDK/watchdog recovery; slow readiness regression. |
| 2cd7f1cd-944a-4c3e-befe-3f2eafdae1fb | Dec 5 10:33:23 AM | checkout / wallet fields failed | Fixed shared Elements loading/recovery; no wallet payment logic change. |
| 6244a78c-84ca-496f-a6ff-d5fca8210918 | Dec 5 10:33:23 AM | checkout / card fields failed | Fixed shared Elements loading/recovery. |
| 634d3621-9eed-4928-9640-88e2a46148c2 | Dec 5 10:33:18 AM | checkout / card ready timeout | Fixed: 30-second watchdog, once-only Elements retry, manual fallback. |
| 9983c7e4-0e1b-416c-97df-d5a4d1e227b4 | Dec 5 10:27:10 AM | Google Ads / opaque script error | Reviewed, unidentifiable cross-origin error; no demonstrated fix. |
| bcd6aeda-e605-40a0-b270-bd631e2c4c3c | Dec 5 10:22:46 AM | Google Ads / opaque script error | Reviewed, same limitation. |
| 435c7d56-178c-40d5-85c9-779ee9d33130 | Dec 5 8:35:32 AM | Google Ads / crash | Module download; existing guarded reload requested. Retest route and recovery. |
| 24882f79-89cf-4fd4-a368-a1c9e860383e | Dec 4 1:34:51 PM | repair blog / crash | Fixed Safari-incompatible dependency; parser/real-article regression. |
| 471e51fd-ccfd-42c3-aa0b-10fdfee4938f | Dec 4 1:34:51 PM | repair blog / script error | Same parser defect and fix; duplicate session. |
| 91b1525d-a2b1-4c36-96c3-f472a9a4a769 | Dec 4 1:34:50 PM | repair blog / crash | Same parser defect and fix. |
| 9fcd73ec-415b-4fc0-ba31-8ea57569f5a3 | Dec 4 1:34:50 PM | repair blog / script error | Same parser defect and fix. |
| a04c62e7-f109-41cd-ad93-064c32b08763 | Dec 4 1:19:16 PM | Google Ads / crash | Old deploy's module download failure; existing guarded reload requested. |
| 00d6b003-5bc6-43c5-b009-c4ee6a5abf52 | Nov 21 9:02:35 PM | Google Ads / opaque script error | Reviewed, no source details; same pre-existing limitation documented in Dec 1 audit. |

## Validation

- Production build including release gate: passed (193 application + 26 additional Vitest tests, plus Node release tests).
- Focused checkout, payment integrity, diagnostics and blog suite: 176 passed.
- Server Stripe checkout and discount reservation regressions: 40 passed.
- Dedicated browser tests use the compiled app, real Stripe loader and React Elements with controlled remote SDK responses: failure/retry, persistent failure/manual recovery, slow load, iframe failure, and all four affected routes. Chromium and mobile WebKit run in CI. No charge is submitted.
- Existing chunk recovery is tested with HTTP 503 failures, both transient and persistent, including its loop guard.
- Native Safari 15.6 is not available in this environment; the incompatible syntax is explicitly checked and removed. Current WebKit is supplementary, not a claim of testing the old Safari binary.
- Preview/production deployment and readback results are recorded in the PR after they finish.
