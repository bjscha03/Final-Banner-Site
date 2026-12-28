import { BUSINESS_CAMPAIGN, BUSINESS_SEGMENTS, SCHOOLS_CAMPAIGN } from '../schools-policy.mjs';

export const client = String.raw`
const $=s=>document.querySelector(s),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let state={},tab=0,selected=null;
const businessSegments=${JSON.stringify(BUSINESS_SEGMENTS)};
const businessCampaign=${JSON.stringify(BUSINESS_CAMPAIGN)};
const schoolsCampaign=${JSON.stringify(SCHOOLS_CAMPAIGN)};
const scopeNames={schools_only:'Schools only',schools_and_corporate:'Schools and corporate accounts'};
const watchingIntros=new Set();
const names=['Overview','Prospects','Conversations','Approvals','Schedule','Suppression','Reports','Audit log','Settings'];
const stageNames=['researched','qualified','contacted','replied','interested','quote_requested','quote_pending_approval','quoted','negotiation','won','lost','nurture','do_not_contact'];
const fmt=d=>d?new Date(d).toLocaleString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+' ET':'—';
const badge=(s,t='')=>'<span class="badge '+t+'">'+esc(String(s||'').replaceAll('_',' '))+'</span>';
const account=id=>state.accounts?.find(a=>a.id===id),contact=id=>state.contacts?.find(c=>c.id===id),opportunity=id=>state.opportunities?.find(o=>o.account_id===id);
const btn=(action,label,id='',cls='')=>'<button class="'+cls+'" data-action="'+action+'" data-id="'+esc(id)+'">'+label+'</button>';
const empty=(title,copy='')=>'<div class="empty"><strong>'+esc(title)+'</strong>'+esc(copy)+'</div>';
const value=(key)=>state.settings?.[key]===undefined?'Migration pending':esc(state.settings[key]);
function toast(msg){$('#toast').textContent=msg;setTimeout(()=>$('#toast').textContent='',6000)}
async function api(path,data){const res=await fetch('/api/daniel/'+path,data===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});const result=await res.json();if(!res.ok){if(res.status===401&&path!=='login')location.reload();throw Error(result.error||'Request failed')}return result;}
async function reload(){state=await api('data');const notice=$('#execution-notice');if(notice)notice.innerHTML='<strong>'+(state.config.liveEmailEnabled?(state.settings.paused?'Production · agent paused':'Production · prospecting active'):'Private preview · live emailing disabled')+'</strong><p>Prospect replies are manual-only in info@bannersonthefly.com for Brandon and John. Daniel never sends a prospect reply. Non-responder follow-ups have a separate control; human responses stop account outreach.</p>';render();}
async function action(path,data,message){const r=await api(path,data);await reload();if(message)toast(message);return r;}
async function watchRun(id){for(let i=0;i<180;i++){await new Promise(r=>setTimeout(r,3000));await reload();const run=state.runs.find(x=>x.id===id);if(run&&!['queued','running'].includes(run.status)){toast('Cycle '+run.status+': '+(run.summary.simulated||0)+' test deliveries; '+(run.summary.sent||0)+' real emails.');return;}}toast('Run is still processing; see Settings for status.');}
function modal(title,body,save,callback){const d=$('#modal');d.innerHTML='<form id="modal-form"><h2>'+esc(title)+'</h2>'+body+'<div id="form-error" role="alert"></div><div class="dialogfoot"><button type="button" id="close-modal">Cancel</button><button class="primary">'+esc(save)+'</button></div></form>';d.showModal();$('#close-modal').onclick=()=>d.close();$('#modal-form').onsubmit=async e=>{e.preventDefault();const b=e.submitter;b.disabled=true;try{await callback(Object.fromEntries(new FormData(e.target)));d.close();}catch(err){$('#form-error').innerHTML='<div class="alert">'+esc(err.message)+'</div>'}finally{b.disabled=false}};}
const field=(label,name,value='',type='text',required=true)=>'<label for="f-'+name+'">'+esc(label)+'</label><input id="f-'+name+'" name="'+name+'" type="'+type+'" value="'+esc(value)+'" '+(required?'required':'')+'>';
const area=(label,name,value='')=>'<label for="f-'+name+'">'+esc(label)+'</label><textarea id="f-'+name+'" name="'+name+'" required>'+esc(value)+'</textarea>';
const select=(label,name,values,value)=>'<label for="f-'+name+'">'+esc(label)+'</label><select id="f-'+name+'" name="'+name+'">'+values.map(v=>'<option value="'+esc(v)+'" '+(v===value?'selected':'')+'>'+esc(v.replaceAll('_',' '))+'</option>').join('')+'</select>';
function localTime(date=new Date()){const d=new Date(date);return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16)}
function metric(label,n,sub){return '<div class="metric"><span class="subtle">'+esc(label)+'</span><b>'+esc(n)+'</b><small>'+esc(sub)+'</small></div>'}
function render(){if(!$('#content'))return;$('#heading').textContent=names[tab];document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',+b.dataset.tab===tab));const views=[overview,prospects,conversations,approvals,schedule,suppression,reports,audit,settings];$('#content').innerHTML=views[tab]();}
function overview(){const open=state.opportunities.filter(o=>!['won','lost','do_not_contact'].includes(o.stage));const pending=state.approvals.filter(a=>a.decision==='pending'),due=state.tasks.filter(t=>t.status==='pending');return '<div class="metrics">'+metric('Active opportunities',open.length,'Corporate & franchise accounts')+metric('Awaiting approval',pending.length,'Includes preserved legacy requests')+metric('Next actions',due.length,'Tasks and follow-ups')+metric('Test deliveries',state.deliveries.length,'Simulated deliveries only')+'</div><div class="grid"><div class="panel"><div class="panelhead"><h2>Pipeline at a glance</h2>'+btn('add-prospect','+ Add prospect','','primary')+'</div>'+pipeline(open.slice(0,8))+'</div><div><div class="panel"><h2>Agent status</h2><p class="statusline"><span class="dot"></span><strong>'+(state.settings.paused?'Paused':state.config.liveEmailEnabled?'Active':'Ready for test runs')+'</strong></p><p class="subtle">Gmail: '+(state.mailbox?.email?esc(state.mailbox.email):'Authorization required')+'</p><p class="subtle">AI drafting: '+(state.config.aiConfigured?'Configured':'Not configured')+'</p><p>Human replies: manual only. Follow-ups: '+(state.settings.auto_followup?'Autonomous':'Disabled')+'.</p><div class="actions">'+btn('run',state.config.liveEmailEnabled?'Run cycle':'Run preview cycle','','primary')+btn('pause',state.settings.paused?'Resume':'Pause')+'</div><p class="fieldhint">Sending always respects current controls, pacing, account replies and suppression.</p></div><div class="panel"><h2>Recent activity</h2>'+state.events.slice(0,5).map(e=>'<div class="timeline">'+esc(e.event_type.replaceAll('_',' '))+'<small>'+esc(e.actor)+' · '+fmt(e.created_at)+'</small></div>').join('')+'</div></div></div>';}
function pipeline(list){if(!list.length)return empty('Build your business pipeline','Add a verified end-customer prospect to get started.');return '<div class="tablewrap"><table><thead><tr><th>Account</th><th>Stage</th><th>Next action</th><th></th></tr></thead><tbody>'+list.map(o=>'<tr><td><div class="rowtitle">'+esc(account(o.account_id)?.name)+'</div><small class="subtle">'+esc(account(o.account_id)?.segment)+'</small> '+(account(o.account_id)?.outreach_campaign?badge(account(o.account_id).outreach_campaign,'teal'):'')+'</td><td>'+badge(o.stage,o.stage==='replied'?'teal':'')+'</td><td>'+esc(o.next_action)+'<div class="subtle">'+fmt(o.next_action_at)+'</div></td><td>'+btn('open','Open',o.account_id)+'</td></tr>').join('')+'</tbody></table></div>';}
function runError(summary={}){
 const reason=summary.error||summary.discoveryError||summary.reportError;
 return reason&&summary.stage?summary.stage+' · '+reason:reason;
}
function introProgress(contactId){
 const job=state.runs.find(r=>r.summary?.contactId===contactId&&r.status.startsWith('intro_'));
 const active=job&&['intro_queued','intro_running'].includes(job.status);
 if(active&&Date.now()-Date.parse(job.started_at)<960000){
  if(job.pollError)return '<div class="alert" role="alert">'+esc(job.pollError)+'</div>';
  watchIntro(job.id,contactId);
  return '<p role="status">Checking official sources, drafting and reviewing this introduction. You can leave this page and come back.</p>';
 }
 const reason=active?'Drafting timed out. Refresh before retrying.':runError(job?.summary);
 return (reason?'<div class="alert" role="alert">'+esc(reason)+'</div>':'')+btn('ai-intro','Generate AI intro',contactId,'primary');
}
async function watchIntro(runId,contactId){
 if(!runId||watchingIntros.has(runId))return;
 watchingIntros.add(runId);
 try{
  for(let i=0;i<240;i++){
   await new Promise(resolve=>setTimeout(resolve,4000));
   const r=await api('draft/ai/status?id='+encodeURIComponent(runId));
   if(r.status==='intro_failed'){
    // Show the job's actual result even if refreshing the whole dashboard would fail.
    const job=state.runs.find(x=>x.id===runId);
    const summary={...job?.summary,contactId,stage:r.stage||job?.summary?.stage,
     error:r.error||job?.summary?.error||'The introduction failed. Check the account before retrying.'};
    if(job)Object.assign(job,{status:r.status,summary});
    else state.runs.push({id:runId,status:r.status,summary});
    render();
    toast(runError(summary));
    return;
   }
   if(r.status==='intro_saved'){
    await reload();
    toast('Reviewed AI introduction saved as a draft. Nothing was queued for delivery.');
    return;
   }
  }
  throw Error('Drafting timed out.');
 }catch{
  const reason='Could not confirm the introduction status. Refresh the account to check the result before retrying.';
  const job=state.runs.find(x=>x.id===runId);
  if(job)job.pollError=reason;
  render();
  toast(reason);
 }finally{watchingIntros.delete(runId)}
}
function campaignChangesAllowed(){
 const s=state.settings;
 return Object.hasOwn(scopeNames,s.outreach_scope)&&s.paused===true&&s.auto_prospect===false&&
  s.auto_followup===false&&s.auto_reply===false&&s.reply_mode==='manual_only'&&
  s.wave1_active===false&&s.wave1_armed_at===null&&
  (s.wave2_active??false)===false&&s.wave2_armed_at==null&&
  !state.runs.some(r=>['running','queued'].includes(r.status));
}
function canAssignBusiness(a){
 if(!a||a.outreach_campaign!=null||!businessSegments.includes(String(a.segment||'').trim().toLowerCase())||!campaignChangesAllowed())return false;
 const contacts=state.contacts.filter(c=>c.account_id===a.id);
 const opportunities=state.opportunities.filter(o=>o.account_id===a.id);
 if(contacts.length!==1||opportunities.length!==1)return false;
 const [c]=contacts,[o]=opportunities;
 return o.stage==='researched'&&!c.suppressed_at&&!c.replied_at&&
  !state.suppressions.some(s=>s.email===c.email.toLowerCase())&&
  !state.approvals.some(p=>p.opportunity_id===o.id)&&!state.messages.some(m=>m.contact_id===c.id)&&
  !state.runs.some(r=>r.summary?.contactId===c.id&&['intro_running','intro_queued'].includes(r.status)&&Date.now()-Date.parse(r.started_at)<960000);
}
function campaignDetail(a){
 if(a.outreach_campaign)return '<p>Campaign '+badge(a.outreach_campaign,'teal')+'</p>';
 return '<div class="actions">'+badge('No campaign')+(canAssignBusiness(a)?btn('assign-business','Assign to '+businessCampaign,a.id):'')+'</div>';
}
function campaignField(){
 return '<label for="f-outreach_campaign">Outreach campaign (optional)</label><select id="f-outreach_campaign" name="outreach_campaign">'+
  '<option value="">No campaign</option><option value="'+businessCampaign+'">'+businessCampaign+' · corporate accounts</option>'+
  '<option value="'+schoolsCampaign+'">'+schoolsCampaign+' · Education only</option></select>'+
  '<p class="fieldhint">Choose a campaign to enroll this account for review. The segment alone never enrolls it.</p>';
}
function scopePanel(){
 const current=state.settings.outreach_scope;
 const unlocked=campaignChangesAllowed();
 const currentName=Object.hasOwn(scopeNames,current)?scopeNames[current]:'Unavailable for dashboard changes';
 return '<div class="panel"><h2>Outreach scope</h2><p>Current scope · <strong>'+currentName+'</strong></p>'+
  '<p>Scope changes eligibility only. Saving leaves Daniel paused, keeps automation off and sends no email. Existing approvals stay unchanged.</p>'+
  '<p>Both options include Education accounts marked '+schoolsCampaign+'. The corporate option also includes businesses marked '+businessCampaign+' in the following segments — '+businessSegments.join(', ')+'. All other accounts remain excluded.</p>'+
  '<label for="outreach-scope">Proposed scope</label><div class="actions"><select id="outreach-scope" name="outreach_scope"'+(unlocked?'':' disabled')+'>'+
  (!Object.hasOwn(scopeNames,current)?'<option value="" selected>Unavailable</option>':'')+
  Object.entries(scopeNames).map(([id,name])=>'<option value="'+id+'"'+(id===current?' selected':'')+'>'+name+'</option>').join('')+
  '</select><button data-action="review-scope" disabled>Review scope change</button></div>'+
  (unlocked?'':'<p class="fieldhint">Changes require a supported scope, Daniel paused, prospecting and follow-ups off, manual replies only, no queued or running cycle and no active or armed campaign.</p>')+'</div>';
}
function prospects(){if(selected){const a=account(selected);if(!a){selected=null;return prospects()}const c=state.contacts.find(c=>c.account_id===a.id),o=opportunity(a.id);if(!c||!o)return empty('Account details are incomplete','Refresh or inspect the account record.');return '<div class="bar">'+btn('back','← All prospects')+'<div class="actions">'+btn('edit-opportunity','Update opportunity',o.id)+btn('notes','Edit notes',a.id)+'</div></div><div class="grid"><div><div class="panel"><h2>'+esc(a.name)+'</h2><div class="actions">'+badge(a.segment)+badge(o.stage)+'<span class="subtle">'+(a.location_count?esc(a.location_count)+' locations':'Location count unconfirmed')+'</span></div>'+campaignDetail(a)+'<dl class="details"><div><dt>Contact</dt><dd>'+esc(c.name)+' · '+esc(c.role)+'</dd></div><div><dt>Email</dt><dd>'+esc(c.email)+'</dd></div><div><dt>Website</dt><dd><a target="_blank" rel="noopener" href="'+esc(a.website)+'">'+esc(a.website)+'</a></dd></div><div><dt>Verified source</dt><dd><a target="_blank" rel="noopener" href="'+esc(c.verified_source_url)+'">View source</a></dd></div></dl><p>'+esc(a.notes||'No account notes yet.')+'</p>'+(c.suppressed_at?'<div class="alert">Suppressed: '+esc(c.suppression_reason)+'</div>':c.replied_at?'<p>Human response received. Cold outreach has stopped. Brandon and John handle this conversation in info@bannersonthefly.com.</p>':'<div class="actions">'+introProgress(c.id)+btn('compose','Write outreach draft',c.id)+btn('suppress-contact','Suppress contact',c.id,'danger')+'</div>')+'</div><div class="panel"><h2>Conversation</h2>'+messages(state.messages.filter(m=>m.contact_id===c.id))+'</div></div><div><div class="panel"><h2>Next action</h2><p>'+esc(o.next_action)+'</p><p class="subtle">'+fmt(o.next_action_at)+'</p><div class="actions">'+btn('task','Add task',o.id)+btn('meeting','Schedule meeting',o.id)+'</div></div><div class="panel"><h2>Account tasks</h2>'+tasks(state.tasks.filter(t=>t.opportunity_id===o.id))+'</div></div></div>';}
return '<div class="bar"><input class="search" id="prospect-search" placeholder="Search company, segment, campaign or contact" aria-label="Search prospects"><div class="actions">'+btn('import','Import JSON')+btn('add-prospect','+ Add prospect','','primary')+'</div></div><div class="panel" id="prospect-list">'+pipeline(state.opportunities)+'</div>';}
function messages(list){if(!list.length)return empty('No messages yet','Create an introduction or sync a connected mailbox.');return list.map(m=>{const c=contact(m.contact_id),manual=m.kind==='reply';return '<article class="card"><div class="cardtop"><div><h3>'+esc(m.subject)+'</h3><small class="subtle">'+esc(c?.name||'Contact')+' · '+esc(c?.email||'')+' · '+fmt(m.created_at)+'</small></div>'+badge(m.status,m.status==='pending_approval'?'orange':m.direction==='inbound'?'teal':'')+'</div><pre>'+esc(m.ai_metadata?.outreach_rendered_body || m.body)+'</pre>'+(m.ai_metadata?.knowledge_version?'<p class="fieldhint">AI draft · '+esc(m.ai_metadata.knowledge_version)+' · '+esc(m.ai_metadata.reason||'Eligibility review required')+'</p>':'')+(m.error?'<div class="alert">'+esc(m.error)+'</div>':'')+(manual?'<p class="fieldhint">Reply manually from info@bannersonthefly.com. Daniel cannot send prospect replies.</p>':'<div class="actions">'+(m.status==='draft'?btn('edit-draft','Edit',m.id)+btn('request','Run eligibility checks',m.id,'primary'):'')+(m.status==='queued'||m.status==='pending_approval'?btn('edit-draft','Edit & revoke approval',m.id):'')+'</div>')+'</article>'}).join('');}
function conversations(){return '<div class="bar"><p class="subtle">Full message history. Brandon and John answer prospect replies in info@bannersonthefly.com; Daniel does not.</p><div class="actions">'+btn('sync','Sync Gmail')+(!state.config.liveEmailEnabled?btn('test-inbound','Simulate inbound reply'):'')+'</div></div>'+messages(state.messages);}
function approvals(){const pending=state.approvals.filter(a=>a.decision==='pending');return '<div class="panel"><h2>Owner review queue</h2><p class="subtle">New routine outreach is approved automatically only after verification and content checks. New requests here are business exceptions. Preserved legacy requests are not automatically approved or deleted. Failed new drafts stay outside this queue.</p>'+(!pending.length?empty('No pending approvals','This does not imply all draft or research work is complete.'):pending.map(a=>{const m=state.messages.find(m=>m.id===a.message_id),c=contact(m?.contact_id);return '<article class="card"><div class="cardtop"><h3>'+esc(m?.subject||'Message not in current view')+'</h3>'+badge(a.request_type,'orange')+'</div><p class="subtle">To '+esc(c?.email)+' · '+esc(account(c?.account_id)?.name)+'</p><pre>'+esc(m?.body)+'</pre><div class="actions">'+(m&&m.kind!=='reply'?btn('approve','Approve reviewed exception',a.id,'primary'):'')+btn('reject','Return to draft',a.id)+(m?btn('edit-draft','Edit message',m.id):'')+'</div></article>'}).join(''))+'</div>';}
function tasks(list){return list.length?list.map(t=>'<div class="timeline"><div class="cardtop"><strong>'+esc(t.note||t.kind)+'</strong>'+badge(t.status)+'</div><small>'+fmt(t.due_at)+' · '+esc(t.kind)+(t.kind==='reply'?' · Human handling only':'')+'</small>'+(t.kind==='manual'&&t.status==='pending'?btn('complete-task','Mark complete',t.id):'')+'</div>').join(''):empty('No tasks scheduled');}
function schedule(){return '<div class="grid"><div class="panel"><h2>Tasks & follow-ups</h2>'+tasks(state.tasks)+'</div><div class="panel"><h2>Meetings</h2><p class="fieldhint">Times are displayed in Eastern Time. Calendar files do not send invitations.</p>'+(state.meetings.length?state.meetings.map(m=>'<article class="card"><h3>'+esc(m.title)+'</h3><p>'+fmt(m.starts_at)+' – '+fmt(m.ends_at)+'</p>'+badge(m.status)+'<p>'+esc(m.location)+'</p><div class="actions"><a href="/api/daniel/meeting?id='+m.id+'">Download calendar file</a>'+(m.status==='scheduled'?btn('cancel-meeting','Cancel',m.id):'')+'</div></article>').join(''):empty('No meetings yet','Schedule from a prospect’s record.'))+'</div></div>';}
function suppression(){return '<div class="panel"><div class="panelhead"><h2>Do not contact</h2>'+btn('suppress','Add suppression','','primary')+'</div><p class="subtle">Applies to all contacts with this email. Opt-outs stop queued outreach and pending follow-ups.</p>'+(state.suppressions.length?'<table><thead><tr><th>Email</th><th>Reason</th><th>Added</th><th></th></tr></thead><tbody>'+state.suppressions.map(s=>'<tr><td>'+esc(s.email)+'</td><td>'+esc(s.reason)+'</td><td>'+fmt(s.created_at)+'</td><td>'+btn('unsuppress','Record renewed consent',s.email)+'</td></tr>').join('')+'</tbody></table>':empty('No suppressed addresses'))+'</div>';}
function reports(){return '<div class="bar"><p class="subtle">Daily Eastern Time snapshots. Test activity is reported separately.</p><div class="actions">'+btn('report','Refresh today’s report','','primary')+'<a href="/api/daniel/export">Export CRM data</a></div></div>'+state.reports.map(r=>'<div class="panel"><h2>'+esc(String(r.local_date).slice(0,10))+'</h2><div class="metrics">'+metric('Real messages sent',r.data.sent,'Gmail accepted, not confirmed delivery')+metric('Test deliveries',r.data.simulated,'No email sent')+metric('Gmail test sends',r.data.gmailtestsent||0,'Controlled owner inbox only')+metric('Replies received',r.data.received,'Human handling in shared mailbox')+metric('Pending approvals',r.data.pendingApprovals,'Includes preserved legacy requests')+'</div><p>'+esc(r.data.overdueActions)+' overdue CRM actions · '+esc(r.data.suppressed)+' suppressed contacts · '+esc(r.data.uncertain)+' uncertain sends</p><p class="fieldhint">'+esc(r.data.note)+'</p></div>').join('')+'<div class="panel"><h2>Daily report delivery</h2><p>Scheduled for 8 PM Eastern on business days after live cutover.</p>'+(state.reportDeliveries||[]).map(d=>'<div class="timeline"><strong>'+esc(d.local_date.slice(0,10))+' · '+esc(d.status)+'</strong><small>'+esc(d.recipient)+' · '+fmt(d.sent_at)+'</small><div>'+esc(d.error||d.provider_message_id||'Awaiting delivery')+'</div></div>').join('')+'</div><div class="panel"><h2>Test outbox</h2>'+state.deliveries.map(d=>'<div class="timeline"><strong>'+esc(d.subject)+'</strong><small>'+esc(d.recipient)+' · '+fmt(d.created_at)+'</small></div>').join('')+'</div>';}
function audit(){return '<div class="panel"><h2>Audit trail</h2><div class="tablewrap"><table><thead><tr><th>When</th><th>Event</th><th>Actor</th><th>Record</th><th>Details</th></tr></thead><tbody>'+state.events.map(e=>'<tr><td>'+fmt(e.created_at)+'</td><td>'+esc(e.event_type)+'</td><td>'+esc(e.actor)+'</td><td>'+esc(e.entity_type)+'<br><small>'+esc(e.entity_id)+'</small></td><td>'+esc(JSON.stringify(e.metadata_json))+'</td></tr>').join('')+'</tbody></table></div></div>';}
function gmailTestPanel(){
 if(state.config.deploymentContext!=='deploy-preview'||state.config.liveEmailEnabled||!state.config.gmailTestEnabled)return '';
 return '<div class="panel"><h2>Controlled Gmail test</h2><p>Real messages can go to the configured test inbox until '+fmt(state.config.gmailTestUntil)+'. No reports will be sent.</p><div class="actions">'+btn('qa-check','Verify test mailbox')+btn('qa-discover','Research and test an intro')+btn('qa-run','Run test queue')+'</div><p role="status" id="qa-result"></p></div>';
}
function settings(){return gmailTestPanel()+scopePanel()+'<div class="grid"><div><div class="panel"><h2>Gmail connection</h2><p>'+(state.mailbox?.email?'Connected: '+esc(state.mailbox.email):'Authorize the BOF mailbox for dedicated read and send access.')+'</p>'+(state.mailbox?.last_error?'<div class="alert">'+esc(state.mailbox.last_error)+'</div>':'')+'<p class="fieldhint">Only conversations belonging to CRM contacts are stored. Tokens are encrypted at rest.</p><div class="actions">'+btn('connect','Connect Gmail','','primary')+btn('sync','Sync now')+(state.mailbox?.email?btn('disconnect','Disconnect','','danger'):'')+'</div><label>Google OAuth redirect URI</label><div class="code">'+esc(state.config.oauthRedirect)+'</div><p class="fieldhint">This exact URI must be registered on the Google OAuth client before connecting.</p></div><div class="panel"><h2>School campaign policy</h2><p>School introductions: <strong>'+(state.settings.schools_intro_enabled?'Enabled for the marked schools campaign':'Disabled')+'</strong>. Global pause still blocks all sends.</p><p>The school campaign requires both the Education segment and schools-2027. School or daycare labels alone do not enroll an account.</p><p>Schools receive their school-name code in the first introduction: 25% off banner orders for their school, reusable all season through June 30, 2027 (Eastern Time).</p><h2>Safety & limits</h2><p>First-ramp ceilings: 25 new introductions and 15 unanswered follow-ups per Eastern day. Actual configured limits: <strong>'+value('intro_daily_limit')+' introductions / '+value('followup_daily_limit')+' follow-ups</strong>.</p><p>Prospecting hours: Monday–Friday, 8 AM–8 PM ET. Sending allowances are released gradually; at most one cold email is reserved in each 15-minute slot. No backlog blast. Maximum two unanswered follow-ups per contact, at least five business days apart.</p><p>Discovery: every <strong>'+value('discovery_interval_minutes')+' minutes</strong>, up to <strong>'+value('discovery_daily_limit')+'</strong> research workflows per Eastern day. Qualification failures never authorize a send.</p><p>Genuine financial or contractual exceptions require review. Verified routine outreach passes eligibility and independent content checks before automatic approval. Existing legacy approvals remain unresolved until individually reviewed.</p></div></div><div><div class="panel"><h2>Execution</h2><p>Prospect replies: <strong>Manual only</strong>. Brandon and John reply from info@bannersonthefly.com. Daniel never sends these, even if an old reply was approved.</p><p>Stored auto_reply: <strong>'+value('auto_reply')+'</strong>; reply mode: <strong>'+value('reply_mode')+'</strong>.</p>'+(state.settings.auto_reply?'<div class="alert">Reply setting is inconsistent with the manual-only policy. Sending is held until corrected.</div>':'')+'<p>Autonomous discovery and introductions: <strong>'+(state.settings.auto_prospect?'Enabled':'Disabled')+'</strong></p>'+(state.settings.outreach_scope==='schools_only'?'<p class="fieldhint">Global prospecting stays disabled; only marked imported schools use the school introduction switch.</p>':btn('prospecting',state.settings.auto_prospect?'Disable prospecting':'Enable prospecting'))+'<p>Non-responder follow-ups: <strong>'+(state.settings.auto_followup?'Autonomous':'Disabled')+'</strong></p>'+btn('followups',state.settings.auto_followup?'Disable follow-ups':'Enable follow-ups')+'<p>Cold outreach: <strong>'+(state.settings.cold_outreach_paused?'Paused':'Enabled')+'</strong></p>'+btn('cold-pause',state.settings.cold_outreach_paused?'Resume cold outreach':'Pause cold outreach')+'<p>Pacing enabled: <strong>'+value('outreach_pacing_enabled')+'</strong>.</p><p class="fieldhint">There is no control to enable prospect replies. Suppression and human-response checks remain mandatory at dispatch.</p><p>'+badge(state.settings.paused?'Paused':state.config.liveEmailEnabled?'Active':'Preview ready','orange')+'</p><div class="actions">'+btn('run',state.config.liveEmailEnabled?'Run cycle':'Run preview cycle','','primary')+btn('pause',state.settings.paused?'Resume agent':'Pause agent')+'</div></div><div class="panel"><h2>Recent runs</h2>'+state.runs.slice(0,8).map(r=>'<div class="timeline">'+badge(r.status)+'<small>'+fmt(r.started_at)+'</small><div>'+esc(runError(r.summary)||('Test: '+(r.summary.simulated||0)+' · Gmail tests: '+(r.summary.gmailTestSent||0)+' · Sent: '+(r.summary.sent||0)))+'</div></div>').join('')+'</div></div></div>';}
if($('#login'))$('#login').onsubmit=async e=>{e.preventDefault();e.submitter.disabled=true;try{await api('login',{password:$('#password').value});location.reload()}catch(err){$('#login-error').innerHTML='<div class="alert">'+esc(err.message)+'</div>';e.submitter.disabled=false}};
if($('#content')){
 $('#refresh').onclick=()=>reload().catch(e=>toast(e.message));$('#logout').onclick=()=>api('logout',{}).then(()=>location.reload());
 document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{tab=+b.dataset.tab;selected=null;render()});
 document.addEventListener('input',e=>{if(e.target.id==='prospect-search'){const q=e.target.value.toLowerCase();$('#prospect-list').innerHTML=pipeline(state.opportunities.filter(o=>{const a=account(o.account_id),c=state.contacts.find(c=>c.account_id===o.account_id);return (a.name+' '+a.segment+' '+(a.outreach_campaign||'')+' '+c?.name+' '+c?.email).toLowerCase().includes(q)}))}});
 document.addEventListener('change',e=>{
  if(e.target.id==='outreach-scope'){
   const next=e.target.value;
   $('[data-action="review-scope"]').disabled=!campaignChangesAllowed()||!Object.hasOwn(scopeNames,next)||next===state.settings.outreach_scope;
  }
 });
 document.addEventListener('click',async e=>{const b=e.target.closest('[data-action]');if(!b)return;const a=b.dataset.action,id=b.dataset.id;b.disabled=true;
 try{switch(a){
 case 'review-scope':{
  const previous=state.settings.outreach_scope,next=$('#outreach-scope').value;
  if(!campaignChangesAllowed()||!Object.hasOwn(scopeNames,next)||next===previous)break;
  modal('Confirm outreach scope','<p>Change eligibility from <strong>'+scopeNames[previous]+'</strong> to <strong>'+scopeNames[next]+'</strong>?</p>'+
   '<p>Daniel stays paused. This does not enroll accounts, change automation, approve drafts or send email.</p>','Confirm scope change',()=>{
    if(!campaignChangesAllowed()||previous!==state.settings.outreach_scope)throw Error('Settings changed. Refresh and review the current scope.');
    return action('settings',{outreach_scope:next,expected_outreach_scope:previous},'Outreach scope updated. Daniel remains paused.');
   });
  break;
 }
 case 'assign-business':{
  const company=account(id);
  if(!canAssignBusiness(company))break;
  modal('Confirm campaign assignment','<p>Assign <strong>'+esc(company.name)+'</strong> ('+esc(company.segment)+') to <strong>'+businessCampaign+'</strong>?</p>'+
   '<p>This account will need review. Assignment leaves the outreach scope and sending controls unchanged.</p>','Confirm assignment',()=>{
    if(!canAssignBusiness(account(id)))throw Error('This account changed. Refresh and review it again.');
    return action('campaign/assign',{account_id:id,outreach_campaign:businessCampaign},'Campaign assigned. No email was sent.');
   });
  break;
 }
 case 'add-prospect':modal('Add prospect','<p class="subtle">Use a published business email and record its source.</p>'+field('Company name','name')+'<div class="two"><div>'+select('Segment','segment',[...businessSegments,'Education'],businessSegments[0])+'</div><div>'+field('Locations','location_count','1','number')+'</div></div>'+campaignField()+field('Company website','website','','url')+field('Contact name','contact_name')+field('Role','role','','text',false)+field('Business email','email','','email')+field('Contact source URL','source_url','','url')+area('Account notes / signage needs','notes','Recurring signage opportunity.'),'Create prospect',async f=>{
  if(!f.outreach_campaign)delete f.outreach_campaign;
  if(f.outreach_campaign===businessCampaign&&!businessSegments.includes(f.segment))throw Error('Select a business segment for '+businessCampaign+'.');
  if(f.outreach_campaign===schoolsCampaign&&f.segment!=='Education')throw Error('Select Education for '+schoolsCampaign+'.');
  const r=await action('prospect',f,'Prospect created');selected=r.id;tab=1;render();
 });break;
 case 'import':modal('Import prospects','<p class="subtle">Paste a JSON array. Each row needs name, segment, website, source_url, contact_name and email. The importer reports duplicate and invalid rows.</p>'+
  '<p>Set <code>outreach_campaign</code> on each row you want to enroll. Omit the field to leave the account unassigned.</p>'+
  '<p>Use <strong>'+businessCampaign+'</strong> with one of these exact segments — '+businessSegments.join(', ')+'. Use <strong>'+schoolsCampaign+'</strong> with Education.</p>'+area('Prospects JSON','prospects','[]'),'Import',async f=>{const r=await action('import',{prospects:JSON.parse(f.prospects)});toast('Created '+r.created+'. '+r.errors.map(x=>'Row '+x.row+': '+x.error).join(' '))});break;
 case 'open':selected=id;tab=1;render();break;
 case 'back':selected=null;render();break;
 case 'notes':modal('Account notes',area('Notes','notes',account(id).notes),'Save notes',f=>action('notes',{id,...f},'Notes saved'));break;
 case 'edit-opportunity':{const o=state.opportunities.find(o=>o.id===id);modal('Update opportunity',select('Stage','stage',stageNames,o.stage)+field('Owner','owner_name',o.owner_name)+field('Product interest','product_interest',o.product_interest||'','text',false)+field('Next action','next_action',o.next_action||'')+field('Due time (your local timezone)','next_action_at',localTime(o.next_action_at||new Date()),'datetime-local'),'Save opportunity',f=>action('opportunity',{id,...f,next_action_at:new Date(f.next_action_at).toISOString()},'Opportunity updated'));break;}
 case 'compose':modal('Write outreach draft',select('Message type','kind',['intro','followup'],'intro')+field('Subject','subject')+area('Message','body')+field('Earliest send (your local timezone)','due_at',localTime(),'datetime-local'),'Save draft',f=>action('draft',{...f,contact_id:id,due_at:new Date(f.due_at).toISOString()},'Draft saved; validation is still required'));break;
 case 'edit-draft':{const m=state.messages.find(m=>m.id===id);modal('Edit message',field('Subject','subject',m.subject)+area('Message','body',m.body)+field('Earliest send (your local timezone)','due_at',localTime(m.due_at),'datetime-local'),'Save & require new review',f=>action('draft/edit',{id,...f,due_at:new Date(f.due_at).toISOString()},'Draft updated; prior approval revoked'));break;}
 case 'ai-intro':{
  try{
   const job=await api('draft/ai',{contact_id:id,kind:'intro'});
   // Acknowledgement from the queue is enough to monitor this job, even if
   // a full dashboard refresh would time out or omit it from recent runs.
   if(!job.runId)throw Error('Refresh the account to check whether drafting started.');
   if(!state.runs.some(r=>r.id===job.runId)){
    state.runs.unshift({id:job.runId,status:job.status,started_at:new Date().toISOString(),summary:{contactId:id}});
    render();
   }
   watchIntro(job.runId,id);
  }catch(error){
   if(!b.isConnected){toast(error.message);break}
   const notice=document.createElement('div');
   notice.setAttribute('role','alert');notice.className='alert';notice.textContent=error.message;
   b.parentElement.querySelector('.alert')?.remove();b.before(notice);
  }
  break;
 }
 case 'request':{const r=await action('approval/request',{id});toast('Validation result: '+r.status+(r.reason?' — '+r.reason:''));break;}
 case 'approve':await action('approval/decide',{id,decision:'approved',note:'Owner reviewed exact message'},'Exception approval recorded; all dispatch safeguards still apply');break;
 case 'reject':modal('Return message to draft',area('Feedback','note','Please revise before sending.'),'Return to draft',f=>action('approval/decide',{id,decision:'rejected',...f},'Returned to draft'));break;
 case 'suppress':case 'suppress-contact':modal('Suppress contact',field('Email','email',a==='suppress-contact'?contact(id).email:'','email')+area('Reason','reason','Do not contact'),'Suppress',f=>action('suppress',f,'Contact suppressed; queued outreach blocked'));break;
 case 'unsuppress':modal('Record renewed consent','<p class="subtle">Only remove suppression after documented permission. Old messages stay blocked.</p>'+area('Source and details of renewed consent','reason'),'Remove suppression',f=>action('suppression/remove',{email:id,...f},'Suppression removed with audit record'));break;
 case 'task':modal('Create task',area('Next action','note')+field('Due (your local timezone)','due_at',localTime(),'datetime-local'),'Create task',f=>action('task',{...f,opportunity_id:id,due_at:new Date(f.due_at).toISOString()},'Task created'));break;
 case 'complete-task':await action('task/complete',{id},'Task completed');break;
 case 'meeting':modal('Schedule meeting',field('Meeting title','title','BOF business signage discussion')+field('Starts (your local timezone)','starts_at',localTime(),'datetime-local')+field('Ends (your local timezone)','ends_at',localTime(new Date(Date.now()+1800000)),'datetime-local')+field('Location / meeting link','location','','text',false)+area('Notes','notes','Discuss recurring signage needs.'),'Save meeting',f=>action('meeting',{...f,opportunity_id:id,starts_at:new Date(f.starts_at).toISOString(),ends_at:new Date(f.ends_at).toISOString()},'Meeting saved. Download the calendar file from Schedule.'));break;
 case 'cancel-meeting':await action('meeting/cancel',{id},'Meeting cancelled');break;
 case 'report':await action('report',{},'Today’s report refreshed');break;
 case 'qa-check':{
  const r=await api('test/gmail/evidence');
  $('#qa-result').textContent='Gmail sender '+r.sender+' · '+r.verificationStatus+' · token refreshed '+r.tokenRefresh+' · '+r.database+' / '+r.role+' · Test inbox '+r.recipients.join(', ');
  break;
 }
 case 'qa-discover':case 'qa-run':{
  if(!state.config.gmailTestEnabled||state.config.deploymentContext!=='deploy-preview'||state.config.liveEmailEnabled)break;
  const discover=a==='qa-discover';
  modal('Run controlled Gmail test','<p>This can deliver real mail to the test inbox. '+(discover?'Research a new introduction and process due messages.':'Process due test messages only.')+'</p>','Start Gmail test',async()=>{
   const job=await api('test/gmail/run',{discover});
   $('#qa-result').textContent='Test job '+job.runId+' · '+job.status;
  });
  break;
 }
 case 'run':toast('Running the agent cycle…');{const r=await action('run',{});if(r.status==='queued'){toast('Agent cycle queued. Results will refresh automatically.');watchRun(r.runId);}else toast('Cycle '+r.status+': '+(r.simulated||0)+' test deliveries; '+(r.sent||0)+' real emails.')}break;
 case 'prospecting':await action('settings',{auto_prospect:!state.settings.auto_prospect},'Prospecting setting updated; sending safeguards remain enforced');break;
 case 'followups':await action('settings',{auto_followup:!state.settings.auto_followup},'Non-responder follow-up setting updated; prospect replies remain manual-only');break;
 case 'cold-pause':await action('settings',{cold_outreach_paused:!state.settings.cold_outreach_paused},'Cold outreach pause updated');break;
 case 'pause':await action('settings',{paused:!state.settings.paused},'Agent pause setting updated');break;
 case 'connect':{const r=await api('oauth/start',{});location.href=r.url;break;}
 case 'disconnect':await action('oauth/disconnect',{},'Gmail disconnected');break;
 case 'sync':toast('Syncing known customer conversations…');await action('sync',{},'Gmail sync completed');break;
 case 'test-inbound':modal('Simulate customer reply','<p class="subtle">Preview only. Uses a contact already in the CRM; sends no email.</p>'+field('Contact email','email','','email')+field('Event ID (reuse to test deduplication)','event_id','test-'+Date.now())+field('Subject','subject','Re: Business signage')+area('Customer reply','body','Can you provide a quote for banners at five locations?'),'Process test reply',f=>action('test/inbound',f,'Test reply processed for human handling'));break;
 }}catch(err){toast(err.message)}finally{b.disabled=false}});
 reload().catch(err=>$('#content').innerHTML='<div class="alert">'+esc(err.message)+'</div>');
}
`;
