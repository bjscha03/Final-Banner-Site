import { releaseMembers } from './business-release.mjs';
import {schoolIntroductionsEnabled,contactCampaignAllowed} from './schools-policy.mjs';
import {replenishQualifiedIntroductions} from './qualified-intro-supply.mjs';
import {discover} from './discovery.mjs';
import {emailDailyReport} from './report-email.mjs';
import {randomUUID} from 'node:crypto';
import {database} from './db.mjs';
import {accessToken} from './gmail.mjs';
import {syncMailbox,syncControlledInbox} from './mail-sync.mjs';
import {dispatch,reconcile} from './dispatch.mjs';
import {generateDraft} from './ai.mjs';
import {generateReviewedFollowup} from './reviewed-followup.mjs';
import {saveDraft,audit} from './store.mjs';
import {report} from './reporting.mjs';
import {mode,gmailTestRecipients} from './config.mjs';
import {routeApproval,retryBusinessOfferDrafts} from './automation.mjs';
import {MAX_DRAFT_ATTEMPTS,retryDecision} from './draft-quality.mjs';
import {configurationReady,controlsSnapshot} from './outreach-controls.mjs';
export async function runWorker(env=process.env,options={}){
 const sql=options.sql || database(env),owner=randomUUID();
 const [lock]=await sql`INSERT INTO daniel_sales.worker_locks(name,owner,expires_at) VALUES('worker',${owner},now()+interval '14 minutes') ON CONFLICT(name) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at WHERE daniel_sales.worker_locks.expires_at<now() RETURNING owner`;
 if(!lock){
  if(options.runId)await sql`UPDATE daniel_sales.runs SET status='busy',completed_at=now(),summary='{"reason":"Another worker owns the lease"}'::jsonb WHERE id=${options.runId} AND status='queued'`;
  return {status:'busy',outboundSends:0};
 }
 const [run]=options.runId?await sql`UPDATE daniel_sales.runs SET status='running' WHERE id=${options.runId} AND status='queued' RETURNING id`:await sql`INSERT INTO daniel_sales.runs(status) VALUES('running') RETURNING id`;
 if(!run){await sql`DELETE FROM daniel_sales.worker_locks WHERE name='worker' AND owner=${owner}`;return {status:'already_processed'};}
 let holidayCycle=false;
 let token,summary={mode:mode(env),sent:0,simulated:0};
 try{
  const testRecipients=options.gmailTest?gmailTestRecipients(env):[];
  if(options.gmailTest && !testRecipients.length)throw Error('Controlled Gmail testing is disabled or expired');
  if(options.testNow!==undefined){
   if(!options.gmailTest || !Number.isFinite(Date.parse(options.testNow)))throw Error('Test clock requires controlled acceptance permission');
   options={...options,now:new Date(options.testNow)};summary.testClock=options.now.toISOString();
  }
  summary.gmailTest=options.gmailTest===true;
  let [initialSettings]=await sql`SELECT * FROM daniel_sales.settings WHERE id=1`;
  // Only the production worker holding the lease may consume the
  // explicit one-time arm. PostgreSQL checks its own clock and the full roster.
  const liveCycle=summary.mode==='live' && !options.gmailTest && env.DANIEL_LOCAL_DEV!=='true';
  if(initialSettings?.business_release!=null && (options.gmailTest || initialSettings.wave1_active || initialSettings.wave2_active || initialSettings.wave1_armed_at || initialSettings.wave2_armed_at)){
   summary.status='configuration_hold';return summary;
  }
  if(initialSettings?.paused && initialSettings.wave1_armed_at && liveCycle){
   const [launch]=await sql`SELECT daniel_sales.start_wave1() AS started`;
   [initialSettings]=await sql`SELECT * FROM daniel_sales.settings WHERE id=1`;
   summary.wave1Started=launch.started;
   if(initialSettings?.paused && initialSettings.wave1_armed_at){
    const [readiness]=await sql`SELECT
      count(*) FILTER (WHERE daniel_sales.wave1_policy(message_id)='owner')::int AS eligible,
      count(*) FILTER (WHERE daniel_sales.wave1_policy(message_id)='hold')::int AS held
      FROM daniel_sales.wave1_roster`;
    summary.wave1Readiness=readiness;
   }
  }
  // An opt-in, separately armed window can run only after Indiana has
  // finished. Never enter normal prospecting or test mode during this run.
  if(initialSettings?.business_release==null && initialSettings?.wave2_active===false && !initialSettings.wave2_armed_at &&
     !initialSettings.wave1_active && !initialSettings.wave1_armed_at){
   const [installed]=await sql`SELECT to_regprocedure('daniel_sales.holiday_2026_open(text)') IS NOT NULL AS ok`;
   if(installed?.ok){
    const [control]=await sql`SELECT armed,active_owner FROM daniel_sales.holiday_2026_control WHERE id=1`;
    if(control?.armed || control?.active_owner){
     if(!liveCycle){summary.status='configuration_hold';return summary;}
     const [cycle]=await sql`SELECT daniel_sales.holiday_2026_open(${owner}) AS opened`;
     if(!cycle.opened){summary.status=initialSettings.paused?'paused':'configuration_hold';return summary;}
     holidayCycle=true;
     [initialSettings]=await sql`SELECT * FROM daniel_sales.settings WHERE id=1`;
    }
   }
  }
  if(initialSettings?.paused){summary.status='paused';summary.controls=controlsSnapshot(initialSettings);summary.report=await report(sql);return summary;}
  if(initialSettings?.wave1_active && !liveCycle){
   summary.status='configuration_hold';summary.reason='Wave 1 is restricted to the live worker.';return summary;
  }
  const [box]=await sql`SELECT email,encrypted_refresh_token FROM daniel_sales.mailbox WHERE id=1`;
  if(box?.encrypted_refresh_token){
   try{
    token=await (options.accessToken || accessToken)(env,sql);
    for(let page=0;page<5;page++){
     const current=options.gmailTest?await syncControlledInbox(sql,token,env):await (options.syncMailbox || syncMailbox)(sql,token);
     const previous=summary.inbox || {count:0,created:0,duplicates:0};
     summary.inbox={...current,count:previous.count+(current.count||0),created:previous.created+(current.created||0),duplicates:previous.duplicates+(current.duplicates||0)};
     if(current.complete || current.reset || options.gmailTest)break;
    }
   }catch(e){
    await sql`UPDATE daniel_sales.mailbox SET last_error='Mailbox sync failed; check Gmail connection',last_sync_at=now() WHERE id=1`;
    summary.gmailError='Mailbox sync failed';
    summary.gmailDiagnostic={status:e.status || null,phase:e.phase || 'mailbox_sync',attempts:e.attempts || 1};
    if(e.retryable===true){summary.status='sync_deferred';summary.health='needs_attention';return summary;}
    if(mode(env)==='live' || options.gmailTest)throw e;
   }
  }
  const [freshSettings]=await sql`SELECT * FROM daniel_sales.settings WHERE id=1`;
  summary.controls=controlsSnapshot(freshSettings || {});
  if(freshSettings?.paused){summary.status='paused';summary.report=await report(sql);return summary;}
  // A code deployment cannot start outreach against the old schema, and an
  // inconsistent reply flag must not be masked as a successful activation.
  if(!configurationReady(freshSettings || {})){
   summary.status='configuration_hold';summary.health='needs_attention';
   summary.reason='Install the matching prospecting-only migration and retain auto_reply=false before activating outbound work.';
   summary.report=await report(sql);return summary;
  }
  if((mode(env)==='live' || options.gmailTest) && !token)throw Error('Live worker requires a connected mailbox');
  if((mode(env)==='live' || options.gmailTest) && !summary.inbox?.complete){summary.status='syncing';return summary;}
  // Never fall through into automated drafting, discovery, retries, or the
  // separate daily report email while delivering this approved list.
  if(holidayCycle){
   summary.holiday2026=true;
   summary.reconciliation=await reconcile(sql,env,token,{holidayOwner:owner});
   Object.assign(summary,await dispatch(sql,env,token,{...options,holidayOwner:owner}));
   if(summary.blocked || summary.held)summary.health='needs_attention';
   summary.status='completed';return summary;
  }
  if(initialSettings?.wave1_active || freshSettings.wave1_active){
   if(!liveCycle || !initialSettings?.wave1_active || !freshSettings.wave1_active ||
      freshSettings.outreach_scope!=='schools_only' || !schoolIntroductionsEnabled(freshSettings) || freshSettings.cold_outreach_paused ||
      freshSettings.auto_prospect!==false || freshSettings.auto_followup!==false){
    summary.status='configuration_hold';summary.health='needs_attention';return summary;
   }
   summary.reconciliation=await reconcile(sql,env,token);
   Object.assign(summary,await dispatch(sql,env,token,options));
   const [result]=await sql`SELECT daniel_sales.finish_wave1() AS finished`;
   summary.wave1Finished=result.finished;
   if(result.finished){
    const [finalSettings]=await sql`SELECT * FROM daniel_sales.settings WHERE id=1`;
    summary.controls=controlsSnapshot(finalSettings);
   }
   summary.report=await report(sql);
   if(summary.report.uncertain || summary.blocked)summary.health='needs_attention';
   summary.status='completed';return summary;
  }
  // No production or controlled-test option authorizes prospect replies.
  const effectiveSettings={...freshSettings,auto_reply:false,auto_prospect:options.gmailTest?options.discover===true:freshSettings.auto_prospect};
  // A restricted release has its own reviewed introductions. Never refill
  // from the backlog or run discovery for other accounts during this release.
  const members=await releaseMembers(sql,effectiveSettings);
  const canResearch=members===null && (effectiveSettings.auto_prospect || schoolIntroductionsEnabled(effectiveSettings));
  const followupIds=members?.filter(row=>row.status==='sent' && row.thread_key).map(row=>row.id) ?? [];
  summary.reconciliation=await reconcile(sql,env,token);
  if(!options.gmailTest) {
   try {summary.businessOfferRetries=await retryBusinessOfferDrafts(sql,effectiveSettings,env,{promoSql:options.promoSql});}
   catch {summary.businessOfferRetryError='Business offer retry database unavailable';summary.health='needs_attention';}
  }
  // Filter before LIMIT so manual reply tasks cannot starve autonomous bumps.
  const tasks=options.gmailTest
   ? await sql`SELECT t.* FROM daniel_sales.tasks t JOIN daniel_sales.contacts c ON c.id=t.contact_id WHERE t.status='pending' AND t.due_at<=now() AND t.kind='followup' AND lower(c.email)=ANY(${testRecipients}::text[]) AND ${effectiveSettings.auto_followup===true} AND NOT ${effectiveSettings.cold_outreach_paused===true} ORDER BY t.due_at LIMIT 3`
   : await sql`SELECT * FROM daniel_sales.tasks WHERE status='pending' AND due_at<=now() AND kind='followup'
       AND (${members===null} OR contact_id=ANY(${followupIds}::uuid[]))
       AND ${effectiveSettings.auto_followup===true} AND NOT ${effectiveSettings.cold_outreach_paused===true}
       AND EXISTS (SELECT 1 FROM daniel_sales.contacts c JOIN daniel_sales.accounts a ON a.id=c.account_id
         WHERE c.id=tasks.contact_id AND daniel_sales.campaign_eligible(${effectiveSettings.outreach_scope ?? 'all'},a.outreach_campaign,a.segment))
     ORDER BY due_at LIMIT 3`;
  for(const t of tasks){
   if(!await contactCampaignAllowed(sql,t.contact_id,effectiveSettings))continue;
   if(t.kind!=='followup' || effectiveSettings.auto_followup!==true || effectiveSettings.cold_outreach_paused)continue;
   const [c]=await sql`SELECT * FROM daniel_sales.contacts WHERE id=${t.contact_id}`;
   if(!c || c.suppressed_at || c.replied_at){await sql`UPDATE daniel_sales.tasks SET status='cancelled' WHERE id=${t.id}`;continue;}
   if(Number(t.attempt_count)>=MAX_DRAFT_ATTEMPTS){
    await sql`UPDATE daniel_sales.tasks SET status='needs_review',note='Retry ceiling reached. Held for review; original attempts and history retained.' WHERE id=${t.id} AND status='pending'`;
    await audit(sql,'daniel-worker','draft_retry_exhausted','task',t.id,{attempts:t.attempt_count,kind:t.kind,max_attempts:MAX_DRAFT_ATTEMPTS});
    summary.draftHolds=(summary.draftHolds || 0)+1;summary.health='needs_attention';continue;
   }
   try{
    if(effectiveSettings.required_draft_contract){
     const [legacy]=await sql`SELECT id,ai_metadata->>'generation_contract' AS generation_contract FROM daniel_sales.messages WHERE idempotency_key=${'task:'+t.id}`;
     if(legacy && legacy.generation_contract!==effectiveSettings.required_draft_contract){
      await sql`UPDATE daniel_sales.tasks SET status='needs_review',note='Existing legacy draft remains quarantined; individual review is unresolved.' WHERE id=${t.id} AND status='pending'`;
      await audit(sql,'daniel-worker','legacy_draft_retained','task',t.id,{message_id:legacy.id});
      summary.draftHolds=(summary.draftHolds || 0)+1;summary.health='needs_attention';continue;
     }
    }
    const [existing]=await sql`SELECT * FROM daniel_sales.messages WHERE idempotency_key=${'task:'+t.id}`;
    if(existing){
     const review=await routeApproval(sql,existing,effectiveSettings,env,{promoSql:options.promoSql});
     const prepared=['queued','sent','simulated'].includes(existing.status) || review?.status==='approved';
     await sql`UPDATE daniel_sales.tasks SET status=${prepared?'completed':review?.retryable?'pending':'needs_review'},note=${prepared?'Draft preparation completed; delivery status is tracked separately.':'Prepared draft remains held: '+(review?.status || 'review_required')} WHERE id=${t.id}`;
     if(!prepared){summary.draftHolds=(summary.draftHolds || 0)+1;summary.health='needs_attention';}continue;
    }
    const draft=options.gmailTest || effectiveSettings.required_draft_contract
     ? await generateReviewedFollowup(sql,c.id,env,{generator:options.generateDraft || generateDraft,reviewer:options.reviewFollowup})
     : await (options.generateDraft || generateDraft)(sql,c.id,'followup',env);
    const m=await saveDraft(sql,{...draft,idempotency_key:'task:'+t.id},'daniel-worker');
    const review=await routeApproval(sql,m,effectiveSettings,env,{promoSql:options.promoSql}),prepared=review?.status==='approved';
    await sql`UPDATE daniel_sales.tasks SET status=${prepared?'completed':review?.retryable?'pending':'needs_review'},attempt_count=attempt_count+1,note=${prepared?'Draft preparation completed; delivery status is tracked separately.':'Prepared draft remains held: '+(review?.status || 'review_required')} WHERE id=${t.id}`;
    if(!prepared){summary.draftHolds=(summary.draftHolds || 0)+1;summary.health='needs_attention';}
   }catch(e){
    const failure=retryDecision(t.attempt_count,e);
    // Preserve a bounded, redacted diagnostic for future root-cause analysis.
    const diagnostic=String(e?.message || e?.code || 'unknown_drafting_failure').replace(/sk-[A-Za-z0-9_-]+/g,'[redacted]').slice(0,300);
    const note=failure.code+': '+diagnostic+'; '+failure.note+(failure.status==='needs_review'?' Review required; automatic retries stopped.':' A bounded retry is scheduled.');
    await sql`UPDATE daniel_sales.tasks SET attempt_count=attempt_count+1,status=${failure.status},due_at=now()+(${failure.delayHours}::int * interval '1 hour'),note=${note} WHERE id=${t.id} AND status='pending'`;
    await audit(sql,'daniel-worker','draft_attempt_failed','task',t.id,{kind:t.kind,attempts:failure.attempts,code:failure.code,status:failure.status,diagnostic});
    summary.draftErrors=(summary.draftErrors || 0)+1;summary.health='needs_attention';
    if(failure.status==='needs_review')summary.draftHolds=(summary.draftHolds || 0)+1;
   }
  }
  if(!effectiveSettings.cold_outreach_paused && ((!options.gmailTest && canResearch) || (options.gmailTest && options.discover))){
   try{summary.discovery=await discover(sql,env,effectiveSettings,options);}catch(e){summary.discoveryError=String(e.message).slice(0,500);summary.health='needs_attention';}
  }
  if(!options.gmailTest && canResearch && !effectiveSettings.cold_outreach_paused){
   try{summary.qualifiedSupply=await replenishQualifiedIntroductions(sql,env,effectiveSettings,{now:options.now||new Date(),promoSql:options.promoSql});}
   catch(e){summary.qualifiedSupplyError=String(e.message).slice(0,250);summary.health='needs_attention';}
  }
  Object.assign(summary,await dispatch(sql,env,token,options));summary.report=await report(sql);
  if(summary.report.pendingApprovals>0 || summary.report.uncertain>0)summary.health='needs_attention';
  if(!options.gmailTest || options.sendReport){
   try{summary.reportEmail=await emailDailyReport(sql,env,token,options);}catch{summary.reportError='Daily email failed or uncertain; inspect report outbox';summary.health='needs_attention';}
  }
  summary.status='completed';return summary;
 }catch(e){
  summary.status='failed';summary.error='Worker stopped safely; inspect connections and audit log';
  // Never again a bare worker_failed: keep a bounded, redacted copy of the
  // actual error in the audit metadata and the run summary (Dec 21-23, 2026
  // post-mortem: three days of failures carried no usable detail).
  const detail=String(e?.message || e?.code || 'unknown_error').replace(/sk-[A-Za-z0-9_-]+/g,'[redacted]').replace(/(refresh_token|access_token|client_secret|password|secret)[=:][^\s&]+/gi,'$1=[redacted]').slice(0,300);
  summary.errorDetail=detail;
  await audit(sql,'daniel-worker','worker_failed','run',run.id,{error_type:e.status || 'runtime',phase:e.phase || (summary.gmailError?'mailbox_sync':'worker'),attempts:e.attempts || 1,error_message:detail});throw e;
 }finally{
  if(holidayCycle){
   const [result]=await sql`SELECT daniel_sales.holiday_2026_close(${owner}) AS paused`;
   summary.holidayPaused=result.paused;
   const [closed]=await sql`SELECT * FROM daniel_sales.settings WHERE id=1`;
   summary.controls=controlsSnapshot(closed);
  }
  await sql`UPDATE daniel_sales.runs SET status=${summary.status || 'completed'},completed_at=now(),summary=${JSON.stringify(summary)}::jsonb WHERE id=${run.id}`;
  await sql`DELETE FROM daniel_sales.worker_locks WHERE name='worker' AND owner=${owner}`;
 }
}
