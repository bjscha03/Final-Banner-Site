import { BUSINESS_CAMPAIGN, COMBINED_SCOPE, reviewedScopes } from './schools-policy.mjs';
import { controlsSnapshot } from './outreach-controls.mjs';
import { fail, uuid } from './validation.mjs';

// The session and same-origin checks live in api.mjs. A scope review is
// separate from execution changes. It must still match the reviewed state
// when the database takes the lock, even if two admins click at once.
function exactFields(input, fields) {
  if (Object.keys(input).length !== fields.length || fields.some(key => !Object.hasOwn(input,key)))
    fail('Review this campaign change separately from execution settings.',400);
}
const locked = () => fail('Refresh and review the current campaign. Daniel must be paused with automation off and no active or armed campaign.',409);

export async function setOutreachScope(sql,input,actor) {
  exactFields(input,['outreach_scope','expected_outreach_scope']);
  const {outreach_scope:next,expected_outreach_scope:previous}=input;
  if (!reviewedScopes.includes(next) || !reviewedScopes.includes(previous) || next===previous)
    fail('Choose a different reviewed scope. Only schools or schools and corporate are available.',400);
  const [updated] = await sql`WITH changed AS (
    UPDATE daniel_sales.settings s SET outreach_scope=${next},updated_at=clock_timestamp()
    WHERE id=1 AND outreach_scope=${previous}
      AND paused AND NOT auto_prospect AND NOT auto_followup AND NOT auto_reply
      AND reply_mode='manual_only' AND NOT wave1_active AND wave1_armed_at IS NULL
      AND NOT coalesce((to_jsonb(s)->>'wave2_active')::boolean,false)
      AND to_jsonb(s)->>'wave2_armed_at' IS NULL
      AND NOT EXISTS (SELECT 1 FROM daniel_sales.worker_locks WHERE name='worker' AND expires_at>now())
      AND NOT EXISTS (SELECT 1 FROM daniel_sales.runs WHERE status IN ('running','queued'))
    RETURNING *
  ), logged AS (
    INSERT INTO daniel_sales.audit_events(entity_type,entity_id,event_type,actor,metadata_json)
    SELECT 'settings','1','outreach_scope_changed_while_paused',${actor},
      jsonb_build_object('from',${previous}::text,'to',outreach_scope) FROM changed RETURNING id
  ) SELECT changed.* FROM changed,logged`;
  if (!updated) locked();
  return {ok:true,settings:updated,controls:controlsSnapshot(updated)};
}

// Only an explicit assignment to an unmarked, researched business is
// supported. Never move schools, previous waves, or accounts with approvals.
export async function assignBusinessCampaign(sql,input,actor) {
  exactFields(input,['account_id','outreach_campaign']);
  const id=uuid(input.account_id);
  if(input.outreach_campaign!==BUSINESS_CAMPAIGN)fail('Select the business campaign.',400);
  const [assigned] = await sql`WITH policy AS (
    SELECT s.id FROM daniel_sales.settings s WHERE id=1 AND paused
      AND outreach_scope IN ('schools_only','schools_and_corporate')
      AND NOT auto_prospect AND NOT auto_followup AND NOT auto_reply AND reply_mode='manual_only'
      AND NOT wave1_active AND wave1_armed_at IS NULL
      AND NOT coalesce((to_jsonb(s)->>'wave2_active')::boolean,false)
      AND to_jsonb(s)->>'wave2_armed_at' IS NULL
      AND NOT EXISTS (SELECT 1 FROM daniel_sales.worker_locks WHERE name='worker' AND expires_at>now())
      AND NOT EXISTS (SELECT 1 FROM daniel_sales.runs WHERE status IN ('running','queued'))
    FOR UPDATE
  ), candidate AS (
    SELECT a.id,c.id AS contact_id FROM policy,daniel_sales.accounts a
      JOIN daniel_sales.contacts c ON c.account_id=a.id
      JOIN daniel_sales.opportunities o ON o.account_id=a.id
    WHERE a.id=${id} AND a.outreach_campaign IS NULL
      AND daniel_sales.campaign_eligible(${COMBINED_SCOPE},${BUSINESS_CAMPAIGN},a.segment)
      AND o.stage='researched' AND c.suppressed_at IS NULL AND c.replied_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM daniel_sales.contacts p WHERE p.account_id=a.id AND p.id<>c.id)
      AND NOT EXISTS (SELECT 1 FROM daniel_sales.opportunities p WHERE p.account_id=a.id AND p.id<>o.id)
      AND NOT EXISTS (SELECT 1 FROM daniel_sales.suppressions x WHERE x.email=lower(c.email))
      AND NOT EXISTS (SELECT 1 FROM daniel_sales.wave1_roster w WHERE w.account_id=a.id OR w.contact_id=c.id)
      AND NOT EXISTS (SELECT 1 FROM daniel_sales.messages m WHERE m.contact_id=c.id)
      AND NOT EXISTS (SELECT 1 FROM daniel_sales.approvals p WHERE p.opportunity_id=o.id)
      AND NOT EXISTS (SELECT 1 FROM daniel_sales.worker_locks l WHERE l.name='intro:'||c.id::text AND l.expires_at>now())
    FOR UPDATE OF a,c,o
  ), enrolled AS (
    UPDATE daniel_sales.accounts a SET outreach_campaign=${BUSINESS_CAMPAIGN}
    FROM candidate x WHERE x.id=a.id AND a.outreach_campaign IS NULL
    RETURNING a.id,a.outreach_campaign,x.contact_id
  ), refresh AS (
    UPDATE daniel_sales.contacts c SET research=coalesce(c.research,'{}'::jsonb) || '{"requires_revalidation":true}'::jsonb
    FROM enrolled e WHERE c.id=e.contact_id RETURNING c.id
  ), logged AS (
    INSERT INTO daniel_sales.audit_events(entity_type,entity_id,event_type,actor,metadata_json)
    SELECT 'account',e.id::text,'business_campaign_assigned',${actor},jsonb_build_object('campaign',e.outreach_campaign)
    FROM enrolled e JOIN refresh r ON r.id=e.contact_id RETURNING entity_id
  ) SELECT id,outreach_campaign FROM enrolled e JOIN logged l ON l.entity_id=e.id::text`;
  if(!assigned)fail('Assignment stopped. Refresh and review the unmarked business, its contact history and paused campaign controls.',409);
  return {ok:true,account:assigned};
}
