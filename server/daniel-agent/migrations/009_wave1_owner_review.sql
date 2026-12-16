-- Wave 1 is a closed list, not a flag supplied by a draft, model or client.
-- No recipient data or message copy is stored here. Hash the exact UTF-8
-- address, code, subject and body from the reviewed export, separated by LF.
-- Three NULL fingerprints identify the role holds. They have no send path.
CREATE OR REPLACE VIEW daniel_sales.wave1_roster
  (contact_id, account_id, message_id, approval_id, fingerprint) AS VALUES
  ('28825714-4ba6-4a50-9a88-8b3ab92c68b7'::uuid, 'bc3faf42-29b9-4ff1-a24b-78591ad3bad8'::uuid, '38b81592-76cb-4c39-a1e3-b413fe5d9fe7'::uuid, '5f7e4601-3720-4805-9bca-e2dcffac0557'::uuid, NULL::text),
  ('c32d40d7-12b9-4f5c-9f90-103bc7fc54fb'::uuid, '09bb3040-e294-4461-889e-5626b615ad10'::uuid, 'f76d10a8-036d-4b74-bd99-f3d34fbe034f'::uuid, '7f3f89db-c7e2-4a0e-8bc7-2306867e7d26'::uuid, '30ac63cd100cf7bd70af7114e23e276d295e0c75aaffd5e9b1be58a2f7ff1bde'),
  ('54aebdfa-2eef-49e8-be87-ceef3c4d83ba'::uuid, '3c6e9e40-b09b-46a9-a52c-8697ad2d7eb2'::uuid, '48d23f97-77d9-4198-b736-de15a21dd59f'::uuid, '7fb72a8f-818d-4791-a6cb-98f7c8e645fa'::uuid, '94349fd490a0f5d754d50d6ac2e5b1f351c6a039738c6613e38ed3ee039d6880'),
  ('24b2af4f-1378-4ee0-9ffd-f453ee598387'::uuid, '4a9ddd24-d166-4693-a6f4-68d455f93cd1'::uuid, 'f884754d-498f-41e1-8a56-3f97ee0c0bd3'::uuid, '82c42b85-529d-473c-aed4-a5f5b93a59d7'::uuid, '6cf034300e10d3fe084263271380132449b0db3ef33bf1bd862b31b4cf741d9d'),
  ('889a6347-0eca-48bf-a3a6-810f1307a8c6'::uuid, '9840ee9a-c0d0-4f80-a969-d16b12656384'::uuid, 'c0ab1f34-4704-4306-9436-d0650a878f32'::uuid, 'c0d27a75-fcf8-46ce-8239-63f080dd8824'::uuid, '202d8138000a737e09d92fac696853b92718583e64ba5e092721e0a18c229914'),
  ('fc4f365f-6729-40bf-86ee-0e76d34e743b'::uuid, '77cc8251-5c82-4b29-933c-dbffe0a85c70'::uuid, 'c1b2ed73-35b3-4acf-a94c-d4ae61d65342'::uuid, 'daaad135-304f-41f9-b8f8-74c858aa2907'::uuid, '6e2ef9f1f7418d12986004182f98a41de8dd52c95d261aff3c0a99fe55160624'),
  ('de8a82e1-cf81-4653-99a5-89dceeaa113e'::uuid, '9cc232db-43ae-4fc9-91ef-3f2435ec2971'::uuid, '7f0d6375-1781-49ca-ac3c-79c19a07709c'::uuid, 'ae5a7bc4-d3c3-4a1f-a184-5a6ad9d19a14'::uuid, NULL::text),
  ('d348b579-2a39-4c66-8b53-fb93fbce2deb'::uuid, '76fb5579-7c4e-4ac3-b4c8-c0ac69c7e327'::uuid, 'eccb6d45-a03c-4f2a-824f-64aa3728fb3b'::uuid, 'bc11e26b-830a-4970-a452-2eb908e5731b'::uuid, '136a27140ce374f1c5f42ce698e142711b65ef09fcdcf1d8591942262de24b2b'),
  ('daff0677-9c10-4452-b50e-5532c30c0104'::uuid, '54f4a957-9bd6-4b68-8615-67b4156ae2b0'::uuid, '62563acd-059e-412b-b751-e50f0dcf6dbc'::uuid, '4ff73e95-c9c7-4165-b904-ff03acdc2086'::uuid, '7e17e66a4641db82c43f8b4f81f0a648a2c267539b61a34716bf033e65024b11'),
  ('04352548-87ab-4c63-9fbc-766ee79b5cce'::uuid, '4a33a2a6-9a62-42ef-a020-d2dde585dae6'::uuid, 'd5492451-abf7-4ee0-a26d-40ede9c91e83'::uuid, '4c4c218b-5c41-40dc-b4f7-9418d446f5b3'::uuid, '68a04701d59e8cccdcc62df1fe36bbcf133430a5c0902d868d8277401a666be9'),
  ('b7a75e39-ecaf-4f5d-b99f-049748337883'::uuid, '17085d82-44a6-4a33-b512-9ad0b0017e9e'::uuid, 'e8c203e7-01cf-46f1-9df8-5b07a72b1c4c'::uuid, 'd725b3dd-23fc-412e-b004-caaf70844f45'::uuid, 'd8751794d05951ba02bb4cff33388c1beb056847d9f02e92b0848eda86f0f466'),
  ('1bac926a-3c42-49e6-bf8f-653739b6bd1d'::uuid, '7f305b6c-b71a-4985-bad5-a294b80d5a18'::uuid, 'ca92ef4f-40c6-4836-adeb-0e87c36486fb'::uuid, '095d1779-a18e-4684-9c00-4da9d1209229'::uuid, 'a172360837e9c3fddecc2383cb4588c62b9ad81637dc78666a8f13dab12aa570'),
  ('fb9037b8-9404-4b14-baad-99c54daf66e4'::uuid, '6e8ff5af-c3e8-4c4d-88dc-cafa972b077b'::uuid, 'f17bcd1f-8c60-46e7-a44b-6590c591f1aa'::uuid, '9af31ce2-b822-4a7c-bd4c-8d5e418b39ce'::uuid, 'ec72a6f72967b19f1d5a5f5ad9a3b524caa793213efae57b30a3b1d1e791a707'),
  ('d445af76-7d3a-4c68-b360-c15137e0b58e'::uuid, '88c444a7-6e40-4f9a-9d2e-3301f4e10ef1'::uuid, '808f6b78-7ffe-4e00-8e01-d48f737429fa'::uuid, '04d00ad0-c6e9-42d3-90b7-bd1ef706b3e3'::uuid, '4e335a6fc29df37ba72eaab53a38483da10cd1b1bf86f76cf8afff4d111af344'),
  ('a044eefe-08dc-4b65-93dd-d2f1dc759dc5'::uuid, '17ad8554-ba20-45c3-a8d0-f2afab792dec'::uuid, '5301871d-47fe-44aa-adca-1635089c17ba'::uuid, 'a8c63245-6a00-43f3-a7f1-1f1332ceea25'::uuid, 'e3b30d9ec58e78de54725b74cdbad3b0f8108b3433c0ce9dcf79fdb9de39f132'),
  ('ff2fdf4f-499a-4fbf-8162-dcef178fdba6'::uuid, 'c41719b8-1d3f-4529-a738-7c6d3023af3e'::uuid, '6145a6dc-35d9-4fa8-a250-cba1c50a136d'::uuid, '19098609-219b-46c2-810e-7b349844b0fb'::uuid, '19a32769c68cacd81cc79b5cde91b58439a325e9961fb113e62f9dc081180d0d'),
  ('754b430a-4d64-48f3-955f-c7c8d3e07014'::uuid, '9c3a005e-3fc9-4f04-ae27-70a98cbe84f9'::uuid, '12b7e100-ba36-4849-9f22-99c77c6e506f'::uuid, 'da082bea-4524-4e11-bd4b-e0e3c97149e0'::uuid, 'ede82fb477999a48a16df719b2f5f1d55a05050c4c84d5c63a1afd52c9e3ddea'),
  ('50a7a223-e415-45e5-ae33-63d17e9a3969'::uuid, 'e4801ad8-08fa-443b-933c-0a20d3c70691'::uuid, '256e0963-c701-4699-8952-f9053a0f5a87'::uuid, '47890e90-7a97-4148-b20c-4eec97f9e934'::uuid, 'd5ff5d94a23a3c8c454bcf235658716e9235b9a620469fc4504a386f92b8841b'),
  ('f4a2d41e-8f1a-4426-8fe3-adcbe5661375'::uuid, '379c9bca-f2f1-4e5d-b4f8-69f4e2b08172'::uuid, '3fc68f71-a3d3-44fe-983f-4eb69f084598'::uuid, '67e0df75-2cda-428c-9232-e70536a86f51'::uuid, '54cf4dfc3af71624a5f656859d8d96b1a18f350ad2cd949a365a2298446aa44e'),
  ('e81ba193-1694-4047-980b-7f6f1057a55a'::uuid, '1e7d4441-91cd-4bfa-9678-8b6d4fb3c1ed'::uuid, '95c7f322-e0d3-4e2e-8f3b-82ce240563cd'::uuid, '69130ab6-01da-40c3-ba44-b091f39de0bd'::uuid, '175847500ff40ff04d42a9900e2a0afd86ec8887de3876d9ce88aa89af34e2ac'),
  ('4b3001ba-baf8-4b4b-a393-b4d3b991f906'::uuid, '381fece6-0843-4ea2-84a8-2ff4fd4d0a97'::uuid, 'e533a69b-67ba-43ec-ab7c-93a5487e4dbd'::uuid, '8487d8c0-c2c3-491b-beb8-a7a74d20ed00'::uuid, '3e23c7ef3ffb76c1489a210ba79a43d2bc50e7e686582d7f9204e1dbafb67395'),
  ('7848bd83-ca3e-4be8-b4bb-307af83fbb2c'::uuid, 'a30676cd-2f74-4281-b6b4-54a6dd0ea14f'::uuid, '788c99fc-e1f7-432a-a5d9-7b496d6f21a7'::uuid, '70499ee3-fe1d-4d02-a95f-cd4addf8cd90'::uuid, NULL::text),
  ('ed1612f8-4812-4e5c-a45e-8bff23c63e6b'::uuid, 'efb102a8-3d98-402b-b654-2f379b830a03'::uuid, '3c93d01e-d8fa-4d87-ba8d-9a2b53e1aa97'::uuid, '47bf53f8-9ee3-4627-b41d-6d515180d891'::uuid, '6bbd84ba48f22e19909a693d01fbd81e29f73780e5613be20405dc6e256277d3'),
  ('3e0d3053-59eb-48dd-9124-435ff1e8bc46'::uuid, 'e404edf1-5142-4adb-8304-04915de3f424'::uuid, 'b773f936-3505-4071-bfb7-33fb0f162189'::uuid, 'ba97d98a-56c7-4833-8061-754a3412c982'::uuid, '10690cefb668f2321e10b8201aa0268b14233cd3818564348321f84a349eddaa'),
  ('1cfbc736-28a1-4083-9a71-c12f6dd944e1'::uuid, '5b3398a7-7c5b-4572-8824-588cb3550965'::uuid, '74e7c57f-138b-4361-997c-e80ba3164014'::uuid, '88f7ce3d-ba93-4219-942a-b8b34eee0de4'::uuid, '7a153df4113e3f4841f4797a945aaa35d4d0a33946a9ac722b218b5ec96c616d'),
  ('14ea0267-ffd7-4026-9c69-cac130efa1c6'::uuid, 'af4cd13d-a073-440f-a51a-97e281cb08eb'::uuid, '69bbcffe-fab9-45de-a6dc-9409a83702f8'::uuid, '7198f2ef-00e4-4867-9727-b16d724f3de1'::uuid, 'e2f19ccf792573062ca3ea9215157ef9cbbd275bc98703939503d3f6bdaa29d7'),
  ('2130610d-39a3-4898-a11e-674eb05615db'::uuid, '129e801b-5da4-45d4-81d4-6814be516fe7'::uuid, 'a9b0d3ee-af4b-4cb7-b33c-97012babec2a'::uuid, 'ebf03b18-94f1-4d77-bc32-fdc8b2e50777'::uuid, '44e2200ebcffb880c6792677920c406bab1775826bed9c55a2de142c483cfb73'),
  ('9388b2f9-bf1b-4902-95bf-49dcac42011e'::uuid, '4a21427b-8e66-414a-8424-be13fdbe5c28'::uuid, '3b38a511-2a61-437f-95e8-afbba8eea63e'::uuid, 'a88a030a-5cff-44f6-9a9c-8e0131e6b538'::uuid, '98fa99feaf32072183eea9746f4d74c33ba7ecbc8e13155e4abaf2117ebe2be4'),
  ('a3dbff34-ef54-4749-b82e-fbfdb80dbe3c'::uuid, 'fee57720-cf47-471d-a250-2848bb5f14e5'::uuid, '07fef321-d300-438f-893d-e83d2fdb6b5d'::uuid, 'a368543b-18ee-4df5-b5d2-1336f5997f53'::uuid, '1d2dc0bfc7bc782ecb90ff39062b49f966f222b6fdb31c7bef0ebc935e96de5f'),
  ('22d18c44-37f7-488b-9c48-bee9bbba8687'::uuid, '3674e122-9295-43ac-965d-4db0786da71b'::uuid, '0b81878d-d7ab-4c9e-9380-124912bc673a'::uuid, '8677fecb-f978-44fa-8ae9-c5cb5884f001'::uuid, '3185a18dc1711eeb3d611a6a52eb7b901497d338421eeabe2884f23daa103e21'),
  ('99b95730-6057-4dd7-8fa0-91f1993dbb94'::uuid, '6006fabd-c3d4-440a-ad38-57df34b4560f'::uuid, '3f0d6101-8a9b-43f2-a804-7b97035731a2'::uuid, '39172c1c-cb9b-46a2-aef7-9b7f25904867'::uuid, '761d9da7e8f3e69f43f7d4ae193d45e7b81735828d787ec417e6584d0fabe120');

