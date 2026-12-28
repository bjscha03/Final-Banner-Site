// Temporary PR 756 acceptance client. Runs only for an individually armed
// commit of this branch. No scheduled calls, redirects or automatic retries.
import assert from 'node:assert/strict';
const env=process.env;
const origin='https://deploy-preview-756--bannersonthefly.netlify.app';
if (env.CONTEXT!=='deploy-preview'||!env.DANIEL_QA_ACCEPT) process.exit(0);
const cfg=JSON.parse(env.DANIEL_QA_ACCEPT);
if (!cfg.sha||cfg.sha!==env.COMMIT_REF||!(Date.parse(cfg.until)>Date.now()&&Date.parse(cfg.until)-Date.now()<=86400000))process.exit(0);
const ref='fix/daniel-reviewed-dashboard-intros-20261228';
const target=env.REVIEW_ID==='756'||env.DEPLOY_PRIME_URL?.replace(/\/$/,'')===origin;
const branch=env.BRANCH===ref||env.HEAD===ref;
const observe=async stage=>{await fetch(origin+'/daniel?qa='+stage,{redirect:'error',signal:AbortSignal.timeout(15000)});};
await observe('start-'+Number(target)+'-'+Number(branch)+'-'+Number(!!env.ADMIN_PASSWORD));
assert.ok(target && branch);
let cookie, phase='login';
async function api(path,body,expected=200){
 const r=await fetch(origin+'/api/daniel/'+path,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{origin,cookie:cookie||'','content-type':'application/json'},body:body?JSON.stringify(body):undefined});
 if(r.status!==expected)throw Error('unexpected status');
 if(path==='login')cookie=r.headers.get('set-cookie')?.split(';')[0];
 return r.json();
}
try{
 assert.ok(env.ADMIN_PASSWORD);
 await api('login',{password:env.ADMIN_PASSWORD});
 assert.ok(cookie?.startsWith('daniel_session='));
 phase='identity';
 const proof=await api('test/gmail/evidence');
 assert.ok(proof.database==='daniel_preview'&&proof.role==='daniel_preview_app');
 assert.ok(proof.verificationStatus==='accepted'&&proof.tokenRefresh&&proof.sender==='info@bannersonthefly.com');
 assert.ok(proof.recipients.length===1&&proof.recipients[0]===cfg.address);
 phase='context';
 const d=await api('data');
 assert.ok(d.config.deploymentContext==='deploy-preview'&&d.config.mode==='preview'&&!d.config.liveEmailEnabled&&d.config.gmailTestEnabled);
 assert.ok(d.config.gmailTestUntil===cfg.until&&d.config.aiConfigured);
 assert.ok(d.controls.configurationReady&&!d.settings.auto_reply&&d.settings.reply_mode==='manual_only');
 assert.ok(!d.settings.wave1_active&&!d.settings.wave1_armed_at&&!d.settings.cold_outreach_paused);
 assert.ok(d.approvals.every(a=>a.decision!=='pending'));
 assert.ok(!d.runs.some(r=>r.status==='running'||r.status==='queued'));
 const contacts=d.contacts.filter(c=>c.email.toLowerCase()===cfg.address);
 const match=contacts[0];
 const messages=d.messages.filter(m=>m.contact_id===match?.id&&m.direction==='outbound');
 const sent=messages.filter(m=>m.status==='sent');
 const queued=messages.filter(m=>m.status==='queued');
 const pending=d.tasks.filter(t=>t.contact_id===match?.id&&t.kind==='followup'&&t.status==='pending');
 const contract='daniel-strict-metadata-20261102';
 phase='fixtures';
 assert.ok(!d.messages.some(m=>['uncertain','sending'].includes(m.status)||m.status==='queued'&&m.contact_id!==match?.id));
 async function verifyMail(m){
   const evidence=await api('test/gmail/evidence?id='+m.id);
   assert.ok(evidence.id===m.provider_message_id&&evidence.threadId===m.thread_key&&evidence.headers.To.toLowerCase().includes(cfg.address));
   assert.ok(evidence.headers.From.includes('info@bannersonthefly.com')&&evidence.headers['Message-ID']===m.rfc_message_id);
   if(m.kind==='followup') {
     const first=sent.find(i=>i.kind==='intro');
     assert.ok(evidence.threadId===first.thread_key&&evidence.headers['In-Reply-To']===first.rfc_message_id);
   }
   await api('controls?qa=verified-'+m.id+'-inbox-'+Number(evidence.labelIds.includes('INBOX')));
   return evidence.headers;
 }
 if(cfg.stage==='optout'){
     assert.ok(d.settings.paused&&!d.settings.auto_followup&&!d.settings.auto_prospect);
     assert.ok(contacts.length===1&&match.id===cfg.contactId&&match.research.qa===true&&!match.replied_at&&!match.suppressed_at);
     assert.ok(sent.length===2&&sent.every(m=>m.ai_metadata.gmail_test===true&&m.provider_message_id)&&messages.length===4);
     assert.ok(queued.length===1&&queued[0].id===cfg.blocked&&!pending.length);
     const after=queued[0];
     assert.ok(after.kind==='followup'&&after.attempt_count===0&&!after.provider_message_id&&after.approved_by==='daniel-policy');
     assert.ok(after.ai_metadata.generation_contract===contract&&after.ai_metadata.followup_review.approved===true);
     await api('controls?qa=before-optout-'+after.id);
     phase='unsubscribe-confirmation';
     const linkHeaders=await verifyMail(sent.find(m=>m.kind==='followup'));
     assert.ok(linkHeaders['List-Unsubscribe-Post']==='List-Unsubscribe=One-Click');
     const url=new URL(linkHeaders['List-Unsubscribe'].replace(/^<|>$/g,''));
     assert.ok(url.origin===origin&&!url.username&&!url.password&&url.pathname==='/api/daniel/unsubscribe');
     assert.ok(url.searchParams.get('e')===cfg.address&&url.searchParams.get('t'));
     const confirmation=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(20000)});
     assert.ok(confirmation.ok&&(await confirmation.text()).includes('Unsubscribe me'));
     const before=await api('data');
     assert.ok(!before.contacts.find(c=>c.id===match.id).suppressed_at&&before.messages.find(m=>m.id===after.id).status==='queued');
     await api('controls?qa=confirmed-queued-'+after.id);
     phase='unsubscribe-post';
     const result=await fetch(url,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'List-Unsubscribe=One-Click',redirect:'error',signal:AbortSignal.timeout(20000)});
     assert.ok(result.ok&&(await result.text()).includes('You are unsubscribed'));
     const final=await api('data');
     assert.ok(final.contacts.find(c=>c.id===match.id).suppressed_at);
     assert.ok(final.messages.find(m=>m.id===after.id).status==='blocked');
     assert.ok(!final.tasks.some(t=>t.contact_id===match.id&&t.status==='pending'));
     assert.ok(final.messages.find(m=>m.id===after.id).attempt_count===0);
     assert.ok(final.opportunities.find(o=>o.account_id===match.account_id).stage==='do_not_contact');
     assert.ok(final.suppressions.some(s=>s.email===cfg.address&&s.actor==='unsubscribe-link'));
     await api('controls?qa=after-optout-'+after.id);
 }else if(cfg.stage==='proof'){
   assert.ok(d.settings.paused&&!d.settings.auto_prospect&&!d.settings.auto_followup&&contacts.length===1&&match.id===cfg.contactId&&match.research.qa===true);
   assert.ok(sent.length>0&&sent.every(m=>m.ai_metadata.gmail_test===true&&m.provider_message_id));
   phase='verify-headers';
   for(const m of sent)await verifyMail(m);
 }else if(cfg.stage==='preflight'||cfg.stage==='paused') {
   assert.ok(d.settings.paused&&!d.settings.auto_followup&&!d.settings.auto_prospect&&!contacts.length);
   if(cfg.stage==='paused'){
     phase='paused';
     const job=await api('test/gmail/run',{discover:false});
     assert.ok(job.status==='queued'&&job.runId);
   }
 }else {
   assert.ok(!d.settings.paused&&d.settings.auto_followup&&d.settings.auto_prospect);
   assert.ok(['discover','resume','intro','followup','queue','suppressed'].includes(cfg.stage));
   if(cfg.stage==='discover'){
     assert.ok(!contacts.length&&!d.suppressions.some(s=>s.email===cfg.address));
   }else{
     assert.ok(contacts.length===1&&match.research.qa===true&&match.id===cfg.contactId&&!match.replied_at);
     assert.ok(messages.every(m=>m.ai_metadata.generation_contract===contract));
     assert.ok(sent.every(m=>m.ai_metadata.gmail_test===true&&m.provider_message_id));
     assert.ok(cfg.stage==='suppressed'?match.suppressed_at:!match.suppressed_at);
     if(cfg.stage==='resume')assert.ok(!messages.length&&!pending.length&&match.research.verified&&match.research.reviewer.response_id);
     if(cfg.stage==='intro')assert.ok(!sent.length&&queued.length===1&&queued[0].kind==='intro'&&queued[0].ai_metadata.research_review.approved);
     if(cfg.stage==='followup')assert.ok(sent.length===1&&sent[0].kind==='intro'&&
        ((pending.length===1&&!queued.length)||(queued.length===1&&queued[0].kind==='followup'&&queued[0].ai_metadata.followup_review.approved)));
     if(cfg.stage==='queue'){
       const previous=messages.find(m=>m.id===cfg.rejected);
       assert.ok(messages.length===3&&previous.status==='draft'&&previous.ai_metadata.followup_review.approved===false&&previous.attempt_count===0);
       assert.ok(sent.length===2&&pending.length===1&&pending[0].id===cfg.newTask&&!queued.length&&!cfg.testNow);
       assert.ok(Date.now()-Date.parse(sent.find(m=>m.kind==='followup').sent_at)<3600000);
     }
     if(cfg.stage==='suppressed'){
       assert.ok(sent.length===2&&!pending.length&&!queued.length&&messages.length===4);
       const blocked=messages.filter(m=>m.kind==='followup'&&m.status==='blocked'&&!m.provider_message_id&&m.attempt_count===0);
       assert.ok(blocked.length===2&&blocked.some(m=>m.id===cfg.blocked&&m.ai_metadata.followup_review.approved===true));
       assert.ok(blocked.some(m=>m.id===cfg.rejected&&m.ai_metadata.followup_review.approved===false));
     }
     for(const m of sent){
       const proof=await api('test/gmail/evidence?id='+m.id);
       assert.ok(proof.id===m.provider_message_id&&proof.headers.To.includes(cfg.address)&&proof.headers.From.includes('info@bannersonthefly.com'));
       if(m.kind==='followup'){
         const first=sent.find(m=>m.kind==='intro');
         assert.ok(proof.threadId===first.thread_key&&proof.headers['In-Reply-To']===first.rfc_message_id);
       }
     }
   }
   phase='controlled-run';
   if(cfg.stage==='resume'){
     const response=await api('draft/ai',{contact_id:match.id,kind:'intro'},422);
     assert.match(response.error,/controlled Gmail test/);
   }
   const job=await api('test/gmail/run',{discover:['discover','resume'].includes(cfg.stage),...(cfg.testNow?{testNow:cfg.testNow}:{})});
   assert.ok(job.status==='queued'&&job.runId);
   if(cfg.stage==='followup'){
     phase='awaiting-sent-followup';
     let reply;
     for(let poll=0;poll<72;poll++){
       await new Promise(r=>setTimeout(r,5000));
       const current=await api('data');
       const run=current.runs.find(r=>r.id===job.runId);
       if(!run||['queued','running'].includes(run.status))continue;
       assert.ok(run.status==='completed'&&run.summary.gmailTest===true&&run.summary.gmailTestSent===1);
       const sentNow=current.messages.filter(m=>m.contact_id===match.id&&m.direction==='outbound'&&m.status==='sent');
       assert.ok(sentNow.length===2);
       reply=sentNow.find(m=>m.kind==='followup');
       break;
     }
     assert.ok(reply&&reply.ai_metadata.gmail_test===true&&reply.provider_message_id&&reply.ai_metadata.followup_review.approved);
     phase='verify-reply';
     const headers=await verifyMail(reply);
     assert.ok(headers['List-Unsubscribe-Post']==='List-Unsubscribe=One-Click'&&headers['List-Unsubscribe']);
   }
   if(cfg.stage==='queue'){
     phase='awaiting-qa-followup';
     let after;
     for(let poll=0;poll<72;poll++){
       await new Promise(r=>setTimeout(r,5000));
       const current=await api('data');
       const run=current.runs.find(r=>r.id===job.runId);
       if(!run||['queued','running'].includes(run.status))continue;
       assert.ok(run.status==='completed'&&run.summary.gmailTest===true&&run.summary.gmailTestSent===0);
       const outgoing=current.messages.filter(m=>m.contact_id===match.id&&m.direction==='outbound');
       const held=outgoing.filter(m=>m.kind==='followup'&&m.status==='queued'&&!m.provider_message_id&&m.attempt_count===0);
       assert.ok(held.length===1&&held[0].ai_metadata.generation_contract===contract&&held[0].ai_metadata.followup_review.approved);
       assert.ok(outgoing.find(m=>m.id===cfg.rejected).status==='draft');
       assert.ok(held[0].idempotency_key==='task:'+cfg.newTask&&held[0].approved_by==='daniel-policy');
       assert.ok(outgoing.length===4&&outgoing.filter(m=>m.status==='sent').length===2);
       after=held[0];
       break;
     }
     assert.ok(after);
     await api('controls?qa=queued-'+after.id);
     phase='unsubscribe-confirmation';
     const linkHeaders=await verifyMail(sent.find(m=>m.kind==='followup'));
     assert.ok(linkHeaders['List-Unsubscribe-Post']==='List-Unsubscribe=One-Click');
     const url=new URL(linkHeaders['List-Unsubscribe'].replace(/^<|>$/g,''));
     assert.ok(url.origin===origin&&!url.username&&!url.password&&url.pathname==='/api/daniel/unsubscribe');
     assert.ok(url.searchParams.get('e')===cfg.address&&url.searchParams.get('t'));
     const confirmation=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(20000)});
     assert.ok(confirmation.ok&&(await confirmation.text()).includes('Unsubscribe me'));
     const before=await api('data');
     assert.ok(!before.contacts.find(c=>c.id===match.id).suppressed_at&&before.messages.find(m=>m.id===after.id).status==='queued');
     await api('controls?qa=confirmed-queued-'+after.id);
     phase='unsubscribe-post';
     const result=await fetch(url,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'List-Unsubscribe=One-Click',redirect:'error',signal:AbortSignal.timeout(20000)});
     assert.ok(result.ok&&(await result.text()).includes('You are unsubscribed'));
     const final=await api('data');
     assert.ok(final.contacts.find(c=>c.id===match.id).suppressed_at);
     assert.ok(final.messages.find(m=>m.id===after.id).status==='blocked');
     assert.ok(!final.tasks.some(t=>t.contact_id===match.id&&t.status==='pending'));
   }
 }
 phase='verified';
 await api('controls?qa='+cfg.stage+'-verified');
 console.log('Isolated Daniel QA checks passed for '+cfg.stage);
} catch {
 await observe('stopped-'+phase).catch(()=>{});
 console.error('Isolated Daniel QA stopped at '+phase);
 process.exitCode=1;
} finally {
 if(cookie)await api('logout',{}).catch(()=>{});
}

// Controlled stage suppressed 1798464993765
