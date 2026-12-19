# Safari script error: attribution repair and investigation

## Incident and conclusion

Report `70e9f564-bd33-4f67-b472-9b77148cb1c9`, session `84731d5c-3d5f-4a66-9eaf-e1dcc26a7a50`, occurred December 14, 2026 at 11:40:20 AM Eastern on `/google-ads-banner`, mobile Safari/iOS reported as 27.2, viewport 402 × 660. Build `76467b7f80db4dd1d517785a9c5bcf55fcc88abf`, deploy `6b18f963c1a1ff7c0d084c46`. The original record contains only `Script error.`, line/column zero, and no source or stack.

The original throwing instruction/vendor cannot be recovered from that record. We reproduced the browser's exact redaction mechanism, and repaired concrete defects that prevented attribution. This is a runtime reporting and analytics isolation change; it does not claim the original customer exception has been fixed.

The picker cancellation at 16:38:23.714Z preceded the occurrence by approximately 116 seconds. `openOrScrollToUpload` → `FileUploader.openFilePicker` → `activateFilePicker` records one successful action at three layers; the three picker-request breadcrumbs do not prove three picker activations. `click()` is called once, with `showPicker()` only as a caught fallback. No selected-file/upload-start breadcrumb ties this incident to an upload. The build's `assetHost` identifies the configured build host, not the failing script.

## Confirmed attribution defects

1. `analyticsLoader.ts` created classic vendor scripts without `crossorigin`. Even if their server permits CORS, an uncaught cross-origin classic script exception is redacted without the script's CORS opt-in.
2. The window error listener discarded **named** external-script exceptions, including recognized analytics vendors, through its first-party filter.
3. The ingestion schema accepted `/assets/…` sources only and redacted external stack URLs. It could not retain a safe vendor host/path. There was no script inventory or load timing context.

Our own Vite module scripts already use `crossorigin="anonymous"`; `netlify.toml` already supplies `Access-Control-Allow-Origin: *` for `/assets/*`. Live DOM inspection found the incident deploy's pinned module URL with anonymous CORS. A public GET of that exact bundle returned 200 and ACAO `*`. No missing BOF module CORS configuration was found, so none was invented or changed.

## Third-party audit

Public JavaScript GETs with `Origin: https://bannersonthefly.com` were made in hosted CI, without sending analytics. The evidence artifact records status, headers, response size, SHA-256 and audit time. These are current responses, not a reconstruction of vendor bytes at the incident time.

| Integration | Public bootstrap | Response / ACAO | Handling |
| --- | --- | --- | --- |
| Google Tag / Ads destination | `www.googletagmanager.com/gtag/js` | 200 / requesting origin | Set anonymous CORS before `src` and append, including retries |
| Clarity | `www.clarity.ms/tag/vb952a5v2f` | 200 / `*` | Set anonymous CORS on BOF-managed bootstrap |
| Meta Pixel | `connect.facebook.net/en_US/fbevents.js` | 200 / absent | Preserve no-CORS loading; forcing CORS would block the SDK |
| Contentsquare | `t.contentsquare.net/uxa/f68a18990d1b7.js` | 200 / `*` | Set anonymous CORS on BOF-managed bootstrap |
| LinkedIn | `snap.licdn.com/li.lms-analytics/insight.min.js` | 200 / `*` | Set anonymous CORS on BOF-managed bootstrap |

These five integrations are eligible on the landing route (Contentsquare after 3 seconds, LinkedIn after 5). A live browser context had only BOF scripts, which illustrates the existing tracking eligibility policy; it is not evidence that customer sessions lack analytics. The controlled built-page test runs an eligible session with every request intercepted locally.

Stripe is loaded through `@stripe/stripe-js/pure` in `stripeLoader.ts`; PayPal through `PayPalScriptProvider` in `PayPalCheckout.tsx`, on the checkout flow rather than the initial landing render. No external chat SDK loader was found in the application entrypoints/landing code. PostHog is bundled and initialized only when `VITE_POSTHOG_API_KEY` is configured; no production key value was available to this investigation. Earlier navigation could leave payment/vendor scripts in an SPA document, so their recognized public SDK paths are included in diagnostics.

Meta remains a plausible source of future opaque errors because its root script lacks CORS. That does **not** identify it as this incident's offender. Vendors may insert further no-CORS child scripts; those attributes and callbacks are not patched.

## Runtime changes

- Opt compatible managed loaders into anonymous CORS **before** setting their URL/inserting them (including Google retries). Preserve IDs, timing, queues, tracking policy and Meta loading mode.
- Retain recognized external error sources with provider, public host/path and browser line/column. Only the top stack frame can supply a fallback source; a BOF caller below an unknown vendor frame is never promoted to the culprit.
- Observe script resource load/error events passively. Include at most eight recognized script inventory entries and eight recent lifecycle events with CORS mode and elapsed milliseconds. Strip queries, credentials, arbitrary fields and private paths at client and server. Moving timestamps are excluded from error fingerprints so deduplication still works.
- Catch synchronous exceptions at BOF's Google, Meta, Clarity and LinkedIn API boundaries. Report provider/method without arguments and return `false`, isolating an optional analytics failure from the customer action. Do not wrap global timers, mutate SDKs or infer a missing script filename from the provider alone.
- Show named script/location prominently in Admin Site Issues. Distinguish `browser_source`, `integration_call` and `unknown`. Inventory/load timing are explicitly labeled context, not proof.

Residual limitation: an asynchronous exception inside an uncooperative no-CORS vendor/child script can still arrive opaque. The report then keeps `unknown`, zero location and bounded candidates; it does not manufacture a name. A caught API exception has a named integration boundary even when its stack is withheld. Physical iOS Safari 27.2 remains a separate verification target from hosted Playwright WebKit.

## Verification

- Local full `npm run build`: passed, including 44 Node release checks, 200 storefront/checkout tests, 26 function/rendering tests, client/SSR builds and 20-route prerender verification.
- Focused upload/reporter/schema/analytics/policy suite: 54 tests passed across eight files.
- Function persistence/admin retrieval suite: 20 tests passed, including named source/location and sanitized lifecycle evidence surviving the complete API/storage round trip.
- `npx tsc --noEmit`: passed.
- Local Chromium built-page/native CORS suite: eight tests passed. Dedicated hosted WebKit/Chromium run and public-bootstrap replay evidence are linked in the PR.

The native CORS fixtures use two real HTTP origins, not request interception: no-CORS and server-CORS-without-client-opt-in reproduce `Script error.`/empty filename/0:0; anonymous+CORS returns the exact source and line 2; anonymous without server CORS blocks execution with a resource error. The built-page fixtures verify the real production reporter/schema, opaque candidate context, loader attributes, and isolation of a throwing Meta API call. A separate mobile-WebKit public-bootstrap replay exercises empty-selection/cancel handlers and waits 120 seconds; beacons/child requests are stubbed, so this is not full vendor service/device reproduction. Physical picker dismissal cannot be automated by Playwright and is not claimed.

No production issue status was changed, no production analytics/test reports were sent, and no pricing, discount or checkout calculations were changed. PR #735 stays open and unmerged for verification.
