import test from 'node:test';
import assert from 'node:assert/strict';
import {runWorker} from './worker.mjs';

// Only worker orchestration is stubbed here. The real roster, clock, and
// claim predicates run against isolated PostgreSQL in the policy tests.
const live={CONTEXT:'production',DANIEL_AGENT_MODE:'live',DANIEL_CUTOVER_APPROVED:'true'};
function fixture({start=false,finish=false}={}){
 const settings={paused:true,wave1_armed_at:'2026-12-16T04:00:00Z',wave1_active:false,
  outreach_scope:'schools_only',schools_intro_enabled:true,cold_outreach_paused:false,
  auto_prospect:false,auto_followup:false,auto_reply:false,reply_mode:'manual_only',
  intro_daily_limit:25,followup_daily_limit:15,outreach_pacing_enabled:true,
  discovery_interval_minutes:15,discovery_daily_limit:48};
 const calls=[];
 const sql=async strings=>{
  const query=strings.join('?').trim();
  if(query.startsWith('INSERT INTO daniel_sales.worker_locks')){calls.push('lease');return [{owner:'fixture'}];}
  if(query.startsWith('UPDATE daniel_sales.runs SET status=\'running\''))return [{id:'fixture'}];
  if(query.startsWith('SELECT * FROM daniel_sales.settings'))return [{...settings}];
  if(query.includes('start_wave1()')){
   calls.push('start');
   if(start)Object.assign(settings,{paused:false,wave1_active:true,wave1_armed_at:null});
   return [{started:start}];
  }
  if(query.includes('finish_wave1()')){
   calls.push('finish');
   if(finish)Object.assign(settings,{paused:true,wave1_active:false});
   return [{finished:finish}];
  }
  if(query.includes('FROM daniel_sales.wave1_roster'))return [{eligible:28,held:3}];
  if(query.includes('FROM daniel_sales.mailbox'))return [{encrypted_refresh_token:'fixture'}];
  if(query.includes('FROM daniel_sales.messages WHERE status=\'uncertain\''))calls.push('reconcile');
  if(query.includes('AS dispatch_policy'))calls.push('dispatch');
  if(query.startsWith('SELECT count(*)'))return [{count:0,uncertain:0}];
  if(/discovery_runs|report_outbox|outreach_offer_retry|daniel_sales.tasks/.test(query))calls.push('unexpected automation');
  return [];
 };
 const options={sql,runId:'fixture',now:new Date('2026-12-17T01:15:00Z'),
  accessToken:async()=>{calls.push('token');return 'fixture';},
  syncMailbox:async()=>{calls.push('sync');return {complete:true};},
  verifyIdentity:async()=>{calls.push('identity');},
  send:async()=>assert.fail('No provider calls')};
 return {calls,settings,options};
}

test('armed pause waits for the database and records counts without contacting Gmail',async()=>{
 const f=fixture();
 const result=await runWorker(live,f.options);
 assert.equal(result.status,'paused');
 assert.deepEqual(result.wave1Readiness,{eligible:28,held:3});
 assert.deepEqual(f.calls,['lease','start']);
 const preview=fixture({start:true});
 assert.equal((await runWorker({...live,CONTEXT:'deploy-preview'},preview.options)).status,'paused');
 assert.deepEqual(preview.calls,['lease']);
});

test('active Wave 1 syncs and dispatches only, skips even the evening report and records re-pause',async()=>{
 const f=fixture({start:true,finish:true});
 const result=await runWorker(live,f.options);
 assert.deepEqual(f.calls,['lease','start','token','sync','reconcile','identity','dispatch','finish']);
 assert.equal(result.wave1Started,true);
 assert.equal(result.wave1Finished,true);
 assert.equal(result.controls.paused,true);
 for(const key of ['discovery','qualifiedSupply','businessOfferRetries','reportEmail'])assert.equal(key in result,false);
 f.calls.length=0;
 assert.equal((await runWorker(live,f.options)).status,'paused');
 assert.deepEqual(f.calls,['lease']);
});

test('Wave 1 stops if an owner pauses during inbox sync',async()=>{
 const f=fixture({start:true});
 f.options.syncMailbox=async()=>{f.settings.paused=true;return {complete:true};};
 const result=await runWorker(live,f.options);
 assert.equal(result.status,'paused');
 assert.deepEqual(f.calls,['lease','start','token']);
});
