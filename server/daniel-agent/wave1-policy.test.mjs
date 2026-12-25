import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createTestDatabase} from './tests/test-database.mjs';
import {statements} from './migrate.mjs';
import {DRAFT_CONTRACT} from './recovery-policy.mjs';
import {decide} from './store.mjs';
import {dispatch} from './dispatch.mjs';
import promotion from '../../netlify/functions/_shared/outreach-business-promotion.cjs';

const night='2026-12-16T04:35:00Z', opening='2026-12-16T13:00:00Z';
async function fixture(t){
  const f=await createTestDatabase({clock:night,pacing:true,strictContract:DRAFT_CONTRACT});
  t.after(()=>f.close());
  const {sql,db}=f;
  const [original]=await sql`SELECT count(DISTINCT message_id)::int AS messages,
    count(DISTINCT approval_id)::int AS approvals,count(DISTINCT account_id)::int AS accounts,
    count(DISTINCT contact_id)::int AS contacts,count(DISTINCT fingerprint)::int AS allowed
    FROM daniel_sales.wave1_roster`;
  assert.deepEqual(original,{messages:31,approvals:31,accounts:31,contacts:31,allowed:28});
  // Only this disposable database substitutes hashes of synthetic copy.
  // The joins, audit checks, scheduling and claim functions are unmodified.
  await sql`CREATE TABLE daniel_test.batch AS
    SELECT r.*,gen_random_uuid() AS oid, fingerprint IS NULL AS held,
      'School'||n AS company,'SCHOOL'||n||'25' AS code,'office'||n||'@fixture.test' AS email,
      'Banner '||n AS subject,'School introduction'||n||chr(10)||chr(10)||
      replace(${promotion.schoolOfferText('CODE')},'CODE','SCHOOL'||n||'25') AS body
    FROM (SELECT *,row_number() over (ORDER BY contact_id) AS n FROM daniel_sales.wave1_roster) r`;
  await db.exec(`
    CREATE OR REPLACE VIEW daniel_sales.wave1_roster AS
      SELECT contact_id,account_id,message_id,approval_id,CASE WHEN NOT held THEN
        encode(sha256(convert_to(email||chr(10)||code||chr(10)||subject||chr(10)||body,'UTF8')),'hex')
        END AS fingerprint FROM daniel_test.batch;
    INSERT INTO daniel_sales.accounts(id,name,segment,outreach_campaign)
      SELECT account_id,company,'Education','schools-2027' FROM daniel_test.batch;
    INSERT INTO daniel_sales.contacts(id,account_id,email,verified_source_url,research)
      SELECT contact_id,account_id,email,'https://fixture.test','{"requires_revalidation":true}' FROM daniel_test.batch;
    INSERT INTO daniel_sales.opportunities(id,account_id,next_action,next_action_at)
      SELECT oid,account_id,'Review',daniel_test.clock_now() FROM daniel_test.batch;
    INSERT INTO daniel_sales.messages(id,contact_id,opportunity_id,direction,idempotency_key,kind,status,
      subject,body,ai_metadata,approved_by,approved_at,due_at)
      SELECT message_id,contact_id,oid,'outbound',message_id::text,'intro',
        CASE WHEN held THEN 'pending_approval' ELSE 'queued' END,subject,body,
        jsonb_build_object('outreach_rendered_body',body,'outreach_offer',jsonb_build_object(
          'offer_type','school','code',code,'business_name',company,'status','issued','contact_id',contact_id,'account_id',account_id)),
        CASE WHEN NOT held THEN 'Codex · Brandon-authorized Wave 1 decision' END,
        CASE WHEN NOT held THEN daniel_test.clock_now() END,daniel_test.clock_now() FROM daniel_test.batch;
    INSERT INTO daniel_sales.approvals(id,message_id,opportunity_id,request_type,proposal_json,decision,decided_by,decided_at)
      SELECT b.approval_id,m.id,b.oid,'review',jsonb_build_object('confirm_role',b.held,'review_only',true,
        'subject',m.subject,'body',m.body,'kind','intro'),CASE WHEN b.held THEN 'pending' ELSE 'approved' END,
        m.approved_by,m.approved_at FROM daniel_test.batch b JOIN daniel_sales.messages m ON m.id=b.message_id;
    INSERT INTO daniel_sales.audit_events(entity_type,entity_id,event_type,actor,metadata_json)
      SELECT 'message',message_id::text,'approval_requested','fixture',
        jsonb_build_object('manual_staging',true,'campaign','schools-2027','wave',1,'confirm_role',held) FROM daniel_test.batch;
    INSERT INTO daniel_sales.audit_events(entity_type,entity_id,event_type,actor,metadata_json,created_at)
      SELECT 'approval',b.approval_id::text,'approved',m.approved_by,
        jsonb_build_object('reviewed_recipient',email,'message_id',m.id,'reviewed_code',code,'campaign','schools-2027',
        'wave',1,'reviewed_sha256',encode(sha256(convert_to(m.subject||chr(10)||m.body,'UTF8')),'hex')),
        m.approved_at FROM daniel_test.batch b JOIN daniel_sales.messages m ON m.id=b.message_id WHERE NOT held;
  `);
  await sql`UPDATE daniel_sales.settings SET paused=true,auto_prospect=false,auto_followup=false,
    schools_intro_enabled=true,outreach_scope='schools_only',wave1_armed_at=now(),updated_at=now() WHERE id=1`;
  const source=await readFile(new URL('./migrations/009_wave1_owner_review.sql',import.meta.url),'utf8');
  const record=statements(source).find(s=>s.includes("'wave1_owner_review'") && s.includes('INSERT INTO daniel_sales.audit_events'));
  const ready=async()=> (await sql`SELECT daniel_sales.wave1_ready() AS ok`)[0].ok;
  assert.equal(await ready(),false);
  await sql(record); await sql(record);
  assert.equal((await sql`SELECT count(*)::int AS n FROM daniel_sales.audit_events WHERE event_type='wave1_owner_review'`)[0].n,28);
  assert.equal(await ready(),true);
  const start=async()=> (await sql`SELECT daniel_sales.start_wave1() AS ok`)[0].ok;
  const [first]=await sql`SELECT * FROM daniel_test.batch WHERE NOT held ORDER BY message_id LIMIT 1`;
  return {...f,ready,start,first};
}

