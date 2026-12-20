-- One-time, opt-in install on the Daniel database with Indiana Wave 2.
-- This script is inert: no roster, customer data, arming or settings changes.
CREATE TABLE daniel_sales.holiday_2026_roster (
  ordinal integer PRIMARY KEY CHECK (ordinal BETWEEN 1 AND 35),
  message_id uuid UNIQUE NOT NULL,
  approval_id uuid UNIQUE NOT NULL,
  account_id uuid UNIQUE NOT NULL,
  contact_id uuid UNIQUE NOT NULL,
  offer_id uuid UNIQUE NOT NULL,
  fingerprint text UNIQUE NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  send_day date GENERATED ALWAYS AS (
    CASE WHEN ordinal<=2 THEN date '2026-12-21'
         WHEN ordinal<=27 THEN date '2026-12-22'
         ELSE date '2026-12-23' END
  ) STORED
);

CREATE TABLE daniel_sales.holiday_2026_control (
  id integer PRIMARY KEY CHECK (id=1),
  armed_at timestamptz NOT NULL,
  armed boolean NOT NULL DEFAULT false,
  active_owner text,
  version_at timestamptz
);

-- Match the original manual decision independently of the staging metadata.
-- Recheck exact bytes, offer, recipient and stop conditions at every use.
CREATE VIEW daniel_sales.holiday_2026_reviewed AS
SELECT r.*, c.email
FROM daniel_sales.holiday_2026_roster r
JOIN daniel_sales.messages m ON m.id=r.message_id AND m.contact_id=r.contact_id
JOIN daniel_sales.approvals p ON p.id=r.approval_id AND p.message_id=m.id AND p.opportunity_id=m.opportunity_id
JOIN daniel_sales.contacts c ON c.id=r.contact_id AND c.account_id=r.account_id
JOIN daniel_sales.accounts a ON a.id=c.account_id
JOIN daniel_sales.opportunities o ON o.id=m.opportunity_id AND o.account_id=a.id
WHERE a.outreach_campaign IS NULL
 AND CASE WHEN r.ordinal<=9 THEN a.segment='Church'
          ELSE a.segment IN ('Restaurant/Bar','Event Venue','Liquor Store','Gym/Fitness') END
 AND m.direction='outbound' AND m.kind='intro' AND m.thread_key IS NULL AND m.reply_to_id IS NULL
 AND m.rfc_message_id='<daniel.'||m.id::text||'@bannersonthefly.com>'
 AND m.idempotency_key='holiday-2026:intro:'||c.id::text
 AND m.ai_metadata @> '{"batch":"holiday-2026","manual_staging":true,"review_only":true}'
 AND m.ai_metadata->>'generation_contract' IS NULL AND m.ai_metadata->>'team_offer' IS NULL
 AND m.body=m.ai_metadata->>'outreach_rendered_body'
 AND m.ai_metadata->'outreach_offer' @> jsonb_build_object(
   'id',r.offer_id,'account_id',a.id,'contact_id',c.id,'business_name',a.name,
   'offer_type','business','status','issued','code',regexp_replace(upper(a.name),'[^A-Z0-9]','','g')||'25')
 AND p.request_type='outbound_message' AND p.decision='approved'
 AND m.approved_at=p.decided_at AND m.approved_by=p.decided_by
 AND p.decided_by='Codex · Brandon-authorized holiday-2026 decision'
 AND (p.decided_at AT TIME ZONE 'America/New_York')::date=date '2026-12-20'
 AND p.proposal_json @> jsonb_build_object('batch','holiday-2026','kind','intro','company',a.name,
   'segment',a.segment,'recipient',c.email,'subject',m.subject,'body',m.body,
   'business_code',m.ai_metadata#>>'{outreach_offer,code}')
 AND r.fingerprint=encode(sha256(convert_to(c.email||chr(10)||(p.proposal_json->>'business_code')||
   chr(10)||m.subject||chr(10)||m.body,'UTF8')),'hex')
 AND EXISTS (SELECT FROM daniel_sales.audit_events e WHERE e.entity_type='approval'
   AND e.entity_id=p.id::text AND e.event_type='approved' AND e.actor=p.decided_by AND e.created_at=p.decided_at
   AND e.metadata_json @> jsonb_build_object('batch','holiday-2026','source','manual_staging',
     'checkout_campaign','daniel-business-25-v1','accepted_by','Brandon','accepted_on','2026-12-20',
     'message_id',m.id,'account_id',a.id,'contact_id',c.id,'offer_id',r.offer_id,
     'reviewed_recipient',c.email,'reviewed_code',p.proposal_json->>'business_code','fingerprint',r.fingerprint))
 AND c.suppressed_at IS NULL AND c.verified_source_url ~ '^https?://'
 AND o.stage NOT IN ('won','lost','do_not_contact')
 AND NOT EXISTS (SELECT FROM daniel_sales.suppressions x WHERE lower(x.email)=lower(c.email))
 AND NOT EXISTS (SELECT FROM daniel_sales.contacts x WHERE x.account_id=a.id AND x.replied_at IS NOT NULL)
 AND NOT EXISTS (SELECT FROM daniel_sales.messages other JOIN daniel_sales.contacts peer ON peer.id=other.contact_id
   WHERE peer.account_id=a.id AND other.id<>m.id AND
     (other.direction='inbound' OR other.status IN ('sent','sending','uncertain','queued')));

-- No general scheduling permission. The only entry point is the automatically
-- recorded successful Indiana pause, followed by this worker's own pauses.
CREATE VIEW daniel_sales.holiday_2026_gate AS
SELECT h.*,s.paused,s.updated_at
FROM daniel_sales.holiday_2026_control h JOIN daniel_sales.settings s ON s.id=h.id
WHERE h.armed AND s.id=1 AND NOT s.auto_prospect AND NOT s.auto_reply AND NOT s.auto_followup
 AND NOT s.cold_outreach_paused AND s.reply_mode='manual_only'
 AND s.outreach_scope='schools_only' AND s.schools_intro_enabled
 AND s.required_draft_contract='daniel-strict-metadata-20261102'
 AND s.intro_daily_limit=25 AND s.outreach_pacing_enabled
 AND s.wave1_armed_at IS NULL AND s.wave2_armed_at IS NULL AND NOT s.wave1_active AND NOT s.wave2_active
 AND (SELECT count(*) FROM daniel_sales.holiday_2026_roster)=35
 AND (SELECT count(*) FROM daniel_sales.wave2_roster)=23
 AND (SELECT count(DISTINCT m.provider_message_id) FROM daniel_sales.wave2_roster r
      JOIN daniel_sales.messages m ON m.id=r.message_id
      WHERE m.status='sent' AND m.sent_at IS NOT NULL AND m.provider_message_id IS NOT NULL)=23
 AND EXISTS (SELECT FROM daniel_sales.audit_events e WHERE e.entity_type='settings' AND e.entity_id='1'
      AND e.actor='daniel-worker' AND e.event_type='wave2_paused' AND e.created_at>=h.armed_at
      AND e.metadata_json @> '{"complete":true,"sent":23}'
      AND s.updated_at=coalesce(h.version_at,e.created_at))
 AND NOT EXISTS (SELECT FROM daniel_sales.messages WHERE direction='outbound' AND status='queued');

CREATE VIEW daniel_sales.holiday_2026_due AS
SELECT r.*,g.active_owner,m.status
FROM daniel_sales.holiday_2026_reviewed r
JOIN daniel_sales.messages m ON m.id=r.message_id
CROSS JOIN daniel_sales.holiday_2026_gate g
JOIN daniel_sales.worker_locks l ON l.name='worker' AND l.owner=g.active_owner AND l.expires_at>clock_timestamp()
WHERE NOT g.paused AND g.version_at=g.updated_at
 AND r.send_day=(clock_timestamp() AT TIME ZONE 'America/New_York')::date
 AND (clock_timestamp() AT TIME ZONE 'America/New_York')::time>=time '08:00'
 AND (clock_timestamp() AT TIME ZONE 'America/New_York')::time<time '20:00'
 AND m.due_at<=now() AND m.sent_at IS NULL AND m.provider_message_id IS NULL
 AND ((m.status='holiday_scheduled' AND m.attempt_count=0) OR
      (m.status='sending' AND m.attempt_count=1 AND m.quota_date=r.send_day AND m.quota_kind='intro'
       AND m.lease_until>clock_timestamp()));

CREATE FUNCTION daniel_sales.holiday_2026_close(worker text)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE h daniel_sales.holiday_2026_control;
BEGIN
 SELECT * INTO h FROM daniel_sales.holiday_2026_control WHERE id=1 AND active_owner=worker FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE daniel_sales.settings SET paused=true,updated_at=now()
   WHERE id=1 AND NOT paused AND updated_at=h.version_at AND NOT wave1_active AND NOT wave2_active;
 IF NOT FOUND THEN
   -- Manual control changes revoke the arm, even a pause during mailbox sync.
   UPDATE daniel_sales.holiday_2026_control SET active_owner=NULL,armed=false WHERE id=1;
   RETURN false;
 END IF;
 UPDATE daniel_sales.holiday_2026_control SET active_owner=NULL,version_at=now(),
   armed=armed AND EXISTS(SELECT FROM daniel_sales.holiday_2026_roster r
     JOIN daniel_sales.messages m ON m.id=r.message_id
     WHERE m.status IN ('holiday_scheduled','sending','uncertain')) WHERE id=1;
 RETURN true;
END $$;

CREATE FUNCTION daniel_sales.holiday_2026_open(worker text)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE h daniel_sales.holiday_2026_control;
 local_now timestamp := now() AT TIME ZONE 'America/New_York';
BEGIN
 PERFORM 1 FROM daniel_sales.worker_locks WHERE name='worker' AND owner=worker AND expires_at>now() FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO h FROM daniel_sales.holiday_2026_control WHERE id=1 FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF h.active_owner IS NOT NULL THEN
   -- The lease rolled over after a crash. Restore pause before recovery.
   PERFORM daniel_sales.holiday_2026_close(h.active_owner);
   RETURN false;
 END IF;
 IF local_now>=timestamp '2026-12-23 20:00' THEN
   UPDATE daniel_sales.holiday_2026_control SET armed=false WHERE id=1;
   RETURN false;
 END IF;
 IF local_now::time<time '08:00' OR local_now::time>=time '20:00' OR NOT EXISTS (
   SELECT FROM daniel_sales.holiday_2026_roster r JOIN daniel_sales.messages m ON m.id=r.message_id
   WHERE (r.send_day=local_now::date AND m.status='holiday_scheduled' AND m.due_at<=now())
      OR (r.send_day<=local_now::date AND m.status IN ('sending','uncertain'))
 ) THEN RETURN false; END IF;
 PERFORM 1 FROM daniel_sales.settings WHERE id=1 AND paused FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS (SELECT FROM daniel_sales.holiday_2026_gate WHERE paused) THEN RETURN false; END IF;
 UPDATE daniel_sales.settings SET paused=false,updated_at=now() WHERE id=1;
 UPDATE daniel_sales.holiday_2026_control SET active_owner=worker,version_at=now() WHERE id=1;
 RETURN true;
END $$;

-- Same transaction lock, counters, pacing, slot and minimum gap as the normal
-- claim. No changes to claim_message, wave2_ready or the school policy.
CREATE FUNCTION daniel_sales.claim_holiday_2026(mid uuid,worker text)
RETURNS SETOF daniel_sales.messages LANGUAGE plpgsql AS $$
DECLARE local_now timestamp := now() AT TIME ZONE 'America/New_York';
 d date := local_now::date;
 allowance integer;
 used integer;
BEGIN
 PERFORM pg_advisory_xact_lock(655,1);
 PERFORM 1 FROM daniel_sales.messages m JOIN daniel_sales.contacts c ON c.id=m.contact_id
   WHERE m.id=mid AND m.status='holiday_scheduled' FOR UPDATE OF m,c;
 IF NOT FOUND OR mid IS DISTINCT FROM (SELECT message_id FROM daniel_sales.holiday_2026_due
     WHERE active_owner=worker AND status='holiday_scheduled' ORDER BY ordinal LIMIT 1) THEN RETURN; END IF;
 IF EXISTS(SELECT FROM daniel_sales.messages prior
   WHERE prior.direction='outbound' AND prior.kind IN ('intro','followup') AND
    (prior.status IN ('sending','uncertain') OR (prior.status IN ('sent','simulated') AND
      (coalesce(prior.sent_at,prior.updated_at)>=to_timestamp(floor(extract(epoch FROM now())/900)*900)
       OR coalesce(prior.sent_at,prior.updated_at)>now()-interval '10 minutes')))) THEN RETURN; END IF;
 allowance=least(25,1+floor((extract(hour FROM local_now)*60+extract(minute FROM local_now)-480)*25/720.0)::integer);
 INSERT INTO daniel_sales.daily_limits(local_date,kind) VALUES(d,'intro') ON CONFLICT DO NOTHING;
 SELECT sent_count+reserved_count INTO used FROM daniel_sales.daily_limits
   WHERE local_date=d AND kind='intro' FOR UPDATE;
 IF used>=allowance THEN RETURN; END IF;
 UPDATE daniel_sales.daily_limits SET reserved_count=reserved_count+1 WHERE local_date=d AND kind='intro';
 RETURN QUERY UPDATE daniel_sales.messages SET status='sending',lease_until=now()+interval '3 minutes',
   attempt_count=attempt_count+1,quota_date=d,quota_kind='intro',updated_at=now() WHERE id=mid RETURNING *;
END $$;
