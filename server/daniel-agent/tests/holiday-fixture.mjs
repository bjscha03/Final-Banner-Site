import {readFile} from 'node:fs/promises';
import {statements} from '../migrate.mjs';
import {DRAFT_CONTRACT} from '../recovery-policy.mjs';
import {createTestDatabase} from './test-database.mjs';

// PGlite only. Recreate Indiana's launch state, then exercise the actual
// holiday SQL on a synthetic roster with the fixture's controllable clock.
export async function fixture(t) {
  const f = await createTestDatabase({
    clock: '2026-12-20T16:00:00Z', pacing: true, strictContract: DRAFT_CONTRACT,
  });
  t.after(() => f.close());
  const {sql} = f;
  const apply = source => sql.transaction(statements(source).map(s => sql(s)));
  await apply(`
    ALTER TABLE daniel_sales.settings ADD COLUMN wave2_active boolean NOT NULL DEFAULT false,
      ADD COLUMN wave2_armed_at timestamptz;
    UPDATE daniel_sales.settings SET paused=true, auto_prospect=false, auto_followup=false,
      outreach_scope='schools_only', schools_intro_enabled=true, wave1_armed_at=now(),
      wave2_armed_at=now(), updated_at=now() WHERE id=1;
    INSERT INTO daniel_sales.mailbox(id,email,encrypted_refresh_token)
      VALUES(1,'sender@fixture.test','fixture-token');
    ALTER TABLE public.discount_codes ADD COLUMN IF NOT EXISTS status text DEFAULT 'unused';
    CREATE TABLE daniel_sales.wave2_roster AS
      SELECT gen_random_uuid() AS message_id, n FROM generate_series(1,23) n;
    INSERT INTO daniel_sales.messages(id,direction,kind,status,idempotency_key,approved_at,approved_by)
      SELECT message_id,'outbound','intro','queued','indiana:'||n,now(),'fixture'
      FROM daniel_sales.wave2_roster;
    CREATE OR REPLACE FUNCTION daniel_sales.start_wave1() RETURNS boolean
      LANGUAGE sql AS $$ SELECT false $$;
  `);
  await apply(await readFile(new URL('../holiday-2026.sql',import.meta.url),'utf8'));

  await apply(`
    CREATE TABLE daniel_test.business AS
      SELECT n AS ordinal,gen_random_uuid() AS message_id,gen_random_uuid() AS approval_id,
        gen_random_uuid() AS account_id,gen_random_uuid() AS contact_id,gen_random_uuid() AS oid,
        'Business '||n AS company,'office'||n||'@fixture.test' AS email,
        CASE WHEN n<=9 THEN 'Church' ELSE 'Restaurant/Bar' END AS segment,
        'Holiday banner '||n AS subject,
        'Codex · Brandon-authorized holiday-2026 decision' AS actor
      FROM generate_series(1,35) n;
    INSERT INTO daniel_sales.accounts(id,name,segment)
      SELECT account_id,company,segment FROM daniel_test.business;
    INSERT INTO daniel_sales.contacts(id,account_id,email,verified_source_url)
      SELECT contact_id,account_id,email,'https://fixture.test' FROM daniel_test.business;
    INSERT INTO daniel_sales.opportunities(id,account_id,next_action,next_action_at)
      SELECT oid,account_id,'Review',now() FROM daniel_test.business;
    SELECT ob.id FROM daniel_test.business b CROSS JOIN LATERAL
      public.issue_outreach_business_code(b.account_id,b.contact_id,b.company) ob;
    CREATE TABLE daniel_test.holiday AS
      SELECT d.*,encode(sha256(convert_to(email||chr(10)||code||chr(10)||subject||chr(10)||body,'UTF8')),'hex')
        AS fingerprint FROM (
        SELECT b.*,ob.id AS offer_id,ob.code,to_jsonb(ob) AS offer,
          'Hello from fixture '||b.ordinal||chr(10)||chr(10)||'Your code: '||ob.code||
          ' — 25% off your first banner.' AS body
        FROM daniel_test.business b JOIN public.outreach_business_codes ob USING(account_id,contact_id)
      ) d;
    INSERT INTO daniel_sales.messages(id,contact_id,opportunity_id,direction,idempotency_key,
        rfc_message_id,kind,status,subject,body,ai_metadata,approved_by,approved_at,due_at)
      SELECT message_id,contact_id,oid,'outbound','holiday-2026:intro:'||contact_id,
        '<daniel.'||message_id||'@bannersonthefly.com>','intro','holiday_scheduled',subject,body,
        jsonb_build_object('batch','holiday-2026','manual_staging',true,'review_only',true,
          'outreach_offer',offer,'outreach_rendered_body',body),
        actor,now(),CASE WHEN ordinal<=2 THEN '2026-12-21T13:00Z'::timestamptz
          WHEN ordinal<=27 THEN '2026-12-22T13:00Z'::timestamptz ELSE '2026-12-23T13:00Z'::timestamptz END
      FROM daniel_test.holiday;
    INSERT INTO daniel_sales.approvals(id,message_id,opportunity_id,request_type,proposal_json,
        decision,decided_by,decided_at)
      SELECT approval_id,message_id,oid,'outbound_message',
        jsonb_build_object('batch','holiday-2026','kind','intro','recipient',email,'subject',subject,
          'body',body,'business_code',code,'company',company,'segment',segment),
        'approved',actor,now() FROM daniel_test.holiday;
    INSERT INTO daniel_sales.audit_events(entity_type,entity_id,event_type,actor,metadata_json,created_at)
      SELECT 'approval',approval_id::text,'approved',actor,
        jsonb_build_object('message_id',message_id,'contact_id',contact_id,'account_id',account_id,
          'reviewed_recipient',email,'reviewed_code',code,'offer_id',offer_id,'campaign','holiday-2026',
          'batch','holiday-2026','checkout_campaign','daniel-business-25-v1','source','manual_staging',
          'accepted_by','Brandon','accepted_on','2026-12-20','fingerprint',fingerprint),now()
      FROM daniel_test.holiday;
    INSERT INTO daniel_sales.holiday_2026_roster(ordinal,message_id,approval_id,account_id,contact_id,
        offer_id,fingerprint)
      SELECT ordinal,message_id,approval_id,account_id,contact_id,offer_id,fingerprint FROM daniel_test.holiday;
    INSERT INTO daniel_sales.holiday_2026_control(id,armed_at,armed) VALUES(1,now(),true);
  `);

  async function completeIndiana() {
    await apply(`
      UPDATE daniel_sales.messages m SET status='sent',provider_message_id='school-'||r.n,
        sent_at='2026-12-21T13:00Z'::timestamptz+(r.n-1)*interval '29 minutes',
        quota_kind='intro',quota_date='2026-12-21',attempt_count=1
        FROM daniel_sales.wave2_roster r WHERE m.id=r.message_id;
      INSERT INTO daniel_sales.daily_limits(local_date,kind,sent_count) VALUES('2026-12-21','intro',23);
      UPDATE daniel_sales.settings SET paused=true,wave1_armed_at=NULL,wave2_armed_at=NULL,
        wave1_active=false,wave2_active=false,updated_at=now() WHERE id=1;
      INSERT INTO daniel_sales.audit_events(entity_type,entity_id,event_type,actor,metadata_json,created_at)
        VALUES('settings','1','wave2_paused','daniel-worker','{"sent":23,"complete":true}',now());
    `);
  }
  return {...f,completeIndiana};
}