test('the reviewed set is closed, tampering fails shut, and a later settings edit cancels activation',async t=>{
  const {sql,db,ready,start,first,setClock}=await fixture(t);
  assert.equal(await start(),false);
  await setClock('2026-12-16T12:59:59Z');
  assert.equal(await start(),false);
  await setClock(opening);
  const [held]=await sql`SELECT * FROM daniel_test.batch WHERE held LIMIT 1`;
  await assert.rejects(decide(sql,held.approval_id,'approved','','fixture',{promoSql:sql}),/confirm-role hold/);
  assert.equal((await sql`SELECT * FROM outreach_business_codes`).length,0);
  await assert.rejects(sql`UPDATE daniel_sales.approvals SET decision='approved' WHERE id=${held.approval_id}`.then(x=>x),/confirm-role hold/);
  const conditions=[
    "UPDATE daniel_sales.contacts SET email='new@fixture.test' WHERE id=$1",
    "UPDATE daniel_sales.contacts SET replied_at=now() WHERE id=$1",
    "UPDATE daniel_sales.contacts SET suppressed_at=now() WHERE id=$1",
    "UPDATE daniel_sales.messages SET body='substitution' WHERE contact_id=$1",
    "UPDATE daniel_sales.messages SET thread_key='foreign-thread' WHERE contact_id=$1",
    "UPDATE daniel_sales.messages SET ai_metadata=jsonb_set(ai_metadata,'{outreach_offer,code}','\"WRONG\"') WHERE contact_id=$1",
    "UPDATE daniel_sales.approvals SET decision='rejected' WHERE message_id=(SELECT id FROM daniel_sales.messages WHERE contact_id=$1)",
    "UPDATE daniel_sales.accounts SET outreach_campaign=null WHERE id=(SELECT account_id FROM daniel_sales.contacts WHERE id=$1)",
  ];
  for(const query of conditions){
    await db.exec('BEGIN');
    try{
      await db.query(query,[first.contact_id]);
      assert.equal(await ready(),false,query);
      assert.equal(await start(),false,query);
    }finally{await db.exec('ROLLBACK');}
  }
  await sql`UPDATE daniel_sales.settings SET updated_at=now() WHERE id=1`;
  assert.equal(await start(),false);
  await sql`UPDATE daniel_sales.settings SET wave1_armed_at=updated_at WHERE id=1`;
  await setClock('2026-12-17T13:00:00Z');
  assert.equal(await start(),false);
});

