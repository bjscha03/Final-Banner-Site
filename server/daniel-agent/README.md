# Daniel dedicated sales agent

Private CRM at `/daniel` and authenticated API at `/api/daniel/*`. The app uses only `DANIEL_DATABASE_URL`; it never falls back to the storefront connection. The preview uses the `daniel_preview` database on Neon branch `br-morning-hall-aetn7xh8` with restricted runtime role `daniel_preview_app`.

## Implemented workflows

- Server-side owner sign-in, HttpOnly secure sessions, CSRF and host validation, login throttling and logout.
- Corporate accounts, verified contacts, opportunity stages, ownership, notes, next actions, JSON batch import and export.
- AI-generated introductions and replies grounded in a versioned knowledge base. Exact-message review, revision invalidation, approvals and rejection.
- Durable outbox, atomic daily reservations, worker leases, canonical Gmail Message-ID capture and held ambiguous deliveries. Normal preview runs are simulated. Explicit controlled Gmail acceptance jobs use an expiring server-side owner allowlist.
- Gmail OAuth with PKCE, state binding, encrypted offline tokens, verified sender aliases, paginated initial reconciliation and incremental history synchronization. Unknown personal mail is not stored.
- Suppression on unsubscribe/decline, queued-message cancellation, duplicate inbound protection and follow-up cancellation on reply.
- Disabled-by-default autonomous discovery researches public official sources, verifies published shared business contacts and exact evidence, independently reviews qualification and original introductions, and automatically approves routine introductions. Special pricing, contracts and unusual commitments remain in the owner queue. Routine grounded replies and follow-ups can also be automatic. Preview automation only simulates delivery unless an explicit owner-only acceptance job is authorized.
- Follow-up tasks at five business days, maximum two unanswered follow-ups; daily caps and Eastern weekday sending hours.
- Task completion, conflict-checked meeting scheduling, UTC calendar export and audit history. At 8 PM Eastern on weekdays, an idempotent daily report is actually emailed to brandon.schaefer@hotmail.com from the verified BOF identity, signed Brad. Ambiguous provider outcomes are held for reconciliation, never blindly retried.
- Authenticated background jobs with durable run status and replay protection; the dashboard polls completion.

See [VALIDATION.md](./VALIDATION.md) for deployed verification evidence. The automated suite contains 66 policy, integration, lifecycle, Gmail safety and UI tests. Actual provider acceptance is recorded separately from simulations.

## Run / test

```
node --test server/daniel-agent/*.test.mjs server/daniel-agent/tests/*.test.mjs
node --env-file=.env.daniel-runtime server/daniel-agent/tests/deployed-api.mjs
DANIEL_TEST_BASE=https://deploy-preview-655--bannersonthefly.netlify.app DANIEL_TEST_AI=true node --env-file=.env.daniel-runtime server/daniel-agent/tests/deployed-api.mjs
node --env-file=.env.daniel-runtime server/daniel-agent/tests/browser.mjs
npm run build
```

`migrate.mjs` applies the three versioned migrations only to the explicitly configured dedicated connection. `provision-preview.mjs` is a one-time restricted-role provisioning command, not a build hook. Never put database owner credentials in runtime configuration.

## Deployment and Gmail authorization

The PR preview reuses existing Netlify infrastructure and OpenAI configuration. Only new `DANIEL_*` variables are configured for deploy-preview scope. `DANIEL_ALLOWED_HOST` restricts these endpoints to the dedicated preview host. Production storefront code and existing automation are unchanged.

Gmail requires an account grant for this application. Register the exact redirect displayed in Settings on the existing Google OAuth client, then use Connect Gmail while signed in as the owner. The mailbox must have an accepted `info@bannersonthefly.com` sender alias. Existing Google website sign-in is not Gmail authorization. Verify a controlled real-mail round trip before cutover; simulation cannot prove external delivery.

## Cutover lock

Live mode requires all three server values: `DANIEL_AGENT_MODE=live`, `DANIEL_CUTOVER_APPROVED=true`, and Netlify runtime `context.deploy.context=production`. Build-only `process.env.CONTEXT` is not assumed to exist inside deployed functions. The UI cannot set these gates. The scheduled function exits without them. The existing hourly Daniel automation remains untouched. No production activation is authorized until the completed system is tested and Brandon approves cutover.

## Controlled Gmail acceptance

The existing BOF OAuth client is used, with the exact preview callback registered. Enable the Gmail API in that same Google Cloud project. The owner account must be a listed tester while the OAuth app is in Testing. Gmail read, send and basic-settings scopes are needed; settings access verifies the accepted BOF sender. Tokens are encrypted and are never exported by the API. Google Testing grants expire after seven days; permanent production operation requires an appropriate production OAuth configuration and a fresh grant.

Acceptance requires `DANIEL_GMAIL_TEST_RECIPIENTS` (one to three exact owner-controlled addresses) and `DANIEL_GMAIL_TEST_UNTIL` (a future expiration no more than 24 hours away), both in deploy-preview/functions scope. It also requires authenticated, same-origin `POST /api/daniel/test/gmail/run`. Regular preview cycles, scheduled functions, and production contexts cannot use this permission. Unknown recipients are held. Messages are marked `ai_metadata.gmail_test=true` before the provider call and counted separately from sales sends. Evidence endpoints expose only allowlisted test message headers, never tokens or arbitrary mailbox contents.

