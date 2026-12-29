-- Run as the settings owner, after 013, in one transaction with an explicit
-- SET LOCAL daniel.business_release containing the reviewed roster. This file
-- cannot approve, enable automation, unpause or deliver a message.
DO $$
DECLARE
  roster jsonb := current_setting('daniel.business_release',true)::jsonb;
  s daniel_sales.settings;
  matched integer;
BEGIN
  IF jsonb_typeof(roster) IS DISTINCT FROM 'object' OR roster='{}'::jsonb THEN
    RAISE EXCEPTION 'A nonempty, reviewed business release is required';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('guard_business_release_message','guard_business_release_settings')
        AND tgrelid IN ('daniel_sales.messages'::regclass,'daniel_sales.settings'::regclass)
        AND tgenabled IN ('O','A'))<>2 THEN RAISE EXCEPTION 'Install migration 013 first'; END IF;
  LOCK TABLE daniel_sales.worker_locks IN SHARE ROW EXCLUSIVE MODE NOWAIT;
  IF NOT pg_try_advisory_xact_lock(655,1)
    OR EXISTS (SELECT FROM daniel_sales.worker_locks WHERE expires_at>clock_timestamp())
    OR EXISTS (SELECT FROM daniel_sales.runs WHERE status IN ('queued','running','intro_queued','intro_running'))
    OR EXISTS (SELECT FROM daniel_sales.messages WHERE direction='outbound' AND status IN ('sending','uncertain'))
    THEN RAISE EXCEPTION 'Wait for active jobs and resolve any uncertain deliveries first'; END IF;
  IF to_regclass('daniel_sales.holiday_2026_control') IS NOT NULL THEN
    PERFORM 1 FROM daniel_sales.holiday_2026_control WHERE id=1 AND NOT armed AND active_owner IS NULL FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RAISE EXCEPTION 'Expected an inactive holiday control'; END IF;
  END IF;
  SELECT * INTO STRICT s FROM daniel_sales.settings WHERE id=1 FOR UPDATE NOWAIT;
  IF (s.business_release IS NULL AND s.paused AND NOT s.auto_prospect AND NOT s.auto_followup
      AND NOT s.cold_outreach_paused AND NOT s.auto_reply AND s.reply_mode='manual_only'
      AND s.outreach_scope='schools_and_corporate' AND s.required_draft_contract='daniel-strict-metadata-20261102'
      AND NOT s.wave1_active AND s.wave1_armed_at IS NULL
      AND NOT coalesce((to_jsonb(s)->>'wave2_active')::boolean,false)
      AND to_jsonb(s)->>'wave2_armed_at' IS NULL) IS NOT TRUE
    THEN RAISE EXCEPTION 'Expected paused combined scope with automation off and no other release'; END IF;

  SELECT count(*) INTO matched FROM jsonb_each(roster) AS r(key,entry)
    JOIN daniel_sales.contacts c ON c.id::text=r.key AND lower(c.email)=entry->>'email'
    JOIN daniel_sales.accounts a ON a.id=c.account_id AND a.id::text=entry->>'account_id'
    JOIN daniel_sales.messages m ON m.contact_id=c.id AND m.id::text=entry->>'intro_id'
    JOIN daniel_sales.opportunities o ON o.id=m.opportunity_id AND o.account_id=a.id
    WHERE a.outreach_campaign='business-2027'
      AND daniel_sales.campaign_eligible(s.outreach_scope,a.outreach_campaign,a.segment)
      AND o.stage IN ('researched','qualified')
      AND c.research->'verified'='true'::jsonb AND c.research->'recurring_buyer'='true'::jsonb
      AND (c.research->>'verified_at')::timestamptz BETWEEN now()-interval '7 days' AND now()
      AND c.research->>'requires_revalidation' IS DISTINCT FROM 'true'
      AND lower(c.research->>'email')=lower(c.email)
      AND nullif(c.research#>>'{reviewer,response_id}','') IS NOT NULL
      AND (lower(c.email) NOT LIKE 'schedule@%' OR c.research#>'{reviewer,business_inquiries}'='true'::jsonb)
      AND m.direction='outbound' AND m.kind='intro' AND m.status='draft' AND m.attempt_count=0
      AND m.ai_metadata->>'generation_contract'=s.required_draft_contract
      AND m.ai_metadata#>'{research_review,approved}'='true'::jsonb
      AND nullif(m.ai_metadata#>>'{research_review,response_id}','') IS NOT NULL
      AND m.ai_metadata#>>'{research_review,content_hash}'=entry->>'content_hash'
      AND encode(sha256(convert_to(m.subject || chr(10) || m.body,'UTF8')),'hex')=entry->>'content_hash'
      AND NOT EXISTS (SELECT 1 FROM daniel_sales.contacts p WHERE p.account_id=a.id AND (
        p.replied_at IS NOT NULL OR p.suppressed_at IS NOT NULL
        OR EXISTS (SELECT FROM daniel_sales.suppressions x WHERE x.email=lower(p.email))
        OR EXISTS (SELECT FROM daniel_sales.messages other WHERE other.contact_id=p.id
                   AND (other.direction='inbound' OR other.status IN ('queued','sending','uncertain','sent','pending_approval','holiday_scheduled')))));
  IF matched<>(SELECT count(*) FROM jsonb_object_keys(roster)) THEN
    RAISE EXCEPTION 'Release contains an ineligible contact or changed draft';
  END IF;
  UPDATE daniel_sales.settings SET business_release=roster,schools_intro_enabled=false,updated_at=clock_timestamp() WHERE id=1;
  INSERT INTO daniel_sales.audit_events(entity_type,entity_id,event_type,actor,metadata_json)
    VALUES('settings','1','business_release_configured',current_user,
      jsonb_build_object('count',matched,'intro_ids',(SELECT jsonb_agg(value->>'intro_id') FROM jsonb_each(roster))));
END $$;