test('isolated dispatch accepts only 28 exact approvals, one per slot, 25+3 across two days, then re-pauses',async t=>{
  const {sql,start,first,setClock}=await fixture(t);
  const claim=async()=>sql`SELECT * FROM daniel_sales.claim_message(${first.message_id},999)`;
  assert.equal((await claim()).length,0);
  await setClock(opening);
  assert.equal(await start(),true);
  assert.equal(await start(),false);
  assert.equal((await sql`SELECT * FROM daniel_sales.claim_test_message(${first.message_id},999,${first.email})`).length,0);
  // Keep the JS delivery timestamp on the same timeline as the PGlite quota clock.
  t.mock.timers.enable({apis:["Date"], now:Date.parse(opening)});
  const accepted=[];
  const run=async time=>{
    t.mock.timers.setTime(time);
    const now=new Date(time);
    await setClock(now);
    const result=await dispatch(sql,{DANIEL_AGENT_MODE:'live',DANIEL_CUTOVER_APPROVED:'true',CONTEXT:'production',
      DANIEL_SENDER_EMAIL:'info@bannersonthefly.com',DANIEL_ALLOWED_HOST:'fixture.test',DANIEL_SESSION_SECRET:'fixture-test-signing-secret'},'fixture',{
      now,promoSql:sql,verifyIdentity:async()=>{},request:async()=>assert.fail('No external requests'),
      send:async(_token,mail)=>{accepted.push(mail);return {id:'stub-'+accepted.length,threadId:'thread-'+accepted.length};},
      getMessage:async()=>({payload:{headers:[{name:'Message-ID',value:'<fixture@test>'}]}}),
    });
    return result.sent;
  };
  const wed=Date.parse(opening), thu=wed+86400000;
  assert.equal(await run(wed),1);
  assert.equal(accepted[0].to,first.email);
  assert.equal(accepted[0].subject,first.subject);
  assert.match(accepted[0].html,new RegExp(first.code));
  assert.equal(await run(wed+60000),0);
  for(let i=1;i<=24;i++){
    const slot=Math.ceil(i*48/25);
    assert.equal(await run(wed+slot*900000),1,'slot '+slot);
  }
  assert.equal(await run(wed+719*60000),0);
  assert.equal(await run(wed+720*60000),0);
  assert.equal((await sql`SELECT daniel_sales.finish_wave1() AS done`)[0].done,false);
  for(const offset of [0,30,60])assert.equal(await run(thu+offset*60000),1);
  assert.equal(new Set(accepted.map(m=>m.to)).size,28);
  assert.equal((await sql`SELECT daniel_sales.finish_wave1() AS done`)[0].done,true);
  const [s]=await sql`SELECT * FROM daniel_sales.settings WHERE id=1`;
  assert.ok(s.paused && !s.wave1_active && !s.wave1_armed_at);
  assert.equal((await sql`SELECT id FROM daniel_sales.approvals WHERE decision='pending'`).length,3);
  assert.equal((await sql`SELECT id FROM daniel_sales.messages WHERE ai_metadata ? 'generation_contract' OR ai_metadata ? 'research_review'`).length,0);
});

test('a copied message or a change of recipient after claim never reaches the provider',async t=>{
  const {sql,first,setClock,start}=await fixture(t);
  const [copy]=await sql`INSERT INTO daniel_sales.messages(contact_id,direction,kind,body,subject,ai_metadata,
    status,approved_at,idempotency_key)
    SELECT contact_id,direction,kind,body,subject,ai_metadata,'draft',approved_at,'copied'
    FROM daniel_sales.messages WHERE id=${first.message_id} RETURNING id`;
  assert.equal((await sql`SELECT daniel_sales.wave1_policy(${copy.id}) AS result`)[0].result,'hold');
  await setClock(opening);
  await sql`UPDATE daniel_sales.settings SET auto_followup=true`;
  assert.equal(await start(),false);
  await sql`UPDATE daniel_sales.settings SET auto_followup=false`;
  assert.equal(await start(),true);
  const intercepted=(parts,...params)=>{
    const query=sql(parts,...params);
    if(!parts[0].includes('daniel_sales.claim_message('))return query;
    return query.then(async rows=>{
      assert.equal(rows[0].id,first.message_id);
      await sql`UPDATE daniel_sales.contacts SET email='changed@fixture.test' WHERE id=${first.contact_id}`;
      return rows;
    });
  };
  intercepted.transaction=sql.transaction;
  let calls=0;
  const result=await dispatch(intercepted,{DANIEL_AGENT_MODE:'live',DANIEL_CUTOVER_APPROVED:'true',
    CONTEXT:'production',DANIEL_SENDER_EMAIL:'info@bannersonthefly.com',DANIEL_ALLOWED_HOST:'fixture.test',DANIEL_SESSION_SECRET:'fixture-test-signing-secret'},'fixture',{
    now:new Date(opening),promoSql:sql,verifyIdentity:async()=>{},send:async()=>{calls++;},
  });
  assert.equal(calls,0);
  assert.equal(result.blocked,1);
  assert.equal((await sql`SELECT daniel_sales.finish_wave1() AS done`)[0].done,true);
  assert.equal((await sql`SELECT paused FROM daniel_sales.settings`)[0].paused,true);
});