ALTER TABLE daniel_sales.settings ADD COLUMN IF NOT EXISTS wave1_armed_at timestamptz;
ALTER TABLE daniel_sales.settings ADD COLUMN IF NOT EXISTS wave1_active boolean NOT NULL DEFAULT false;

-- The existing approvals and their two original audit events are evidence.
-- Preserve the Brad staging labels, drafts, source research and AI fields.
CREATE OR REPLACE VIEW daniel_sales.wave1_reviewed AS
SELECT r.* FROM daniel_sales.wave1_roster r
JOIN daniel_sales.messages m ON m.id=r.message_id AND m.contact_id=r.contact_id
JOIN daniel_sales.contacts c ON c.id=r.contact_id AND c.account_id=r.account_id
JOIN daniel_sales.accounts a ON a.id=c.account_id
JOIN daniel_sales.opportunities o ON o.id=m.opportunity_id AND o.account_id=a.id
JOIN daniel_sales.approvals p ON p.id=r.approval_id AND p.message_id=m.id AND p.opportunity_id=o.id
WHERE r.fingerprint IS NOT NULL AND a.outreach_campaign='schools-2027' AND a.segment='Education'
  AND m.kind='intro' AND m.direction='outbound' AND m.thread_key IS NULL AND m.reply_to_id IS NULL
  AND m.ai_metadata->>'generation_contract' IS NULL AND m.body=m.ai_metadata->>'outreach_rendered_body'
  AND m.ai_metadata->'outreach_offer' @> jsonb_build_object('offer_type','school','status','issued',
        'account_id',a.id,'contact_id',c.id,'business_name',a.name)
  AND m.approved_at=p.decided_at AND m.approved_by=p.decided_by AND p.decision='approved'
  AND p.decided_by='Codex · Brandon-authorized Wave 1 decision'
  AND (p.decided_at AT TIME ZONE 'America/New_York')::date=DATE '2026-12-15'
  AND p.proposal_json @> jsonb_build_object('kind','intro','confirm_role',false,'review_only',true,
        'subject',m.subject,'body',m.body)
  AND r.fingerprint=encode(sha256(convert_to(c.email||chr(10)||(m.ai_metadata->'outreach_offer'->>'code')
        ||chr(10)||m.subject||chr(10)||m.body,'UTF8')),'hex')
  AND EXISTS (SELECT 1 FROM daniel_sales.audit_events e
    WHERE e.entity_type='message' AND e.entity_id=m.id::text AND e.event_type='approval_requested'
      AND e.metadata_json @> '{"manual_staging":true,"campaign":"schools-2027","wave":1,"confirm_role":false}'::jsonb)
  AND EXISTS (SELECT 1 FROM daniel_sales.audit_events e
    WHERE e.entity_type='approval' AND e.entity_id=p.id::text AND e.event_type='approved'
      AND e.actor=p.decided_by AND e.created_at=p.decided_at
      AND e.metadata_json @> jsonb_build_object('message_id',m.id,'reviewed_recipient',c.email,
          'reviewed_code',m.ai_metadata->'outreach_offer'->>'code','campaign','schools-2027','wave',1,
          'reviewed_sha256',encode(sha256(convert_to(m.subject||chr(10)||m.body,'UTF8')),'hex')));

