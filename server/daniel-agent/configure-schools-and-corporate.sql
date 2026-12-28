-- One-time scope selection for the paused Daniel database. Run only with
-- the matching application deployed. Always apply 011 before selecting the
-- new scope. To install and select atomically from server/daniel-agent:
-- psql -v ON_ERROR_STOP=1 --single-transaction -f migrations/011_schools_and_corporate.sql -f configure-schools-and-corporate.sql
-- If 011 is already installed, run this file alone. Do not replay 001–010.
DO $$
DECLARE
  prior daniel_sales.settings;
  changed daniel_sales.settings;
BEGIN
  IF to_regprocedure('daniel_sales.campaign_eligible(text,text,text)') IS NULL
     OR position('daniel_sales.campaign_eligible(' IN pg_get_functiondef(
       'daniel_sales.claim_dispatch_message(uuid,integer,text)'::regprocedure))=0
  THEN RAISE EXCEPTION 'Install Daniel migration 011 first'; END IF;

  -- Refuse an active worker and prevent a new lease during this transaction.
  LOCK TABLE daniel_sales.worker_locks IN SHARE ROW EXCLUSIVE MODE NOWAIT;
  IF NOT pg_try_advisory_xact_lock(655,1) OR EXISTS (
    SELECT 1 FROM daniel_sales.worker_locks WHERE name='worker' AND expires_at>clock_timestamp()
  ) THEN RAISE EXCEPTION 'A Daniel worker or dispatch claim is active'; END IF;

  -- Some deployments have additional one-off Wave 2 and holiday controls.
  IF to_regclass('daniel_sales.holiday_2026_control') IS NOT NULL THEN
    PERFORM 1 FROM daniel_sales.holiday_2026_control WHERE id=1
      AND NOT armed AND active_owner IS NULL FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RAISE EXCEPTION 'Expected an inactive holiday control'; END IF;
  END IF;
  SELECT * INTO prior FROM daniel_sales.settings WHERE id=1 FOR UPDATE NOWAIT;
  IF NOT FOUND OR (
    prior.paused AND NOT prior.auto_prospect AND NOT prior.auto_followup AND NOT prior.auto_reply
    AND prior.reply_mode='manual_only' AND prior.required_draft_contract='daniel-strict-metadata-20261102'
    AND prior.schools_intro_enabled AND NOT prior.cold_outreach_paused
    AND NOT prior.wave1_active AND prior.wave1_armed_at IS NULL
    AND NOT coalesce((to_jsonb(prior)->>'wave2_active')::boolean,false)
    AND to_jsonb(prior)->>'wave2_armed_at' IS NULL
    AND prior.outreach_scope IN ('schools_only','schools_and_corporate')
  ) IS NOT TRUE THEN RAISE EXCEPTION 'Paused Daniel controls differ from the reviewed state'; END IF;
  IF prior.outreach_scope='schools_and_corporate' THEN RETURN; END IF;

  UPDATE daniel_sales.settings SET outreach_scope='schools_and_corporate', updated_at=clock_timestamp()
    WHERE id=1 AND paused AND outreach_scope='schools_only' AND updated_at=prior.updated_at
    RETURNING * INTO changed;
  IF NOT FOUND OR (to_jsonb(changed)-'outreach_scope'-'updated_at')
      IS DISTINCT FROM (to_jsonb(prior)-'outreach_scope'-'updated_at')
  THEN RAISE EXCEPTION 'Execution controls changed during scope selection'; END IF;
  INSERT INTO daniel_sales.audit_events(entity_type,entity_id,event_type,actor,metadata_json)
    VALUES('settings','1','outreach_scope_changed_while_paused',current_user,
      jsonb_build_object('from',prior.outreach_scope,'to',changed.outreach_scope,'previous_updated_at',prior.updated_at));
END $$;
