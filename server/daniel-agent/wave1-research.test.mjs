import test from 'node:test';
import assert from 'node:assert/strict';
import {createTestDatabase,TEST_NOW} from './tests/test-database.mjs';
import {createProspect} from './store.mjs';
import {revalidateBacklog} from './backlog-revalidation.mjs';
import {replenishQualifiedIntroductions} from './qualified-intro-supply.mjs';

test('Wave 1 recipients and role holds never enter research or introduction rebuilds',async()=>{
 const f=await createTestDatabase();
 const {sql}=f;
 const settings={outreach_scope:'schools_only',schools_intro_enabled:true,auto_prospect:false};
 try{
  // In-memory schools have synthetic addresses. Only IDs come from the fixed roster.
  await sql`INSERT INTO daniel_sales.accounts(id,name,website,segment,outreach_campaign)
   SELECT account_id,'Fixture school','https://fixture.test','Education','schools-2027' FROM daniel_sales.wave1_roster`;
  await sql`INSERT INTO daniel_sales.contacts(id,account_id,email,verified_source_url,research)
   SELECT contact_id,account_id,contact_id::text||'@fixture.test','https://fixture.test','{"requires_revalidation":true}'::jsonb
   FROM daniel_sales.wave1_roster`;
  await sql`INSERT INTO daniel_sales.opportunities(account_id,next_action,next_action_at)
   SELECT account_id,'Research',now() FROM daniel_sales.wave1_roster`;
  const snapshot=()=>sql`SELECT id,email,research,verified_source_url FROM daniel_sales.contacts ORDER BY id`;
  const before=await snapshot();
  assert.equal(before.length,31);
  const unexpected=()=>assert.fail('Protected contact entered automated processing');
  assert.equal(await revalidateBacklog(sql,{},'fixture',{settings,research:unexpected}),null);
  assert.deepEqual(await snapshot(),before);

  // A later school still receives normal research and can update its inbox.
  const website='https://other.test';
  const other=await createProspect(sql,{name:'Other High School',website,source_url:website,
   contact_name:'Office',email:'original@other.test',segment:'Education',outreach_campaign:'schools-2027'},'fixture');
  const candidate={website,contact_url:website,email:'office@other.test'};
  const result=await revalidateBacklog(sql,{},'fixture',{
   settings,research:async()=>({value:{...candidate,approved:true},responseId:'fixture'}),
   readPage:async()=>({url:website,text:'Fixture school office'}),validate:()=>({}),
  });
  assert.equal(result.status,'backlog_promoted');
  assert.equal(result.opportunityId,other.opportunity_id);
  assert.equal((await sql`SELECT email FROM daniel_sales.contacts WHERE id=${other.contact_id}`)[0].email,candidate.email);
  assert.deepEqual((await snapshot()).filter(c=>c.id!==other.contact_id),before);

  // Even if a roster school is later qualified and has no queued message,
  // regeneration cannot create a substitute introduction.
  await sql`UPDATE daniel_sales.opportunities SET stage='qualified'`;
  await sql`UPDATE daniel_sales.contacts SET research=${JSON.stringify({
   verified:true,verified_at:TEST_NOW,reviewer:{response_id:'fixture'},
  })}::jsonb WHERE id IN (SELECT contact_id FROM daniel_sales.wave1_roster)`;
  const supply=await replenishQualifiedIntroductions(sql,{},settings,{
   now:new Date(TEST_NOW),draft:unexpected,review:unexpected,
  });
  assert.equal(supply.status,'no_eligible_qualified_drafts');
  assert.equal((await sql`SELECT id FROM daniel_sales.messages`).length,0);
 }finally{await f.close();}
});
