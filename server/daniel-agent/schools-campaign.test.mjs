import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createTestDatabase,TEST_NOW} from './tests/test-database.mjs';
import {createProspect,saveDraft} from './store.mjs';
import {runWorker} from './worker.mjs';
import {gmailRequest} from './gmail.mjs';
import {prepareBusinessOffer,businessOfferBody} from './business-offer.mjs';
import {campaignAllowed} from './schools-policy.mjs';
import {revalidateBacklog} from './backlog-revalidation.mjs';
import {dispatch} from './dispatch.mjs';

const fixtureInput = (patch={}) => ({name:'Lincoln High School',website:'https://example.test',source_url:'https://example.test/contact',contact_name:'School office',email:randomUUID()+'@example.test',segment:'Education',outreach_campaign:'schools-2027',...patch});
async function controls(sql,paused=true) { await sql`UPDATE daniel_sales.settings SET paused=${paused},auto_prospect=false,auto_followup=false,schools_intro_enabled=true,outreach_scope='schools_only' WHERE id=1`;return (await sql`SELECT * FROM daniel_sales.settings WHERE id=1`)[0]; }

test('Gmail reads retry transient 502 twice and recover, while sends and permanent 403 errors are never retried',async()=>{
 let calls=0;const waits=[];
 const read=await gmailRequest('fixture','/history',{}, {fetcher:async()=>++calls<3?new Response('gateway',{status:502}):Response.json({historyId:'fixture'}),sleep:async ms=>waits.push(ms)});
 assert.equal(read.historyId,'fixture');assert.equal(calls,3);assert.deepEqual(waits,[250,500]);
 for(const [options,status] of [[{method:'POST'},502],[{},403]]){
  calls=0;await assert.rejects(gmailRequest('fixture','/messages/send',options,{fetcher:async()=>{calls++;return Response.json({error:{}},{status});},sleep:async()=>{throw Error('No retry permitted');}}));
  assert.equal(calls,1);
 }
});

test('exhausted reads have bounded safe diagnostics and no response body or credentials in errors',async()=>{
 let calls=0;
 await assert.rejects(gmailRequest('PRIVATE_TOKEN','/history',{}, {fetcher:async()=>{calls++;return new Response('PRIVATE_RESPONSE',{status:502});},sleep:async()=>{}}),error=>{
  assert.equal(error.status,502);assert.equal(error.attempts,3);assert.equal(error.phase,'gmail_read');assert.equal(error.retryable,true);assert.doesNotMatch(error.message,/PRIVATE/);return true;
 });assert.equal(calls,3);
});

test('paused worker checks pause before OAuth/mailbox work and finishes cleanly with zero provider calls',async()=>{
 const f=await createTestDatabase();try{
  await controls(f.sql,true);
  await f.sql`INSERT INTO daniel_sales.mailbox(id,email,encrypted_refresh_token) VALUES(1,'fixture@example.test','not-a-real-token')`;
  let calls=0;const forbidden=async()=>{calls++;throw Object.assign(Error('fixture 502'),{status:502});};
  const result=await runWorker({DANIEL_AGENT_MODE:'live',CONTEXT:'production',DANIEL_CUTOVER_APPROVED:'true'},{sql:f.sql,accessToken:forbidden,syncMailbox:forbidden});
  assert.equal(result.status,'paused');assert.equal(result.sent,0);assert.equal(calls,0);
  assert.equal((await f.sql`SELECT status FROM daniel_sales.runs ORDER BY started_at DESC LIMIT 1`)[0].status,'paused');
 }finally{await f.close();}
});

test('persistent transient sync errors defer a resumed fixture worker before any outbound work',async()=>{
 const f=await createTestDatabase();try{
  await controls(f.sql,false);
  await f.sql`INSERT INTO daniel_sales.mailbox(id,email,encrypted_refresh_token) VALUES(1,'fixture@example.test','not-a-real-token')`;
  const result=await runWorker({DANIEL_AGENT_MODE:'live',CONTEXT:'production',DANIEL_CUTOVER_APPROVED:'true'},{sql:f.sql,accessToken:async()=> 'fixture',syncMailbox:async()=>{throw Object.assign(Error('fixture 502'),{status:502,phase:'gmail_read',attempts:3,retryable:true});}});
  assert.equal(result.status,'sync_deferred');assert.equal(result.sent,0);assert.equal(result.gmailDiagnostic.attempts,3);
  assert.equal((await f.sql`SELECT count(*)::int AS n FROM daniel_sales.messages WHERE direction='outbound'`)[0].n,0);
 }finally{await f.close();}
});

test('only explicit Education + campaign enrollment passes the SQL claim; paused, legacy Education and non-school accounts stay blocked',async()=>{
 const f=await createTestDatabase();try{
  await controls(f.sql,false);
  const eligible=await createProspect(f.sql,fixtureInput(),'fixture');
  const oldSchool=await createProspect(f.sql,fixtureInput({outreach_campaign:null}),'fixture');
  const business=await createProspect(f.sql,fixtureInput({outreach_campaign:null,segment:'Construction'}),'fixture');
  const queue=async p=>{const m=await saveDraft(f.sql,{contact_id:p.contact_id,kind:'intro',due_at:TEST_NOW,subject:'Fixture',body:'Fixture only; no sending provider.'},'fixture');await f.sql`UPDATE daniel_sales.messages SET status='queued',approved_at=now() WHERE id=${m.id}`;return m;};
  for(const p of [oldSchool,business]){
   const m=await queue(p);assert.equal((await f.sql`SELECT * FROM daniel_sales.claim_message(${m.id},25)`).length,0);
  }
  const m=await queue(eligible);
  await controls(f.sql,true);assert.equal((await f.sql`SELECT * FROM daniel_sales.claim_message(${m.id},25)`).length,0);
  await controls(f.sql,false);assert.equal((await f.sql`SELECT * FROM daniel_sales.claim_message(${m.id},25)`).length,1);
  assert.equal((await f.sql`SELECT auto_prospect FROM daniel_sales.settings WHERE id=1`)[0].auto_prospect,false);
  const settings=await controls(f.sql,false);
  assert.equal(campaignAllowed(settings,{segment:'Education'}),false);
  assert.equal(campaignAllowed(settings,{segment:'Construction',outreach_campaign:'schools-2027'}),false);
  await assert.rejects(createProspect(f.sql,fixtureInput({segment:'Construction'}),'fixture'),/require.*Education/);
 }finally{await f.close();}
});

