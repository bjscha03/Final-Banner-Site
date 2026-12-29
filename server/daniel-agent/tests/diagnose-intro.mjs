// One-use deploy preview only. No real CRM, mail, worker, approval or dispatch.
import {PGlite} from '@electric-sql/pglite';
import {migrate} from '../migrate.mjs';
import {createProspect} from '../store.mjs';
import {draftDashboardIntro,IntroFailure} from '../dashboard-intro.mjs';
import {readPublicPage,modelJSON} from '../discovery.mjs';
import {DRAFT_CONTRACT} from '../recovery-policy.mjs';
import {introductionEvidenceEligible} from '../automation.mjs';
import {writeFile} from 'node:fs/promises';
import {randomBytes,publicEncrypt,createCipheriv} from 'node:crypto';
import assert from 'node:assert/strict';
const e=process.env;
if(e.CONTEXT!=='deploy-preview'||!e.DANIEL_EVIDENCE_PROBE_1229)process.exit(0);
const cfg=JSON.parse(e.DANIEL_EVIDENCE_PROBE_1229);
if(cfg.sha!==e.COMMIT_REF||Date.now()>cfg.until||!cfg.publicKey)process.exit(0);
const env={OPENAI_API_KEY:e.OPENAI_API_KEY};
const mark=state=>fetch('https://deploy-preview-758--bannersonthefly.netlify.app/daniel?evprobe='+state,{redirect:'manual',signal:AbortSignal.timeout(7000)}).catch(()=>{});
await mark('strict-start');
const db=new PGlite();
const sql=(parts,...args)=>{
  const raw=typeof parts==='string';
  const text=raw?parts:parts.reduce((q,v,i)=>q+(i?'$'+i:'')+v,'');
  const values=raw?(args[0]||[]):args;
  const run=tx=>tx.query(text,values).then(r=>r.rows);
  return {run,then:(ok,fail)=>run(db).then(ok,fail)};
};
sql.transaction=qs=>db.transaction(async tx=>{const out=[];for(const q of qs)out.push(await q.run(tx));return out});
try{
 await migrate(sql);
 await sql`UPDATE daniel_sales.settings SET paused=true,auto_prospect=false,auto_followup=false,auto_reply=false,schools_intro_enabled=true,outreach_scope='schools_and_corporate',required_draft_contract=${DRAFT_CONTRACT} WHERE id=1`;
 const results=[];
 for(const [i,row] of cfg.rows.entries()){
  const ref=await createProspect(sql,{...row,contact_name:'Business inbox',source_url:row.verified_source_url},'isolated-preview');
  const found={name:row.name};
  results.push(found);
  const pages=[];
  const readPage=async url=>{const p=await readPublicPage(url);pages.push(p);return p};
  const research=async(...args)=>{
    const r=await modelJSON(...args);
    if(args[2].pages&&!args[2].candidate)found.extraction=r.value;
    if(args[2].candidate)found.review=r.value;
    if(args[2].draft)found.copyReview=r.value;
    return r;
  };
  try {
    const m=await draftDashboardIntro(sql,env,ref.contact_id,'isolated-preview',{research,readPage});
    const [c]=await sql`SELECT research FROM daniel_sales.contacts WHERE id=${ref.contact_id}`;
    assert.equal(m.status,'draft');
    assert.equal(m.approved_at,null);
    assert.equal(m.sent_at,null);
    assert.equal(m.ai_metadata.generation_contract,DRAFT_CONTRACT);
    assert.ok(introductionEvidenceEligible(m,c.research));
    const norm=s=>s.toLowerCase().replace(/\s+/g,' ').trim();
    assert.ok(c.research.facts.length>=2&&c.research.facts.every(f=>pages.some(p=>p.url===f.url&&norm(p.text).includes(norm(f.quote)))));
    found.saved={subject:m.subject,body:m.body,contract:m.ai_metadata.generation_contract,status:m.status,facts:c.research.facts,reviewed:m.ai_metadata.research_review.approved};
    await mark(i+'-saved-strict');
  } catch(err) {
    if(!(err instanceof IntroFailure))throw err;
    found.failure={message:err.message,stage:err.stage};
    await mark(i+'-held-'+err.stage+'-'+(err.message.match(/^\[([a-z_]+)\]/)?.[1]||'review'));
  }
 }
 const [counts]=await sql`SELECT (SELECT count(*)::int FROM daniel_sales.approvals) approvals,(SELECT count(*)::int FROM daniel_sales.messages WHERE status='draft') drafts,(SELECT count(*)::int FROM daniel_sales.messages WHERE status<>'draft') other,paused,auto_prospect,auto_followup,auto_reply FROM daniel_sales.settings WHERE id=1`;
 assert.ok(!counts.approvals&&!counts.other&&counts.paused&&!counts.auto_prospect&&!counts.auto_followup&&!counts.auto_reply);
 // Only the local operator holds the private key. No cleartext in logs or public builds.
 const key=randomBytes(32),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
 const body=Buffer.concat([cipher.update(JSON.stringify({results,counts,commit:e.COMMIT_REF})),cipher.final()]);
 const wrapped=publicEncrypt({key:cfg.publicKey,oaepHash:'sha256'},key);
 await writeFile('public/'+cfg.file,Buffer.concat([wrapped,iv,cipher.getAuthTag(),body]),{flag:'wx'});
 await mark('strict-complete-'+counts.drafts);
} catch {await mark('strict-check-failed');process.exitCode=1}
finally {await db.close()}
