import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateDraft } from '../ai.mjs';
import { createProspect, saveDraft } from '../store.mjs';
import { DRAFT_CONTRACT, contentHash, followupHash } from '../recovery-policy.mjs';
import { createTestDatabase, TEST_NOW } from './test-database.mjs';
import { runWorker, routeApproval } from './outreach-test-dependencies.mjs';
import { countDueUnsent, runWatchdog } from '../watchdog.mjs';

// In-memory PostgreSQL only. Exercise the queue and claim even when an older
// worker bypasses application-level candidate filtering.
async function fixture(t) {
  const {sql, db, close} = await createTestDatabase({strictContract:DRAFT_CONTRACT});
  t.after(close);
  await sql`UPDATE daniel_sales.settings SET outreach_scope='schools_and_corporate'`;
  async function prospect(label, school=false) {
    const email = 'info@' + label + '.test', website = 'https://' + label + '.test/';
    const p = await createProspect(sql, {name:label, email, website, source_url:website, contact_name:'Team',
      segment:school ? 'Education' : 'corporate team', outreach_campaign:school ? 'schools-2027' : 'business-2027'}, 'test');
    await sql`UPDATE daniel_sales.contacts SET research='{"verified":true,"recurring_buyer":true,
      "reviewer":{"response_id":"fixture"},"facts":[{"quote":"Guests enter through the east gate."},
      {"quote":"Registration takes place in the main hall."}]}' WHERE id=${p.contact_id}`;
    return {...p, email};
  }
  async function draft(p, kind='intro', thread=null) {
    const d = await generateDraft(sql,p.contact_id,kind,{OPENAI_API_KEY:'fixture'},async()=>Response.json({
      choices:[{message:{content:JSON.stringify({subject:'Registration entrance',
        body:kind==='intro' ? 'Could a vinyl banner guide visitors to the east gate?' :
          'If visitors need directions from the gate, a yard sign could point to registration in the main hall.',
        classification:kind==='intro'?'routine_product':'followup',requires_approval:false,
        reason:'Fixture',fact_ids:['products']})}}]}));
    if (thread) d.thread_key = thread;
    const intro = kind==='intro';
    d.ai_metadata[intro?'research_review':'followup_review'] = {approved:true, response_id:'fixture',
      knowledge_version:d.ai_metadata.knowledge_version, content_hash:intro?contentHash(d):followupHash(d)};
    return saveDraft(sql,{...d,due_at:TEST_NOW},'test');
  }
  const p = await prospect('included'), m = await draft(p);
  const roster = JSON.stringify({[p.contact_id]:{email:p.email,account_id:p.id,intro_id:m.id,content_hash:contentHash(m)}});
  const configure = async () => sql`UPDATE daniel_sales.settings SET business_release=${roster}::jsonb`;
  const activate = async () => {
    await sql`UPDATE daniel_sales.settings SET paused=true,auto_prospect=false,auto_followup=false`;
    await configure();
    await sql`UPDATE daniel_sales.settings SET paused=false,auto_prospect=true,auto_followup=true`;
  };
  const queue = async id => sql`UPDATE daniel_sales.messages SET status='queued',approved_at=now() WHERE id=${id}`;
  const claim = async id => sql`SELECT * FROM daniel_sales.claim_message(${id},25)`;
  return {sql,db,prospect,draft,p,m,configure,activate,queue,claim};
}

const denied = /Business release restriction/;
test('013 permits roster changes only by the owner while paused and preserves existing school queues', async t=>{
  const {sql,db,prospect,draft,configure,activate,queue,claim} = await fixture(t);
  const school = await draft(await prospect('school',true));
  const other = await draft(await prospect('other'));
  await queue(school.id); // unscoped installation
  await assert.rejects(configure(), /owner.*paused/i);
  await activate();
  await assert.rejects(queue(other.id), denied);
  await assert.rejects(claim(school.id), denied);
  assert.deepEqual(await sql`SELECT status,attempt_count FROM daniel_sales.messages WHERE id=${school.id}`,
    [{status:'queued',attempt_count:0}]);
  assert.deepEqual(await sql`SELECT * FROM daniel_sales.daily_limits`, []);
  await sql`UPDATE daniel_sales.settings SET paused=true,auto_prospect=false,auto_followup=false`;
  await db.exec('CREATE ROLE release_test_runtime; GRANT USAGE ON SCHEMA daniel_sales TO release_test_runtime; GRANT SELECT,UPDATE ON daniel_sales.settings TO release_test_runtime; SET ROLE release_test_runtime');
  await assert.rejects(async()=>sql`UPDATE daniel_sales.settings SET business_release=NULL`, /owner.*paused/i);
  await db.exec('RESET ROLE');
});

