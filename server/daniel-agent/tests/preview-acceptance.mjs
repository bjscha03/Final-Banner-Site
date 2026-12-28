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
 if(cfg.stage==='preflight'||cfg.stage==='paused') {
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
     if(cfg.stage==='queue')assert.ok(sent.length===2&&pending.length===1&&!queued.length);
     if(cfg.stage==='suppressed')assert.ok(sent.length===2&&!pending.length&&!queued.length&&messages.some(m=>m.kind==='followup'&&m.status==='blocked'&&!m.provider_message_id));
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

// Controlled stage resume 1798461016691
