# Schools launch — December 14, 2026

Daniel remains paused. No provider send, test send, run endpoint, or Gmail acceptance script is authorized by this change.

## Dec 8 worker failures

The production `daniel_sales.runs` rows at 18:45:31.977Z and 19:00:45.214Z (1:45 and 2:00 PM ET) failed in mailbox sync. Both audit events record HTTP 502 and both runs record zero sends. Runs immediately before and after were paused; the 19:15 run completed Gmail sync. The saved records identify a Gmail API sync failure, but do not identify the individual Gmail read endpoint or Google's internal cause. This is not evidence of invalid OAuth credentials.

The old worker refreshed OAuth/synchronized Gmail before checking pause, and Gmail reads had no transient retry. The fix checks pause before provider work, retries GET reads at most three times for transient network/408/429/5xx errors, defers an exhausted transient sync without entering outbound work, and records phase/status/attempts. Writes, including `/messages/send`, are never automatically retried. Paused scheduled runs now skip inbox synchronization; authenticated manual sync remains available. On resume, inbox sync still must complete before sending.

## Production configuration

Migration 008 and the pause-guarded configuration were applied to Daniel's dedicated `daniel_production` database on Dec 14. No storefront schema or discount rules were changed.

- `paused=true`
- `auto_prospect=false`, `auto_followup=false`, `auto_reply=false`
- `outreach_scope=schools_only`, `schools_intro_enabled=true`
- Existing limits, pacing, suppression and manual replies retained.
- All 600 existing accounts have no schools campaign marker and remain ineligible. This includes six School/Daycare accounts. None were enrolled by this work.

The SQL claim function enforces the campaign boundary now. Application worker/UI changes are in the PR and require deployment before the complete school pipeline is available. Do not resume merely because the configuration is armed.

## CSV mapping / import contract

The existing authenticated import endpoint accepts JSON batches of up to 100 prospects; it is not a native CSV parser. Map each CSV row into:

```json
{
  "name": "Example High School",
  "segment": "Education",
  "outreach_campaign": "schools-2027",
  "website": "https://official-school.example",
  "source_url": "https://official-school.example/contact",
  "contact_name": "School office",
  "role": "Published school office",
  "email": "office@official-school.example"
}
```

Only both exact campaign membership and the Education vertical qualify. Marked imports are queued for evidence revalidation, not immediately sent. The normal capped research slot verifies the imported school's official website and published appropriate inbox, then independent qualification and exact-content review still apply. No unrestricted new-prospect discovery runs in schools-only mode. No school CSV was imported as part of this work.

Before import, review duplicate/shared district inboxes and domains. Existing deduplication can hold schools sharing a district website/inbox; choose the intended district-versus-school account grouping rather than bypassing identity safeguards.

## Discount policy

School introductions attach the checkout-backed, per-account school-name 25% code before the first send, without requiring a reply. Names are sanitized by the existing issuer and collisions receive a suffix; retries and follow-ups reuse the issued code. School codes are reusable for 25% off banner orders for the school, all season through June 30, 2027 Eastern Time (exclusive cutoff July 1, 2027 at 04:00 UTC). The same code can be used on multiple orders, including repeat orders from the same purchaser. Banner lines only are discounted; other products are excluded. Apply storefront migration 051 before deploying the updated issuer/checkout code. Non-school issuance remains single-use with its existing terms.

The inspected code/knowledge already contained broad personalized business offers, which differed from the quoted shared-code Settings rule. In schools-only mode, custom issuance is restricted to explicitly enrolled schools and personalized manual reply-code generation is disabled. Non-school outreach is blocked; its policy remains one shared code manually after a confirmed reply. No shared code was invented, no human reply was automated, and no already-issued code was revoked.

## Launch prerequisites

1. Review/deploy the PR; keep Daniel paused throughout deployment.
2. Map and deduplicate the CSV using the fields above. Confirm whether schools sharing a district domain/inbox should be grouped by district.
3. Verify the reusable school offer and June 30, 2027 expiration after applying storefront migration 051. This follow-up changes no pause, enrollment, sending or import controls.
4. Review qualified school introductions/code renderings. A later explicit owner instruction must authorize resume; this work order does not.

## Kentucky Wave 1 owner review — December 15, 2026

Brandon accepted Maren’s review of 28 manually staged introductions. The staging label names Brad as the intended reviewer. The actual review is recorded separately in the audit trail. No AI review, generation contract or contact verification has been added.

Migration 009 belongs only in Daniel’s database. The roster pins the original account, contact, message and approval IDs. Each authorized row also pins a SHA-256 digest of the reviewed recipient, code, subject and body. All 31 schools are excluded from automated research and regeneration. The three role holds have no digest and cannot be approved or dispatched through this path.

The migration leaves pause and scheduling unchanged. After rollout, check readiness while paused with the following read-only query.

```sql
SELECT daniel_sales.wave1_policy(message_id) AS policy, count(*)
FROM daniel_sales.wave1_roster GROUP BY 1;
```

The expected result before launch is 28 owner approvals and three holds. Only an explicit arm on the production row permits activation. The first live cycle on Wednesday, December 16 between 8 a.m. and 8 p.m. Eastern can consume that arm once. A settings edit after arming invalidates the start. To cancel before launch, clear wave1_armed_at and keep paused true. The normal Pause control stops an active batch.

During the batch only those 28 can be claimed. Mailbox sync, opt-outs, replies, sender checks, checkout offer checks, weekday hours, 15-minute slots and the daily cap still apply. Delivery may span multiple days. When all 28 are confirmed sent or a terminal hold is detected, the worker pauses again. An uncertain delivery stays subject to normal reconciliation without an automatic resend.