test('013 binds the exact reviewed intro, account, inbox, campaign and opportunity at queue and claim', async t=>{
  const {sql,draft,p,m,activate,queue,claim} = await fixture(t);
  await activate();
  await assert.rejects(queue((await draft(p)).id), denied);
  await sql`UPDATE daniel_sales.messages SET body=body||' edited' WHERE id=${m.id}`;
  await assert.rejects(queue(m.id), denied);
  await sql`UPDATE daniel_sales.messages SET body=${m.body} WHERE id=${m.id}`;
  await sql`UPDATE daniel_sales.opportunities SET stage='do_not_contact' WHERE id=${p.opportunity_id}`;
  await assert.rejects(queue(m.id), denied);
  await sql`UPDATE daniel_sales.opportunities SET stage='researched' WHERE id=${p.opportunity_id}`;
  await queue(m.id);
  await sql`UPDATE daniel_sales.contacts SET email='info@changed.test' WHERE id=${p.contact_id}`;
  await assert.rejects(claim(m.id), denied);
  await sql`UPDATE daniel_sales.contacts SET email=${p.email} WHERE id=${p.contact_id}`;
  await sql`UPDATE daniel_sales.accounts SET segment='Education',outreach_campaign='schools-2027' WHERE id=${p.id}`;
  await assert.rejects(claim(m.id), denied);
  await sql`UPDATE daniel_sales.accounts SET segment='corporate team',outreach_campaign='business-2027' WHERE id=${p.id}`;
  assert.equal((await claim(m.id))[0].status,'sending');
});

test('013 allows the sent intro thread only and stops follow-ups on any inbound message', async t=>{
  const {sql,db,draft,p,m,activate,queue,claim} = await fixture(t);
  await activate();
  await queue(m.id);
  await claim(m.id);
  await sql`UPDATE daniel_sales.messages SET status='sent',thread_key='original',sent_at=now(),provider_message_id='fixture' WHERE id=${m.id}`;
  // Valid review hash for the wrong thread must still fail.
  await assert.rejects(queue((await draft(p,'followup','unrelated')).id), denied);
  const follow = await draft(p,'followup');
  await queue(follow.id);
  await db.exec('BEGIN');
  try {
    assert.equal((await claim(follow.id))[0].status,'sending');
  } finally {
    await db.exec('ROLLBACK');
  }
  await sql`INSERT INTO daniel_sales.messages(contact_id,kind,direction,status,classification,thread_key,idempotency_key)
    VALUES (${p.contact_id},'reply','inbound','received','automated','original','auto-ack')`;
  await assert.rejects(claim(follow.id), denied);
});

test('a restricted worker processes only a listed intro and leaves school and other business work untouched', async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date(TEST_NOW)});
  const {sql,prospect,draft,p,m,activate,queue} = await fixture(t);
  const school = await prospect('backlog',true), other = await prospect('unlisted');
  const waiting = await draft(school), held = await draft(other);
  await queue(waiting.id);
  await sql`INSERT INTO daniel_sales.tasks(contact_id,opportunity_id,kind,due_at,dedupe_key)
    VALUES (${school.contact_id},${school.opportunity_id},'followup',now(),'school-bump')`;
  await sql`UPDATE daniel_sales.messages SET ai_metadata=ai_metadata || '{"outreach_offer_retry":true}' WHERE id=${held.id}`;
  await sql`UPDATE daniel_sales.contacts SET research=research || jsonb_build_object('verified_at',now()) WHERE id=${p.contact_id}`;
  await activate();
  const [settings]=await sql`SELECT * FROM daniel_sales.settings WHERE id=1`;
  const env={DANIEL_AGENT_MODE:'preview'};
  assert.equal((await routeApproval(sql,held,settings,env)).status,'business_release_hold');
  assert.equal((await routeApproval(sql,m,settings,env)).status,'approved');
  const result=await runWorker(env,{sql,now:new Date(TEST_NOW)});
  assert.equal(result.status,'completed',JSON.stringify(result));
  assert.equal(result.controls.businessReleaseActive,true);
  assert.equal(result.controls.businessReleaseCount,1);
  assert.equal(result.discovery,undefined);
  assert.equal(result.qualifiedSupply,undefined);
  assert.equal(result.businessOfferRetries.retried,0);
  assert.equal(result.simulated,1,JSON.stringify(result));
  assert.deepEqual(await sql`SELECT recipient FROM daniel_sales.test_deliveries`,[{recipient:p.email}]);
  assert.deepEqual(await sql`SELECT status FROM daniel_sales.tasks WHERE contact_id=${school.contact_id}`,[{status:'pending'}]);
  assert.deepEqual(await sql`SELECT status FROM daniel_sales.messages WHERE id=${waiting.id}`,[{status:'queued'}]);
  assert.deepEqual(await sql`SELECT status FROM daniel_sales.messages WHERE id=${held.id}`,[{status:'draft'}]);
});