test('school intro gets a stable school-name 25% checkout code before any reply; non-schools cannot issue custom codes',async()=>{
 const f=await createTestDatabase();try{
  await controls(f.sql,true);
  const p=await createProspect(f.sql,fixtureInput(),'fixture');
  const m=await saveDraft(f.sql,{contact_id:p.contact_id,kind:'intro',due_at:TEST_NOW,subject:'School banner',body:'Could a banner help families find the school entrance?'},'fixture');
  const first=await prepareBusinessOffer(f.sql,m,{promoSql:f.sql});
  const second=await prepareBusinessOffer(f.sql,m,{promoSql:f.sql});
  assert.equal(first.ai_metadata.outreach_offer.code,'LINCOLNHIGHSCHOOL25');
  assert.equal(first.ai_metadata.outreach_offer.code,second.ai_metadata.outreach_offer.code);
  assert.match(businessOfferBody(first,first.ai_metadata.outreach_offer),/Your code: LINCOLNHIGHSCHOOL25 — 25% off/);
  assert.equal((await f.sql`SELECT replied_at FROM daniel_sales.contacts WHERE id=${p.contact_id}`)[0].replied_at,null);
  const old=await createProspect(f.sql,fixtureInput({outreach_campaign:null}),'fixture');
  const oldDraft=await saveDraft(f.sql,{contact_id:old.contact_id,kind:'intro',due_at:TEST_NOW,subject:'Hold',body:'Legacy must remain held.'},'fixture');
  await assert.rejects(prepareBusinessOffer(f.sql,oldDraft,{promoSql:f.sql}),error=>error.code==='SCHOOL_CAMPAIGN_REQUIRED');
  assert.equal((await f.sql`SELECT count(*)::int AS n FROM outreach_business_codes`)[0].n,1);
 }finally{await f.close();}
});

test('school-only research cannot consume a legacy prospect, and dispatch cannot send an old queued introduction',async()=>{
 const f=await createTestDatabase();try{
  const settings=await controls(f.sql,false);
  const p=await createProspect(f.sql,fixtureInput({outreach_campaign:null}),'fixture');
  await f.sql`UPDATE daniel_sales.contacts SET research='{"requires_revalidation":true}'::jsonb WHERE id=${p.contact_id}`;
  let calls=0;const noResearch=async()=>{calls++;throw Error('Legacy research forbidden');};
  assert.equal(await revalidateBacklog(f.sql,{},'fixture',{settings,research:noResearch,readPage:noResearch,validate:noResearch}),null);
  const m=await saveDraft(f.sql,{contact_id:p.contact_id,kind:'intro',due_at:TEST_NOW,subject:'Hold',body:'Legacy hold.'},'fixture');
  await f.sql`UPDATE daniel_sales.messages SET status='queued',approved_at=now() WHERE id=${m.id}`;
  const result=await dispatch(f.sql,{DANIEL_AGENT_MODE:'preview'},null,{now:new Date(TEST_NOW),promoSql:f.sql,send:async()=>{calls++;throw Error('Sends forbidden');}});
  assert.equal(result.sent,0);assert.equal(result.simulated,0);assert.equal(calls,0);
  // A full old backlog cannot starve a new, explicitly enrolled school.
  for(let index=0;index<26;index++) {
    const old=await saveDraft(f.sql,{contact_id:p.contact_id,kind:'intro',due_at:TEST_NOW,subject:'Legacy '+index,body:'Legacy held.'},'fixture');
    await f.sql`UPDATE daniel_sales.messages SET status='queued',approved_at=now() WHERE id=${old.id}`;
  }
  const school=await createProspect(f.sql,fixtureInput(),'fixture');
  const intro=await saveDraft(f.sql,{contact_id:school.contact_id,kind:'intro',due_at:TEST_NOW,subject:'School entrance banner',body:'Could a banner help visitors find the school entrance?'},'fixture');
  await prepareBusinessOffer(f.sql,intro,{promoSql:f.sql});
  await f.sql`UPDATE daniel_sales.messages SET status='queued',approved_at=now() WHERE id=${intro.id}`;
  const schoolResult=await dispatch(f.sql,{DANIEL_AGENT_MODE:'preview'},null,{now:new Date(TEST_NOW),promoSql:f.sql,send:async()=>{calls++;throw Error('No sends');}});
  assert.equal(schoolResult.simulated,1);assert.equal(schoolResult.sent,0);assert.equal(calls,0);
  const [delivered]=await f.sql`SELECT body FROM daniel_sales.test_deliveries WHERE message_id=${intro.id}`;
  assert.match(delivered.body,/LINCOLNHIGHSCHOOL25/);
 }finally{await f.close();}
});
