import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './tests/holiday-fixture.mjs';
import {runWorker} from './worker.mjs';
import {BOF_SENDER} from './identity.mjs';

const live={CONTEXT:'production',DANIEL_AGENT_MODE:'live',DANIEL_CUTOVER_APPROVED:'true',DANIEL_SENDER_EMAIL:BOF_SENDER,DANIEL_ALLOWED_HOST:'fixture.test',DANIEL_SESSION_SECRET:'fixture-test-signing-secret'};
const monday=Date.parse('2026-12-21T13:00:00Z');
const day=86400000,slot=900000;
const first=monday+45*slot;
async function setup(t) {
  const f=await fixture(t);
  const {sql}=f;
  const accepted=[];
  t.mock.timers.enable({apis:['Date'],now:monday-day});
  const run=async (time,options={},env=live)=>{
    await f.setClock(time);
    t.mock.timers.setTime(time);
    const result=await runWorker(env,{
      sql,promoSql:sql,now:new Date(time),verifyIdentity:async()=>{},
      accessToken:async()=>'fixture',syncMailbox:async()=>({complete:true}),
      request:async()=>assert.fail('No network access'),
      send:async(_,mail)=>{accepted.push(mail);return {id:'mail-'+accepted.length,threadId:'thread-'+accepted.length};},
      getMessage:async()=>({payload:{headers:[{name:'Message-ID',value:'<fixture@test>'}]}}),
      ...options
    });
    const [s]=await sql`SELECT * FROM daniel_sales.settings WHERE id=1`;
    assert.ok(s.paused && !s.auto_prospect && !s.auto_reply && !s.auto_followup);
    assert.equal(s.outreach_scope,'schools_only');
    for (const key of ['discovery','businessOfferRetries','qualifiedSupply','reportEmail']) assert.ok(!(key in result));
    return result;
  };
  const complete=async()=>{
    await f.setClock(monday+43*slot);
    await f.completeIndiana();
  };
  return {sql,run,complete,accepted};
}

test('Indiana first, then 2/25/8 in Eastern slots, only the exact 35, no follow-ups',async t=>{
  const {sql,run,complete,accepted}=await setup(t);
  assert.equal((await run(monday-day)).sent,0);
  assert.equal((await run(monday)).sent,0);
  assert.equal((await sql`SELECT id FROM daniel_sales.messages WHERE status='queued'`).length,23);
  await complete();
  assert.equal((await run(first-slot)).sent,0); // only 23 available at 7 PM
  assert.equal((await run(first)).sent,1);
  assert.equal((await run(first+60000)).sent,0);
  assert.equal((await run(first+slot)).sent,0);
  assert.equal((await run(first+2*slot)).sent,1);
  assert.equal((await run(first+3*slot)).sent,0);
  for(const [offset,count] of [[day,25],[2*day,8]]){
    for(let i=0;i<count;i++){
      const time=monday+offset+Math.ceil(i*48/25)*slot;
      assert.equal((await run(time)).sent,1,'slot '+new Date(time).toISOString());
    }
  }
  assert.deepEqual(accepted.map(x=>x.to),Array.from({length:35},(_,i)=>'office'+(i+1)+'@fixture.test'));
  for(const [i,m] of accepted.entries()){
    assert.equal(m.subject,'Holiday banner '+(i+1));
    assert.ok(m.html.includes('BUSINESS'+(i+1)+'25'));
  }
  assert.deepEqual((await sql`SELECT sent_count,reserved_count FROM daniel_sales.daily_limits
    WHERE kind='intro' ORDER BY local_date`).map(r=>[r.sent_count,r.reserved_count]),[[25,0],[25,0],[8,0]]);
  assert.equal((await sql`SELECT * FROM daniel_sales.tasks`).length,0);
  assert.equal((await sql`SELECT armed FROM daniel_sales.holiday_2026_control`)[0].armed,false);
});

test('incomplete Indiana, revoked checkout code, preview and manual pause cannot dispatch',async t=>{
  const {sql,run,complete,accepted}=await setup(t);
  await complete();
  await sql`UPDATE daniel_sales.messages SET status='uncertain' WHERE provider_message_id='school-23'`;
  assert.equal((await run(first)).sent,0);
  await sql`UPDATE daniel_sales.messages SET status='sent' WHERE provider_message_id='school-23'`;
  assert.equal((await run(first,{}, {...live,CONTEXT:'deploy-preview'})).sent,0);
  await sql`UPDATE public.discount_codes SET used=true WHERE code='BUSINESS125'`;
  assert.equal((await run(first,{promoSql:async()=>{throw Error('transient');}})).held,1);
  assert.equal((await run(first)).blocked,1);
  assert.equal((await sql`SELECT status FROM daniel_sales.messages WHERE subject='Holiday banner 1'`)[0].status,'blocked');
  await sql`UPDATE public.discount_codes SET used=false WHERE code='BUSINESS125'`;
  await run(first+slot,{syncMailbox:async()=>{
    await sql`UPDATE daniel_sales.settings SET paused=true,updated_at=now()+interval '1 second'`;
    return {complete:true};
  }});
  assert.equal((await run(first+2*slot)).sent,0);
  assert.equal(accepted.length,0);
  assert.equal((await sql`SELECT sent_count FROM daniel_sales.daily_limits`)[0].sent_count,23);
});

test('tamper, suppression, reply, date rollover and a post-claim recipient change fail closed',async t=>{
  const {sql,run,complete,accepted}=await setup(t);
  await complete();
  await sql`UPDATE daniel_sales.contacts SET suppressed_at=now() WHERE email='office1@fixture.test'`;
  await sql`UPDATE daniel_sales.messages SET subject='Edited' WHERE subject='Holiday banner 2'`;
  await sql`UPDATE daniel_sales.contacts SET replied_at=now() WHERE email='office3@fixture.test'`;
  await sql`UPDATE daniel_sales.messages SET body='Changed' WHERE subject='Holiday banner 4'`;
  await sql`UPDATE daniel_sales.approvals SET decision='rejected' WHERE proposal_json->>'recipient'='office5@fixture.test'`;
  assert.equal((await run(first)).sent,0);
  const intercepted=(parts,...args)=>{
    const r=sql(parts,...args);
    if(!parts[0].includes('claim_holiday_2026('))return r;
    return r.then(async rows=>{
      assert.equal(rows[0].subject,'Holiday banner 6');
      await sql`UPDATE daniel_sales.contacts SET email='other@fixture.test' WHERE id=${rows[0].contact_id}`;
      return rows;
    });
  };
  intercepted.transaction=sql.transaction;
  assert.equal((await run(monday+day,{sql:intercepted})).blocked,1);
  assert.equal(accepted.length,0);
  assert.equal((await run(monday+2*day)).sent,1);
  assert.equal(accepted[0].to,'office28@fixture.test');
  assert.equal((await run(monday+3*day)).sent,0);
  assert.equal((await sql`SELECT armed FROM daniel_sales.holiday_2026_control`)[0].armed,false);
});