-- Append the actual human review history only for matching existing decisions.
-- This event is not a generation contract or a model review.
INSERT INTO daniel_sales.audit_events(entity_type,entity_id,event_type,actor,metadata_json)
SELECT 'approval',r.approval_id::text,'wave1_owner_review','Codex',
  jsonb_build_object('source','manual_staging','reviewer','Maren','accepted_by','Brandon',
                     'accepted_on','2026-12-15','fingerprint',r.fingerprint)
FROM daniel_sales.wave1_reviewed r
WHERE NOT EXISTS (SELECT 1 FROM daniel_sales.audit_events e
  WHERE e.entity_type='approval' AND e.entity_id=r.approval_id::text AND e.event_type='wave1_owner_review');

-- Content eligibility is observable while paused. The claim below additionally
-- requires a live activation, time window, quota, pacing and all normal checks.
CREATE OR REPLACE FUNCTION daniel_sales.wave1_policy(mid uuid)
RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
  s daniel_sales.settings;
BEGIN
  SELECT * INTO s FROM daniel_sales.settings WHERE id=1;
  IF NOT FOUND THEN RETURN 'hold'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM daniel_sales.messages m
    LEFT JOIN daniel_sales.contacts c ON c.id=m.contact_id
    JOIN daniel_sales.wave1_roster r ON r.message_id=m.id OR r.contact_id=m.contact_id OR r.account_id=c.account_id
    WHERE m.id=mid
  ) THEN
    RETURN CASE WHEN s.wave1_active THEN 'hold' ELSE 'standard' END;
  END IF;
  IF s.outreach_scope='schools_only' AND s.schools_intro_enabled AND NOT s.cold_outreach_paused
    AND NOT s.auto_prospect AND NOT s.auto_followup AND NOT s.auto_reply AND s.reply_mode='manual_only'
    AND s.required_draft_contract='daniel-strict-metadata-20261102'
    AND s.outreach_pacing_enabled AND s.intro_daily_limit BETWEEN 1 AND 25
    AND now()<'2027-07-01 04:00:00+00'::timestamptz
    AND EXISTS (
      SELECT 1 FROM daniel_sales.wave1_reviewed r
      JOIN daniel_sales.messages m ON m.id=r.message_id
      JOIN daniel_sales.contacts c ON c.id=r.contact_id
      JOIN daniel_sales.opportunities o ON o.id=m.opportunity_id
      JOIN daniel_sales.audit_events e ON e.entity_type='approval' AND e.entity_id=r.approval_id::text
        AND e.event_type='wave1_owner_review'
        AND e.metadata_json @> jsonb_build_object('source','manual_staging','reviewer','Maren',
             'accepted_by','Brandon','accepted_on','2026-12-15','fingerprint',r.fingerprint)
      WHERE r.message_id=mid AND m.sent_at IS NULL AND m.provider_message_id IS NULL
        AND ((m.status='queued' AND m.attempt_count=0) OR (m.status='sending' AND m.attempt_count=1))
        AND c.suppressed_at IS NULL AND c.verified_source_url LIKE 'https://%'
        AND o.stage NOT IN ('won','lost','do_not_contact')
        AND NOT EXISTS (SELECT 1 FROM daniel_sales.suppressions x WHERE lower(x.email)=lower(c.email))
        AND NOT EXISTS (SELECT 1 FROM daniel_sales.contacts peer WHERE peer.account_id=c.account_id AND peer.replied_at IS NOT NULL)
    ) THEN RETURN 'owner';
  END IF;
  RETURN 'hold';
