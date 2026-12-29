// Temporary read-only preview reproduction. Never use a CRM database or delivery service.
import {verifyIntroContact} from '../dashboard-intro.mjs';
import {readPublicPage,modelJSON} from '../discovery.mjs';
const e=process.env;
if(e.CONTEXT!=='deploy-preview'||!e.DANIEL_EVIDENCE_PROBE_1229)process.exit(0);
const cfg=JSON.parse(e.DANIEL_EVIDENCE_PROBE_1229);
if(cfg.sha!==e.COMMIT_REF||Date.now()>cfg.until)process.exit(0);
const env={OPENAI_API_KEY:e.OPENAI_API_KEY};
const mark=state=>fetch('https://bannersonthefly.com/daniel?evprobe='+state,{redirect:'manual',signal:AbortSignal.timeout(7000)}).catch(()=>{});
const norm=x=>String(x??'').trim().replace(/\s+/g,' ').toLowerCase();
const kind=x=>x===true?'yes':x===false?'no':x==null?'absent':Array.isArray(x)?'array':typeof x;
function explain(c,pages){
 const issues=[];
 if(!c?.company)issues.push('missing-company');
 if(!/\b(banners?|signage|signs?|displays?)\b/i.test(c?.opportunity||''))issues.push('opportunity-'+kind(c?.opportunity));
 if(c?.recurring_buyer!==true)issues.push('recurring-'+kind(c?.recurring_buyer));
 if(/printer|printing|sign shop|signage supplier|print broker/i.test(c?.segment||''))issues.push('supplier');
 if(!Array.isArray(c?.facts)||c.facts.length<2)issues.push('count');
 if(Array.isArray(c?.facts))c.facts.slice(0,6).forEach((f,i)=>{
  const quote=norm(String(f?.quote||'').trim().replace(/^["“]|["”]$/g,''));
  const page=pages.find(p=>p.url===f?.url||p.requestedUrl===f?.url);
  if(!page)issues.push(i+'-url-'+(pages.some(p=>norm(p.text).includes(quote))?'other-match':'no-match'));
  else if(quote.length<12)issues.push(i+'-short');
  else if(!norm(page.text).includes(quote)){
   const simple=s=>norm(s).replace(/[’‘]/g,"'").replace(/[“”]/g,'"').replace(/[–—]/g,'-');
   issues.push(i+'-quote-'+(simple(page.text).includes(simple(quote))?'punctuation':pages.some(p=>norm(p.text).includes(quote))?'other-page':'absent'));
  }
 });
 return issues.join('-')||'all';
}
await mark('started');
await Promise.all(cfg.rows.map(async(row,i)=>{
 const sql=async()=>[{...row,contact_id:crypto.randomUUID(),research:{requires_revalidation:true}}];
 const pages=[];
 const readPage=async url=>{const p=await readPublicPage(url);pages.push({...p,requestedUrl:url});return p};
 const research=async(...args)=>{
  const r=await modelJSON(...args);
  if(args[2].pages&&!args[2].candidate)await mark(i+'-extract-'+explain(r.value,pages));
  return r;
 };
 try{await verifyIntroContact(sql,env,crypto.randomUUID(),{research,readPage});await mark(i+'-verified')}
 catch(err){await mark(i+'-stopped-'+(['account','evidence_extraction','official_pages','qualification_review','inbox_role','inbox_publication','inbox_purpose'].includes(err.stage)?err.stage:'other'))}
}));
await mark('finished');