test('013 rollout checks the entire reviewed roster atomically and leaves execution paused', async t=>{
  const {sql,db,p,m} = await fixture(t);
  await db.exec("CREATE OR REPLACE FUNCTION pg_try_advisory_xact_lock(integer,integer) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$");
  const script=await readFile(new URL('../configure-business-release.sql',import.meta.url),'utf8');
  const roster={[p.contact_id]:{email:p.email,account_id:p.id,intro_id:m.id,content_hash:contentHash(m)}};
  const install = async value => db.transaction(async tx=>{
    await tx.query("SELECT set_config('daniel.business_release',$1,true)",[JSON.stringify(value)]);
    await tx.exec(script);
  });
  // The standalone owner script runs on the database clock, outside the
  // fixture adapter that substitutes TEST_NOW into application queries.
  await db.query("UPDATE daniel_sales.contacts SET research=research || jsonb_build_object('verified_at',now(),'email',email) WHERE id=$1",[p.contact_id]);
  await assert.rejects(install(roster),/Expected paused/);
  await sql`UPDATE daniel_sales.settings SET paused=true, auto_prospect=false,auto_followup=false,schools_intro_enabled=true`;
  await assert.rejects(install({...roster,unlisted:{}}),/ineligible/);
  await install(roster);
  const [s]=await sql`SELECT * FROM daniel_sales.settings`;
  assert.deepEqual(s.business_release,roster);
  assert.equal(s.paused,true);
  assert.equal(s.schools_intro_enabled || s.auto_prospect || s.auto_followup || s.auto_reply,false);
  assert.deepEqual(await sql`SELECT status FROM daniel_sales.messages`,[{status:'draft'}]);
  await assert.rejects(install(roster),/Expected paused/);
});

async function dueCount(sql) {
  const [settings] = await sql`SELECT * FROM daniel_sales.settings WHERE id=1`;
  return countDueUnsent(sql, settings);
}

test('watchdog excludes frozen holiday and off-roster work, but still flags the exact overdue released intro', async t => {
  const {sql, prospect, draft, p, m, activate, queue} = await fixture(t);
  const school = await draft(await prospect('pending-school', true));
  const other = await draft(await prospect('other-business'));
  const duplicate = await draft(p);
  await sql`INSERT INTO daniel_sales.messages(contact_id,opportunity_id,kind,direction,status,approved_at,due_at,idempotency_key)
    SELECT ${other.contact_id},${other.opportunity_id},'intro','outbound','holiday_scheduled',now(),now()-interval '2 days','holiday-'||i
    FROM generate_series(1,35) i`;
  assert.equal(await dueCount(sql), 35, 'unrestricted holiday monitoring still works');
  for (const item of [school,other,duplicate]) await queue(item.id);
  await sql`UPDATE daniel_sales.messages SET due_at=now()-interval '2 hours'`;
  assert.equal(await dueCount(sql), 38);
  await activate();
  await queue(m.id);
  await sql`UPDATE daniel_sales.messages SET due_at=now()-interval '1 hour' WHERE id=${m.id}`;
  assert.equal(await dueCount(sql), 0, 'exactly one hour is not overdue');
  await sql`INSERT INTO daniel_sales.runs(status,completed_at) VALUES('completed',now())`;
  const env = {CONTEXT:'production',DANIEL_AGENT_MODE:'live',DANIEL_CUTOVER_APPROVED:'true'};
  const options = {sql,now:new Date(TEST_NOW),accessToken:async()=>{throw Error('No provider in tests');}};
  assert.deepEqual(await runWatchdog(env,options), {status:'healthy',alerts:[]});
  await sql`UPDATE daniel_sales.messages SET due_at=now()-interval '61 minutes' WHERE id=${m.id}`;
  assert.equal(await dueCount(sql), 1);
  await sql`INSERT INTO daniel_sales.audit_events(entity_type,entity_id,event_type,actor,metadata_json)
    VALUES ('watchdog','daniel','watchdog_alert','test','{}')`;
  assert.deepEqual(await runWatchdog(env,options), {status:'already_alerted',
    alerts:['1 approved message(s) are more than an hour past due and still unsent.']});
  await sql`UPDATE daniel_sales.settings SET auto_prospect=false,schools_intro_enabled=true`;
  assert.equal(await dueCount(sql), 0, 'the school switch cannot activate a business intro');
  assert.deepEqual(await sql`SELECT status,attempt_count FROM daniel_sales.messages WHERE id=${m.id}`,
    [{status:'queued',attempt_count:0}]);
  assert.deepEqual(await sql`SELECT * FROM daniel_sales.daily_limits`, []);
});