END $$;

-- A role hold must not become an approval even through an accidental UI click.
CREATE OR REPLACE FUNCTION daniel_sales.guard_wave1_hold() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.decision='approved' AND EXISTS (
    SELECT 1 FROM daniel_sales.wave1_roster r WHERE r.fingerprint IS NULL
      AND (r.approval_id=NEW.id OR r.message_id=NEW.message_id)
  ) THEN RAISE EXCEPTION 'Wave 1 confirm-role hold remains in effect'; END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER guard_wave1_hold BEFORE INSERT OR UPDATE OF decision,message_id
ON daniel_sales.approvals FOR EACH ROW EXECUTE FUNCTION daniel_sales.guard_wave1_hold();

-- Arming is a separate, explicit production operation after verification.
-- A later settings edit invalidates the arm. Only the Dec 16 ET window may
-- consume it, under the worker lease. No migration arms or resumes a site.
CREATE OR REPLACE FUNCTION daniel_sales.wave1_ready() RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT (SELECT count(*) FROM daniel_sales.wave1_roster WHERE fingerprint IS NOT NULL)=28
    AND (SELECT count(*) FROM daniel_sales.wave1_roster WHERE fingerprint IS NULL)=3
    AND (SELECT count(*) FROM daniel_sales.wave1_roster r
         JOIN daniel_sales.messages m ON m.id=r.message_id
         WHERE r.fingerprint IS NOT NULL AND m.status='queued' AND m.due_at<=now()
           AND daniel_sales.wave1_policy(m.id)='owner')=28
    AND (SELECT count(*) FROM daniel_sales.wave1_roster r
         JOIN daniel_sales.approvals p ON p.id=r.approval_id AND p.message_id=r.message_id
         JOIN daniel_sales.messages m ON m.id=r.message_id AND m.contact_id=r.contact_id
         WHERE r.fingerprint IS NULL AND p.decision='pending' AND p.proposal_json->>'confirm_role'='true'
           AND m.status='pending_approval' AND m.approved_at IS NULL AND m.sent_at IS NULL
           AND m.attempt_count=0 AND m.provider_message_id IS NULL)=3
    AND NOT EXISTS (SELECT 1 FROM daniel_sales.messages m
      WHERE m.direction='outbound' AND (m.status IN ('sending','uncertain') OR
        (m.status='queued' AND NOT EXISTS (SELECT 1 FROM daniel_sales.wave1_roster r WHERE r.message_id=m.id))))
