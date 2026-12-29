-- Optional restriction on top of the existing queue, claim and dispatch checks.
-- SQL NULL leaves them unchanged. An empty object permits no recipients.
ALTER TABLE daniel_sales.settings ADD COLUMN IF NOT EXISTS business_release jsonb
  CHECK (jsonb_typeof(business_release)='object');

-- The application role has table-wide UPDATE rights. Only a separate owner
-- action with execution paused may install, replace or clear a release.
CREATE OR REPLACE FUNCTION daniel_sales.guard_business_release_settings()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.business_release IS NULL THEN RETURN OLD; END IF;
  ELSIF TG_OP='INSERT' THEN
    IF NEW.business_release IS NULL THEN RETURN NEW; END IF;
  ELSIF NEW.business_release IS NOT DISTINCT FROM OLD.business_release THEN
    RETURN NEW;
  ELSIF OLD.paused AND NEW.paused AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_class WHERE oid=TG_RELID AND relowner=current_user::regrole
  ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Only the settings owner may change a business release while paused';
END $$;

CREATE OR REPLACE TRIGGER guard_business_release_settings
BEFORE INSERT OR UPDATE OR DELETE ON daniel_sales.settings
FOR EACH ROW EXECUTE FUNCTION daniel_sales.guard_business_release_settings();

CREATE OR REPLACE FUNCTION daniel_sales.guard_business_release_message()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s daniel_sales.settings;
  entry jsonb;
  intro daniel_sales.messages;
  review jsonb;
BEGIN
  -- Do not interfere with recording provider acceptance after the claim.
  IF TG_OP='UPDATE' AND OLD.direction=NEW.direction AND OLD.status=NEW.status THEN RETURN NEW; END IF;
  SELECT * INTO STRICT s FROM daniel_sales.settings WHERE id=1 FOR SHARE;
  IF s.business_release IS NULL THEN RETURN NEW; END IF;
  entry := s.business_release -> NEW.contact_id::text;
  IF s.outreach_scope IS DISTINCT FROM 'schools_and_corporate'
     OR s.required_draft_contract IS DISTINCT FROM 'daniel-strict-metadata-20261102'
     OR NEW.ai_metadata->>'generation_contract' IS DISTINCT FROM s.required_draft_contract
     OR NEW.kind NOT IN ('intro','followup') OR NEW.sent_at IS NOT NULL OR NEW.provider_message_id IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM daniel_sales.contacts c
       JOIN daniel_sales.accounts a ON a.id=c.account_id
       JOIN daniel_sales.opportunities o ON o.account_id=a.id AND o.id=NEW.opportunity_id
       WHERE c.id=NEW.contact_id AND lower(c.email)=entry->>'email' AND a.id::text=entry->>'account_id'
         AND a.outreach_campaign='business-2027'
         AND daniel_sales.campaign_eligible(s.outreach_scope,a.outreach_campaign,a.segment)
         AND o.stage NOT IN ('won','lost','do_not_contact','replied')
         AND NOT EXISTS (SELECT 1 FROM daniel_sales.contacts p WHERE p.account_id=a.id
           AND (p.replied_at IS NOT NULL OR p.suppressed_at IS NOT NULL
             OR EXISTS (SELECT 1 FROM daniel_sales.suppressions x WHERE x.email=lower(p.email))
             OR EXISTS (SELECT 1 FROM daniel_sales.messages m WHERE m.contact_id=p.id AND m.direction='inbound')))
     ) THEN
    RAISE EXCEPTION 'Business release restriction';
  END IF;

  IF NEW.kind='intro' THEN
    intro := NEW;
  ELSE
    SELECT * INTO intro FROM daniel_sales.messages m
      WHERE m.id::text=entry->>'intro_id' AND m.contact_id=NEW.contact_id
        AND m.opportunity_id=NEW.opportunity_id AND m.direction='outbound' AND m.kind='intro'
        AND m.status='sent' AND m.sent_at IS NOT NULL AND m.thread_key=NEW.thread_key AND m.thread_key<>'';
    review := NEW.ai_metadata->'followup_review';
    IF NOT FOUND OR review->'approved' IS DISTINCT FROM 'true'::jsonb
       OR nullif(btrim(review->>'response_id'),'') IS NULL
       OR (review->>'content_hash'=encode(sha256(convert_to(NEW.subject || E'\n' || NEW.body || E'\n' ||
            NEW.contact_id::text || E'\n' || NEW.thread_key || E'\n' || NEW.reply_to_id,'UTF8')),'hex')) IS NOT TRUE THEN
      RAISE EXCEPTION 'Business release restriction';
    END IF;
  END IF;

  -- Match both the saved review and the actual bytes, also on subsequent touches.
  review := intro.ai_metadata->'research_review';
  IF (intro.id::text=entry->>'intro_id'
      AND intro.ai_metadata->>'generation_contract'=s.required_draft_contract
      AND review->'approved'='true'::jsonb AND nullif(btrim(review->>'response_id'),'') IS NOT NULL
      AND review->>'content_hash'=entry->>'content_hash'
      AND review->>'content_hash'=encode(sha256(convert_to(intro.subject || E'\n' || intro.body,'UTF8')),'hex')
     ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Business release restriction';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE TRIGGER guard_business_release_message
BEFORE INSERT OR UPDATE ON daniel_sales.messages FOR EACH ROW
WHEN (NEW.direction='outbound' AND NEW.status IN ('queued','sending'))
EXECUTE FUNCTION daniel_sales.guard_business_release_message();