test('watchdog reevaluates approval, inbox, content, contact holds and an empty roster', async t => {
  const {sql,p,m,activate,queue} = await fixture(t);
  await activate();
  await queue(m.id);
  await sql`UPDATE daniel_sales.messages SET due_at=now()-interval '2 hours' WHERE id=${m.id}`;
  assert.equal(await dueCount(sql), 1);
  for (const change of [
    sql`UPDATE daniel_sales.messages SET approved_at=NULL WHERE id=${m.id}`,
    sql`UPDATE daniel_sales.messages SET provider_message_id='receipt' WHERE id=${m.id}`,
    sql`UPDATE daniel_sales.messages SET body=body||' changed' WHERE id=${m.id}`,
    sql`UPDATE daniel_sales.contacts SET email='info@changed.test' WHERE id=${p.contact_id}`,
    sql`UPDATE daniel_sales.opportunities SET stage='do_not_contact' WHERE id=${p.opportunity_id}`,
    sql`UPDATE daniel_sales.contacts SET suppressed_at=now() WHERE id=${p.contact_id}`,
    sql`UPDATE daniel_sales.contacts SET replied_at=now() WHERE id=${p.contact_id}`,
  ]) {
    await sql`BEGIN`;
    try {
      await change;
      assert.equal(await dueCount(sql), 0, change.q.text);
    } finally { await sql`ROLLBACK`; }
  }
  await sql`UPDATE daniel_sales.settings SET paused=true`;
  await sql`UPDATE daniel_sales.settings SET business_release='{}'`;
  await sql`UPDATE daniel_sales.settings SET paused=false`;
  assert.equal(await dueCount(sql), 0, 'an empty release is still a restriction');
});

test('watchdog only counts a reviewed follow-up in the released thread until a reply arrives', async t => {
  const {sql,p,m,activate,queue,claim,draft} = await fixture(t);
  await activate();
  await queue(m.id);
  await claim(m.id);
  await sql`UPDATE daniel_sales.messages SET status='sent',thread_key='original',sent_at=now()-interval '1 week',
    provider_message_id='sent-intro' WHERE id=${m.id}`;
  await sql`UPDATE daniel_sales.settings SET auto_prospect=false,auto_followup=true`;
  const follow = await draft(p,'followup');
  await queue(follow.id);
  await sql`UPDATE daniel_sales.messages SET due_at=now()-interval '2 hours' WHERE id=${follow.id}`;
  assert.equal(await dueCount(sql), 1);
  await sql`UPDATE daniel_sales.settings SET auto_followup=false`;
  assert.equal(await dueCount(sql), 0);
  await sql`UPDATE daniel_sales.settings SET auto_followup=true`;
  await sql`UPDATE daniel_sales.messages SET thread_key='different' WHERE id=${m.id}`;
  assert.equal(await dueCount(sql), 0, 'valid review but wrong parent thread');
  await sql`UPDATE daniel_sales.messages SET thread_key='original' WHERE id=${m.id}`;
  await sql`UPDATE daniel_sales.messages SET body='Edited after review' WHERE id=${follow.id}`;
  assert.equal(await dueCount(sql), 0);
  await sql`UPDATE daniel_sales.messages SET body=${follow.body} WHERE id=${follow.id}`;
  assert.equal(await dueCount(sql), 1);
  await sql`INSERT INTO daniel_sales.messages(contact_id,kind,direction,status,classification,thread_key,idempotency_key)
    VALUES (${p.contact_id},'reply','inbound','received','automated','original','watchdog-ack')`;
  assert.equal(await dueCount(sql), 0);
});