$$;

CREATE OR REPLACE FUNCTION daniel_sales.start_wave1() RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE local_now timestamp := now() AT TIME ZONE 'America/New_York';
BEGIN
  IF local_now::date<>DATE '2026-12-16' OR local_now::time<time '08:00' OR local_now::time>=time '20:00'
    THEN RETURN false; END IF;
  PERFORM 1 FROM daniel_sales.settings WHERE id=1 AND paused AND NOT wave1_active
    AND wave1_armed_at=updated_at AND intro_daily_limit=25 FOR UPDATE;
  IF NOT FOUND OR NOT daniel_sales.wave1_ready() THEN RETURN false; END IF;
  UPDATE daniel_sales.settings SET paused=false,wave1_active=true,wave1_armed_at=NULL,updated_at=now() WHERE id=1;
  INSERT INTO daniel_sales.audit_events(entity_type,entity_id,event_type,actor)
    VALUES ('settings','1','wave1_started','daniel-worker');
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION daniel_sales.finish_wave1() RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE sent_total integer;
BEGIN
  PERFORM 1 FROM daniel_sales.settings WHERE id=1 AND wave1_active FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT count(*) INTO sent_total FROM daniel_sales.wave1_roster r
    JOIN daniel_sales.messages m ON m.id=r.message_id WHERE r.fingerprint IS NOT NULL
      AND m.status='sent' AND m.sent_at IS NOT NULL AND m.provider_message_id IS NOT NULL;
  -- Leave uncertain deliveries to normal reconciliation. Never retry a send.
  IF sent_total<28 AND NOT EXISTS (
    SELECT 1 FROM daniel_sales.wave1_roster r LEFT JOIN daniel_sales.messages m ON m.id=r.message_id
    WHERE r.fingerprint IS NOT NULL AND (m.id IS NULL OR m.status NOT IN ('queued','sending','uncertain','sent')
      OR (m.status='queued' AND daniel_sales.wave1_policy(m.id)<>'owner'))
  ) THEN RETURN false; END IF;
  UPDATE daniel_sales.settings SET paused=true,wave1_active=false,wave1_armed_at=NULL,updated_at=now() WHERE id=1;
  INSERT INTO daniel_sales.audit_events(entity_type,entity_id,event_type,actor,metadata_json)
    VALUES ('settings','1','wave1_paused','daniel-worker',jsonb_build_object('sent',sent_total,'complete',sent_total=28));
  RETURN true;
