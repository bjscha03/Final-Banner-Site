-- Apply migration 008 first. Owner-directed activation; refuses to resume Daniel.
-- Do not replay the historical migrations as an activation shortcut.
BEGIN;
DO $$ BEGIN
  PERFORM 1 FROM daniel_sales.settings WHERE id=1 AND paused=true FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Daniel must already be paused'; END IF;
END $$;
UPDATE daniel_sales.settings SET outreach_scope='schools_only',schools_intro_enabled=true,
  auto_prospect=false,auto_followup=false,auto_reply=false,reply_mode='manual_only',updated_at=now()
WHERE id=1 AND paused=true;
INSERT INTO daniel_sales.audit_events(entity_type,entity_id,event_type,actor,metadata_json)
VALUES('settings','1','schools_campaign_configured_while_paused','owner-work-order-20261214',
  '{"campaign":"schools-2027","segment":"Education","no_sends":true,"existing_accounts_enrolled":0}'::jsonb);
COMMIT;
