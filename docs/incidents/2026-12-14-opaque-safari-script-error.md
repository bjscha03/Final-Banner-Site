# Opaque Safari script report — December 14, 2026

Status: unresolved; no reproducible cause identified. This PR adds investigation evidence and a reporting regression test, not a runtime fix.

## Incident

- Report: 70e9f564-bd33-4f67-b472-9b77148cb1c9
- Session: 84731d5c-3d5f-4a66-9eaf-e1dcc26a7a50
- Page: /google-ads-banner
- Occurred: 2026-12-14 11:40:20 AM America/New_York; received 16:40:21.366Z
- Browser as reported: mobile Safari / iOS 27.2; viewport 402 × 660; online
- Build: 76467b7f80db4dd1d517785a9c5bcf55fcc88abf
- Deploy: 6b18f963c1a1ff7c0d084c46
- Error: Error / Script error.; line 0, column 0; browser_details_withheld; recoveryAttempted false

## Evidence and limits

The repository's main HEAD at investigation matched the reported client build.

The breadcrumbs show route_import_ready at 16:36:14.936Z, sticky_cta_rendered at 16:36:14.975Z and 16:37:25.273Z, choose_artwork at 16:38:20.666Z, three upload_picker_requested entries at 16:38:20.701Z / .710Z / .720Z, and upload_picker_cancelled at 16:38:23.714Z.

GoogleAdsBanner.openOrScrollToUpload calls FileUploader.openFilePicker, which calls activateFilePicker. One successful activation logs at three layers: native_input, external_cta, sticky_cta. The supplied breadcrumb text omits those metadata fields, so three entries do not prove three activations. activateFilePicker calls click once and calls showPicker only if click throws; both exceptions are caught.

The cancel breadcrumb predates the reported occurrence by approximately 116 seconds. There is no selected-file or upload-start breadcrumb in the supplied trail. Neither the timing nor the trail proves that the picker caused the later error.

The report contains no filename, stack, or meaningful source position. assetHost identifies the configured build host, not the failing script. No failed asset or route-import error is identified here. The record cannot distinguish a site script failure from another opaque script error, and cannot establish a relationship to previous asset-delivery incidents.

## Verification

Run:
`npx vitest run src/components/ui/FileUploader.test.ts src/components/ui/FileUploader.interaction.test.tsx src/lib/siteIssueReporter.test.ts src/lib/siteIssueReporter.opaque-report.test.ts`

The new regression replays the opaque message and zero location, verifies that no source, stack, or successful recovery is invented, and verifies that a later occurrence remains reportable. These are simulated unit/component checks, not reproduction of the customer error on physical iOS Safari 27.2.

Maren can use the deploy preview at mobile width 402 to exercise the sticky upload CTA, cancel the picker, wait at least two minutes, then reopen it and select artwork. Actual Safari device testing is needed to establish reproduction. A future actionable report needs a filename/stack or a repeatable browser action tied to the error.

Do not mark the incident fixed on the strength of this PR. Archiving is an evidence-preserving triage option described by the existing admin note; no admin status was changed in this investigation. Pricing, discounts, checkout math and application runtime code are unchanged.