`tests/real-gmail-acceptance.mjs` is an explicitly staged harness: setup, intro, schedule, followup, reply, unsubscribe, sync, cleanup, locked, status. Set `DANIEL_QA_ADDRESS` to the connected owner inbox and use the private runtime environment. It uses the actual deployed API. Human/connector test replies must originate from that inbox. Only isolated test fixture timestamps are accelerated to exercise a due follow-up; the production five-business-day rule is unchanged. The sync stage requires the actual test-message `DANIEL_QA_HISTORY_ID` and limits initial reconciliation to the test conversation before exercising incremental history. Disable the test window after acceptance, pause the dedicated agent, and verify the locked stage.

## Autonomous acceptance

`tests/autonomous-acceptance.mjs` verifies independently discovered research, automatic introduction approval, actual owner-only Gmail sends, threaded follow-up and response, opt-out cancellation, the actual emailed report, and final closed test gates. The test worker may run while paused only through an expiring exact-recipient acceptance permission; persisted pause and automation settings never need to be enabled. The real researched address is preserved as evidence and never used as the test recipient. Business signatures use the centralized verified address, PO Box 368, Crestwood, KY 40014.

## Reviewed outreach scope

The setting is `daniel_sales.settings.outreach_scope` on row 1. The dashboard offers two choices.

| Scope | School enrollment | Business enrollment |
| --- | --- | --- |
| `schools_only` | `Education` with `schools-2027` | Held |
| `schools_and_corporate` | Same school rule, review and school offer | `business-2027` and one of the six segments below |

The business segments are `restaurant franchisee`, `retail chain`, `property management`, `contractor`, `event organization` and `corporate team`. Segment comparisons ignore casing and surrounding spaces. Campaign IDs must match exactly. Neither scope enrolls existing accounts by segment. The historic unrestricted value is unavailable in the dashboard.

### First installation on an existing production database

Keep Daniel paused with prospecting and follow-ups off and replies manual. Have Maren review the PR first. The earlier application recognizes only `schools_only` as restricted. Giving it an unknown value would let unmarked accounts through its campaign filter. The earlier database constraint also rejects the new value.

After the matching application is deployed, use the dedicated Daniel database owner connection with standard PostgreSQL environment or service configuration. From the repository root, this one command installs migration 012 and selects the combined scope together. Keep credentials out of command history.

```sh
psql -X -v ON_ERROR_STOP=1 --single-transaction -f server/daniel-agent/migrations/012_schools_and_corporate.sql -f server/daniel-agent/configure-schools-and-corporate.sql
```

The command stops on unsafe controls and rolls back both changes on error. It leaves all execution switches, the draft contract, existing approvals and account enrollments unchanged. On production, the 011 runtime grants are already installed. Apply only 012. Replaying earlier migrations can replace separately installed roster protections. Confirm `controls.outreachScope`, `paused`, `autoProspect`, `autoFollowup` and `autoReply` at the authenticated `GET /api/daniel/controls` endpoint. The expected values are `schools_and_corporate`, `true`, `false`, `false` and `false`.

### Later changes and enrollment

1. In **Settings → Outreach scope**, choose the proposed scope, review the current and new values and confirm. Repeat the process with **Schools only** to reverse eligibility. No deployment or migration is needed for later changes. The server rejects stale scope reviews, changes bundled with other settings, enabled automation and active workers.
2. Use **Add prospect** with the matching segment and campaign, or include `"outreach_campaign": "business-2027"` on each eligible JSON import row. For an existing unmarked, researched business, open the prospect and confirm **Assign to business-2027**. This marks the account for verification. It never approves a draft.
3. Choose **Generate AI intro**. The exact shared address must be published on an official HTTPS page. A scheduling address must also match the company domain and pass independent review for general business or operations use. A patient-only or appointment-only address fails. Company qualification requires two supported quotes, a recurring or multi-location end buyer and an appropriate signage use. Failed checks appear in the account and audit log with the failing stage.
4. A reviewed draft is still subject to the normal approval, suppression, contract, pacing and send controls. The school introduction switch cannot authorize corporate prospecting. Business introductions require the existing prospecting switch and follow-ups require their own switch. Launch is a separate decision.

### Restricting a release to reviewed business introductions

The normal switches also enable work for schools. For a targeted `business-2027` release, deploy the matching worker, verify that the controls endpoint reports `businessReleaseActive`, and install migration 013 alone on an existing 012 database. The migration is inert until the settings owner supplies a roster.

1. Keep the agent paused, automatic switches off and replies manual. Independently review each exact intro and general business inbox. Exclude all holds.
2. In a single owner transaction set `SET LOCAL daniel.business_release` to a JSON object mapping each reviewed contact UUID to an object with `email` (lowercase), `account_id`, `intro_id` and `content_hash` (the reviewed SHA-256 of subject, newline and body). Run `configure-business-release.sql` within that transaction. The script checks for stale, conflicting or changed records and disables the school intro switch. It leaves the agent paused.
3. Verify the count, active flag, campaign, hashes and paused state. Turn on prospecting and follow-ups while still paused. Request approval for each listed draft through the normal policy. Verify the exact queue before unpausing. The worker skips discovery, school tasks and unlisted accounts. Every inbound response, including an automated acknowledgment, stops further touches. Human interest continues to the existing manual review queue.
4. After the intros, prospecting can be switched off independently. Leave the restriction installed for the full follow-up sequence. To stop everything, pause first and turn both switches off. Only the settings owner can replace or remove the restriction while paused. Removing it by setting the field to SQL NULL restores normal combined eligibility on the next activation. Review all other pending work before doing that.
