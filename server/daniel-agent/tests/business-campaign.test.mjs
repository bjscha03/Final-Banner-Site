import test from 'node:test';
import assert from 'node:assert/strict';
import {createTestDatabase} from './test-database.mjs';
import {createProspect, saveDraft} from '../store.mjs';
import {generateDraft} from '../ai.mjs';
import {draftDashboardIntro} from '../dashboard-intro.mjs';
import {DRAFT_CONTRACT} from '../recovery-policy.mjs';
import {routeApproval} from '../automation.mjs';
import {campaignAllowed, BUSINESS_SEGMENTS, BUSINESS_CAMPAIGN, COMBINED_SCOPE} from '../schools-policy.mjs';
import {businessOfferBody} from '../business-offer.mjs';
import {revalidateBacklog} from '../backlog-revalidation.mjs';
import {replenishQualifiedIntroductions} from '../qualified-intro-supply.mjs';
import {validateEvidence} from '../discovery.mjs';

const env={OPENAI_API_KEY:'fixture-only'};
const website='https://garden.example.test/';
const email='info@garden.example.test';
const facts=['Garden tours take place every Saturday.', 'Tour visitors enter through the east gate.'].map(quote=>({url:website,quote}));
const candidate={company:'East Gardens',email,website,segment:'event organization',contact_url:website,
  recurring_buyer:true,facts,opportunity:'Directional banners for garden tours'};
const account={name:candidate.company,website,email,segment:candidate.segment,
  source_url:website,contact_name:'Garden team',outreach_campaign:BUSINESS_CAMPAIGN};
const copy={subject:'East gate for garden tours',body:'If a Saturday garden tour needs directions, a vinyl banner could guide visitors to the east gate. Would an entrance layout be useful?',
  classification:'routine_product',requires_approval:false,reason:'Garden tours and directional signage.',fact_ids:['products']};
const readPage=async url=>({url,text:[email,...facts.map(x=>x.quote)].join(' ')});
const research=async (e,p,input,options)=>({
  value:input.candidate||input.draft?{approved:true,reason:'Supported by the official page.'}:candidate,
  responseId:options?.search?'fixture-research':input.draft?'fixture-review':'fixture-evidence',
});
const draft=(sql,id,kind,config)=>generateDraft(sql,id,kind,config,async()=>Response.json({
  model:'fixture',choices:[{message:{content:JSON.stringify(copy)}}],
}));
async function setup(t,scope,school=false) {
  const f=await createTestDatabase({strictContract:DRAFT_CONTRACT,clock:new Date().toISOString()});
  t.after(f.close);
  const {sql}=f;
  const [settings]=await sql`UPDATE daniel_sales.settings SET outreach_scope=${scope},paused=true,
    schools_intro_enabled=true,auto_prospect=false,auto_followup=false RETURNING *`;
  const contact=await createProspect(sql,school?{...account,segment:'Education',outreach_campaign:'schools-2027'}:account,'fixture');
  return {sql,settings,id:contact.contact_id};
}
const status=async(sql,settings,m)=>(await routeApproval(sql,m,settings,env,{promoSql:sql})).status;
test('same strict corporate intro is scope-held for schools, disabled on school-only permissions, then approved after independent review',async t=>{
  const {sql,id,settings}=await setup(t,COMBINED_SCOPE);
  const message=await draftDashboardIntro(sql,env,id,'fixture',{draft,research,readPage});
  assert.equal(message.status,'draft');
  assert.equal(message.ai_metadata.generation_contract,DRAFT_CONTRACT);
  assert.equal(message.ai_metadata.research_review.response_id,'fixture-review');
  const [schools]=await sql`UPDATE daniel_sales.settings SET outreach_scope='schools_only',auto_prospect=true RETURNING *`;
  assert.equal(await status(sql,schools,message),'campaign_scope_hold');
  assert.equal(await status(sql,settings,message),'automation_disabled');
  assert.equal((await sql`SELECT id FROM daniel_sales.approvals`).length,0);
  const [ready]=await sql`UPDATE daniel_sales.settings SET outreach_scope='schools_and_corporate' RETURNING *`;
  const manual=await saveDraft(sql,{contact_id:id,kind:'intro',subject:'Manual',body:'An unreviewed draft'},'fixture');
  assert.equal(await status(sql,ready,manual),'legacy_hold');
  assert.equal(await status(sql,ready,message),'approved');
  const [record]=await sql`SELECT a.decision,m.status,m.attempt_count,m.provider_message_id,m.ai_metadata->'outreach_offer'->>'offer_type' as type
    FROM daniel_sales.messages m JOIN daniel_sales.approvals a ON a.message_id=m.id WHERE m.id=${message.id}`;
  assert.deepEqual(record,{decision:'approved',status:'queued',attempt_count:0,provider_message_id:null,type:'business'});
});
test('school eligibility, exact draft, review hash, school offer bytes and policy decision agree across scopes', async t=>{
  async function generate(scope){
    const {sql,id,settings}=await setup(t,scope,true);
    const message=await draftDashboardIntro(sql,env,id,'fixture',{draft,research,readPage});
    assert.equal(await status(sql,settings,message),'approved');
    const [row]=await sql`SELECT * FROM daniel_sales.messages WHERE id=${message.id}`;
    const offer=row.ai_metadata.outreach_offer;
    assert.equal(offer.offer_type,'school');
    return {subject:row.subject,body:row.body,reviewHash:row.ai_metadata.research_review.content_hash,
      rendered:businessOfferBody(row,offer),code:offer.code,status:row.status,attempts:row.attempt_count};
  }
  assert.deepEqual(await generate(COMBINED_SCOPE),await generate('schools_only'));
});
test('combined policy accepts only the exact business or school pair, in agreement with the database',async t=>{
  const {sql,settings}=await setup(t,COMBINED_SCOPE);
  for(const segment of [...BUSINESS_SEGMENTS,'Education','retail','business','contractors','private school','',null]){
    for(const outreach_campaign of [BUSINESS_CAMPAIGN,'schools-2027',null,'business','BUSINESS-2027']){
      const expected=outreach_campaign===BUSINESS_CAMPAIGN?BUSINESS_SEGMENTS.includes(segment):outreach_campaign==='schools-2027'&&segment==='Education';
      assert.equal(campaignAllowed(settings,{segment,outreach_campaign}),expected);
      const [match]=await sql`SELECT daniel_sales.campaign_eligible(${COMBINED_SCOPE},${outreach_campaign},${segment}) AS ok`;
      assert.equal(match.ok,expected);
    }
  }
});
test('automatic qualification retains the enrolled inbox and cannot use school-only permission for corporate prospects',async t=>{
  const {sql,settings,id}=await setup(t,COMBINED_SCOPE);
  const [active]=await sql`UPDATE daniel_sales.settings SET paused=false,auto_prospect=true RETURNING *`;
  const run=opts=>revalidateBacklog(sql,env,'fixture',{research,readPage,validate:validateEvidence,...opts});
  assert.equal(await run({settings:{...settings,paused:false},research:()=>assert.fail('Business research disabled')}),null);
  const result=await run({settings:active});
  assert.equal(result.status,'backlog_promoted',result.reason);
  assert.equal((await sql`SELECT email FROM daniel_sales.contacts WHERE id=${id}`)[0].email,email);
  const supply=await replenishQualifiedIntroductions(sql,env,active,{review:research,draft,promoSql:sql});
  assert.equal(supply.approvalStatus,'approved',JSON.stringify(supply));
});
