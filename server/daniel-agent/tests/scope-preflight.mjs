// Single-use PR test. Only public-source verification in ephemeral PostgreSQL.
// No production database, CRM, mail, approval or dispatch clients.
import {createTestDatabase} from './test-database.mjs';
import {setOutreachScope,assignBusinessCampaign} from '../campaign-settings.mjs';
import {createProspect} from '../store.mjs';
import {campaignAllowed} from '../schools-policy.mjs';
import {checkIntroContact,readIntroSources,verifyIntroContact} from '../dashboard-intro.mjs';
import {modelJSON,readPublicPage} from '../discovery.mjs';
import {inboxPublished} from '../inbox-verification.mjs';
import assert from 'node:assert/strict';
const env=process.env;
if(env.CONTEXT!=='deploy-preview'||!env.DANIEL_SCOPE_PREFLIGHT)process.exit(0);
const config=JSON.parse(env.DANIEL_SCOPE_PREFLIGHT);
if(config.commit!==env.COMMIT_REF||Date.now()>config.expires||(String(env.REVIEW_ID)!=='757'&&env.DEPLOY_PRIME_URL!=='https://deploy-preview-757--bannersonthefly.netlify.app'))process.exit(0);
const mark=async state=>{await fetch('https://deploy-preview-757--bannersonthefly.netlify.app/daniel?scope-qa='+state,{signal:AbortSignal.timeout(8000),redirect:'manual'}).catch(()=>{});};
const opts={OPENAI_API_KEY:env.OPENAI_API_KEY};
let f;
const stages=['account','inbox_role','official_pages','inbox_publication','evidence_extraction','inbox_purpose','qualification_review','configuration'];
let step='initialization';
try {
 await mark('start-'+Number(!!opts.OPENAI_API_KEY));
 f=await createTestDatabase({clock:new Date().toISOString()});
 const {sql}=f;
 await sql`UPDATE daniel_sales.settings SET outreach_scope='schools_only',schools_intro_enabled=true,paused=true,auto_prospect=false,auto_followup=false WHERE id=1`;
 step='scope';
 const {settings}=await setOutreachScope(sql,{outreach_scope:'schools_and_corporate',expected_outreach_scope:'schools_only'},'isolated-test');
 assert.ok(settings.paused&&!settings.auto_prospect&&!settings.auto_followup&&settings.outreach_scope==='schools_and_corporate');
 for(const [i,r] of config.rows.entries()){
   step='import';
   const p=await createProspect(sql,{...r,source_url:r.verified_source_url,contact_name:'Business inbox'},'isolated-test');
   assert.ok(!campaignAllowed(settings,r));
   step='assignment';
   await assignBusinessCampaign(sql,{account_id:p.id,outreach_campaign:'business-2027'},'isolated-test');
   const [a]=await sql`SELECT * FROM daniel_sales.accounts WHERE id=${p.id}`;
   assert.ok(campaignAllowed(settings,a)&&!campaignAllowed({outreach_scope:'schools_only'},a));
   await mark(i+'-scope-ok');
   try {
     const row=await checkIntroContact(sql,p.contact_id);
     await mark(i+'-role-ok');
     const cache=new Map();
     async function readPage(url) {
       if(!cache.has(url))cache.set(url,readPublicPage(url));
       return cache.get(url);
     }
     const {pages,contactPage}=await readIntroSources(row,readPage);
     assert.ok(inboxPublished(contactPage.text,row.email));
     await mark(i+'-public-'+pages.length+'-home-'+Number(contactPage.url===r.website));
     const research=async(...args)=>{
       const result=await modelJSON(...args);
       const v=result.value;
       if(args[3]?.search)await mark(i+'-search-exact-'+Number(v?.email?.toLowerCase()===row.email));
       else if(args[2].candidate)await mark(i+'-review-'+Number(v?.approved===true)+'-purpose-'+Number(v?.business_inquiries===true));
       else await mark(i+'-extract-'+Number(v?.email?.toLowerCase()===row.email)+'-facts-'+(v?.facts?.length||0)+'-recurring-'+Number(v?.recurring_buyer===true));
       return result;
     };
     const result=await verifyIntroContact(sql,opts,p.contact_id,{research,readPage});
     assert.ok(result.evidence.verified&&result.evidence.recurring_buyer&&result.evidence.reviewer.response_id);
     await mark(i+'-qualified');
   }catch(err){await mark(i+'-held-'+(stages.includes(err?.stage)?err.stage:'unknown'));}
 }
 step='verify';
 const [counts]=await sql`SELECT (SELECT count(*)::int FROM daniel_sales.messages) m,(SELECT count(*)::int FROM daniel_sales.approvals) a`;
 assert.equal(counts.m+counts.a,0);
 await mark('done-zero-outbox');
} catch {await mark('stopped-'+step);process.exitCode=1}
finally{if(f)await f.close()}