END $$;

-- Same atomic claim as 008, adding an owner-only condition at the contract
-- gate. No exception to the clock, pace, limits, suppression or reply checks.
CREATE OR REPLACE FUNCTION daniel_sales.claim_dispatch_message(mid uuid, quota_limit integer, test_recipient text DEFAULT NULL) RETURNS SETOF daniel_sales.messages LANGUAGE plpgsql AS $$
DECLARE
 policy text;
 m daniel_sales.messages;
 c daniel_sales.contacts;
 s daniel_sales.settings;
 k text;
 d date;
 used integer;
 cap integer;
 allowance integer;
 local_now timestamp;
 elapsed_minutes integer;
 slot_start timestamptz;
BEGIN
 PERFORM pg_advisory_xact_lock(655,1);
 SELECT * INTO m FROM daniel_sales.messages WHERE id=mid FOR UPDATE;
 IF m.id IS NULL OR m.status<>'queued' OR m.due_at>now() OR m.approved_at IS NULL THEN RETURN; END IF;
 IF m.kind='reply' OR m.kind NOT IN ('intro','followup') THEN RETURN; END IF;
 SELECT * INTO s FROM daniel_sales.settings WHERE id=1;
 IF s.id IS NULL OR s.paused OR s.cold_outreach_paused OR s.auto_reply OR s.reply_mode<>'manual_only' THEN RETURN; END IF;
 IF (m.kind='intro' AND NOT (s.auto_prospect OR (s.outreach_scope='schools_only' AND s.schools_intro_enabled))) OR (m.kind='followup' AND NOT s.auto_followup) THEN RETURN; END IF;
 SELECT * INTO c FROM daniel_sales.contacts WHERE id=m.contact_id FOR UPDATE;
 IF s.outreach_scope='schools_only' AND NOT EXISTS (SELECT 1 FROM daniel_sales.accounts a WHERE a.id=c.account_id AND a.outreach_campaign='schools-2027' AND lower(btrim(a.segment))='education') THEN RETURN; END IF;
 IF c.id IS NULL OR c.suppressed_at IS NOT NULL
    OR EXISTS(SELECT 1 FROM daniel_sales.suppressions WHERE email=lower(c.email))
    OR EXISTS(SELECT 1 FROM daniel_sales.contacts peer WHERE peer.account_id=c.account_id AND peer.replied_at IS NOT NULL)
    OR (test_recipient IS NOT NULL AND lower(c.email)<>lower(test_recipient)) THEN
  UPDATE daniel_sales.messages SET status='blocked',error='Contact suppressed, account replied, or test recipient mismatch',updated_at=now() WHERE id=mid;
  RETURN;
 END IF;
 IF EXISTS(SELECT 1 FROM daniel_sales.opportunities WHERE id=m.opportunity_id AND stage IN ('won','lost','do_not_contact')) THEN RETURN; END IF;
 policy=daniel_sales.wave1_policy(mid);
 IF policy='hold' THEN RETURN; END IF;
 IF policy='owner' THEN
  IF NOT s.wave1_active OR test_recipient IS NOT NULL THEN RETURN; END IF;
 ELSIF s.required_draft_contract IS NOT NULL AND m.ai_metadata->>'generation_contract' IS DISTINCT FROM s.required_draft_contract THEN
  RETURN;
 END IF;
 local_now=now() AT TIME ZONE 'America/New_York';
 IF extract(isodow FROM local_now)>5 OR local_now::time<time '08:00' OR local_now::time>=time '20:00' THEN RETURN; END IF;
 k=m.kind;d=local_now::date;
 cap=CASE WHEN k='intro' THEN least(s.intro_daily_limit,25) ELSE least(s.followup_daily_limit,15) END;
 IF cap<=0 THEN RETURN; END IF;
 elapsed_minutes=extract(hour FROM local_now)::integer*60+extract(minute FROM local_now)::integer-480;
 allowance=cap;
 IF s.outreach_pacing_enabled THEN
  allowance=least(cap,1+floor(elapsed_minutes*cap/720.0)::integer);
  slot_start=to_timestamp(floor(extract(epoch FROM now())/900)*900);
  -- One combined introduction/follow-up claim per slot. Also maintain a
  -- ten-minute minimum gap across slot boundaries; missed slots never turn
  -- into a catch-up burst. Uncertain deliveries conservatively occupy space.
  IF EXISTS(SELECT 1 FROM daniel_sales.messages prior
    WHERE prior.direction='outbound' AND prior.kind IN ('intro','followup')
      AND prior.status IN ('sending','uncertain','sent','simulated')
      AND ((coalesce(prior.sent_at,prior.updated_at)>=slot_start
        AND coalesce(prior.sent_at,prior.updated_at)<slot_start+interval '15 minutes')
        OR coalesce(prior.sent_at,prior.updated_at)>now()-interval '10 minutes')) THEN RETURN; END IF;
 END IF;
 INSERT INTO daniel_sales.daily_limits(local_date,kind) VALUES(d,k) ON CONFLICT DO NOTHING;
 SELECT sent_count+reserved_count INTO used FROM daniel_sales.daily_limits WHERE local_date=d AND kind=k FOR UPDATE;
 IF used>=allowance THEN RETURN; END IF;
 UPDATE daniel_sales.daily_limits SET reserved_count=reserved_count+1 WHERE local_date=d AND kind=k;
 RETURN QUERY UPDATE daniel_sales.messages SET status='sending',lease_until=now()+interval '3 minutes',attempt_count=attempt_count+1,quota_date=d,quota_kind=k,updated_at=now() WHERE id=mid RETURNING *;
END $$;

-- Existing restricted deployments predate the new views. New environments
-- get access through the original post-migration provisioning step.
DO $$
DECLARE runtime_role text;
BEGIN
  FOR runtime_role IN SELECT rolname FROM pg_roles
    WHERE rolname IN ('daniel_production_runtime','daniel_preview_app')
      AND has_schema_privilege(rolname,'daniel_sales','USAGE')
  LOOP
    EXECUTE format('GRANT SELECT ON daniel_sales.wave1_roster, daniel_sales.wave1_reviewed TO %I',runtime_role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION daniel_sales.wave1_policy(uuid), daniel_sales.wave1_ready(), daniel_sales.start_wave1(), daniel_sales.finish_wave1() TO %I',runtime_role);
  END LOOP;
END $$;
