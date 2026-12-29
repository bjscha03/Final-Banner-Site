import { releaseMembers, releasedMessage } from './business-release.mjs';
import {contactCampaign,campaignAllowed,introEnabledForAccount,schoolIntroductionsEnabled} from './schools-policy.mjs';
import { approvedOfferText } from './team-offer.mjs';
import { routinePolicyText } from './policy.mjs';
import { createHash } from 'node:crypto';
import { approvalNeeded } from './operations.mjs';
import { requestApproval,decide,audit } from './store.mjs';
import { currentReplyReview } from './reply-review.mjs';
import { reviewFollowup } from './followup-review.mjs';
import { followupQualityIssues } from './followup-quality.mjs';
import { DRAFT_CONTRACT,currentFollowupReview,followupHash,recoveryEligibility } from './recovery-policy.mjs';
import { automationEnabled } from './outreach-controls.mjs';
import {prepareBusinessOffer} from './business-offer.mjs';

export function businessException(message,knowledge,env=process.env) {
 const meta=message.ai_metadata || {};
 const text=routinePolicyText(approvedOfferText(message.subject+'\n'+message.body,meta.team_offer,env),knowledge.facts);
 // An invitation to request a quote is not an actual quote or commitment.
 // Declarative quote/pricing claims remain exceptions even without a number.
 const quoteClaim=/\b(?:our|your|the)\s+(?:quote|price|pricing)\s+(?:is|are|will|has|have)\b|\b(?:here is|here's|attached is|approved|confirmed)\s+(?:your |our |the )?(?:quote|price|pricing)\b/i.test(text);
 return quoteClaim || approvalNeeded(text) || /\$|\d\s*%|\b(refund|complaint|payment|invoice|contract|guarantee|discount|meeting|appointment|schedule a call|net\s*\d|credit|password|credentials|supplier)\b/i.test(text)
   || ['quote_request','meeting_request','escalate'].includes(meta.model_classification);
}
export function routineEligible(message,knowledge,env=process.env) {
 const meta=message.ai_metadata;
 if(!['reply','followup'].includes(message.kind) || !meta || meta.requires_approval!==false)return false;
 const acknowledgment=message.kind==='reply' && currentReplyReview(message) && meta.conversation_review.acknowledgment_only===true;
 if(meta.knowledge_version!==knowledge.version || !Array.isArray(meta.fact_ids) || (!meta.fact_ids.length && !acknowledgment) || !meta.fact_ids.every(k=>Object.hasOwn(knowledge.facts,k)))return false;
 if(message.kind==='reply' && (meta.classification!=='needs_review' || meta.model_classification!=='routine_product' || !currentReplyReview(message)))return false;
 if(message.kind==='followup' && meta.model_classification!=='followup')return false;
 return !businessException(message,knowledge,env);
}
export function introductionEvidenceEligible(message,research,now=new Date()) {
 const meta=message.ai_metadata || {},hash=createHash('sha256').update(message.subject+'\n'+message.body).digest('hex');
 return message.kind==='intro' && research?.verified===true && research.recurring_buyer===true
   && +now-Date.parse(research.verified_at)>=0 && +now-Date.parse(research.verified_at)<7*86400000
   && !!research.reviewer?.response_id && meta.research_review?.approved===true
   && !!meta.research_review.response_id && meta.research_review.content_hash===hash;
}
export function introductionEligible(message,knowledge,research,now=new Date(),env=process.env) {
 return introductionEvidenceEligible(message,research,now) && routineEligible({...message,kind:'followup',ai_metadata:{...message.ai_metadata,model_classification:'followup'}},knowledge,env);
}
export async function routeApproval(sql,message,settings,env=process.env,{followupReviewer=reviewFollowup,promoSql}={}) {
 if(!['draft','pending_approval'].includes(message.status))return {status:'not_reviewable'};
 const account=await contactCampaign(sql,message.contact_id,settings);
 if(!campaignAllowed(settings,account))return {status:'campaign_scope_hold'};
 if(message.kind==='reply')return {status:'manual_reply_only'};
 if(!['intro','followup'].includes(message.kind))return {status:'policy_hold',reason:'invalid_message_kind'};
 // Existing legacy records are not opened, rewritten, approved or deleted.
 if(settings.required_draft_contract && (settings.required_draft_contract!==DRAFT_CONTRACT || message.ai_metadata?.generation_contract!==DRAFT_CONTRACT))return {status:'legacy_hold'};
 if(settings.cold_outreach_paused)return {status:'cold_outreach_hold'};
 if(!releasedMessage(await releaseMembers(sql,settings),message))return {status:'business_release_hold'};
 if(!automationEnabled({...settings,paused:false},message.kind) ||
   (message.kind==='intro' && !introEnabledForAccount(settings,account)))return {status:'automation_disabled'};
 const [knowledge]=await sql`SELECT * FROM daniel_sales.knowledge ORDER BY created_at DESC LIMIT 1`;
 const meta=message.ai_metadata || {};
 if(!knowledge?.facts || meta.knowledge_version!==knowledge.version || !Array.isArray(meta.fact_ids)
   || !meta.fact_ids.length || !meta.fact_ids.every(k=>typeof k==='string' && Object.hasOwn(knowledge.facts,k)))
   return {status:'policy_hold',reason:'invalid_or_missing_business_fact_references'};
 const [contact]=await sql`SELECT c.research,c.suppressed_at,c.replied_at,EXISTS(SELECT 1 FROM daniel_sales.contacts peer WHERE peer.account_id=c.account_id AND peer.replied_at IS NOT NULL) AS account_replied FROM daniel_sales.contacts c WHERE c.id=${message.contact_id}`;
 if(!contact || contact.suppressed_at)return {status:'policy_hold',reason:'suppressed_or_missing_contact'};
 if(contact.replied_at || contact.account_replied)return {status:'policy_hold',reason:'human_reply_received'};
 if(message.kind==='intro' && !introductionEvidenceEligible(message,contact.research))
   return {status:'independent_review_hold',reason:'current_verified_research_and_content_review_required'};
 if(message.kind==='followup' && followupQualityIssues(message.body).length)
   return {status:'independent_review_hold',reason:'followup_editorial_veto'};
 if(message.kind==='followup' && meta.generation_contract===DRAFT_CONTRACT && !currentFollowupReview(message)) {
  const prior=meta.followup_review;
  if(prior?.approved===false && prior?.response_id && prior.content_hash===followupHash(message))
   return {status:'independent_review_hold',reason:'exact_content_was_rejected'};
  const review=await followupReviewer(sql,message,knowledge,env);
  await sql`UPDATE daniel_sales.messages SET ai_metadata=ai_metadata || ${JSON.stringify({followup_review:review})}::jsonb WHERE id=${message.id} AND status IN ('draft','pending_approval')`;
  await audit(sql,'daniel-review','followup_context_reviewed','message',message.id,{approved:review.approved===true,reason:review.reason,response_id:review.response_id || null});
  message={...message,ai_metadata:{...message.ai_metadata,followup_review:review}};
  if(!currentFollowupReview(message))return {status:'independent_review_hold',reason:'followup_content_review_failed'};
 }
 // Only a validated draft containing an actual business exception enters the
 // human queue. A quality/schema failure is not a business exception.
 if(businessException(message,knowledge,env)) {
  if(message.ai_metadata.requires_approval!==true)return {status:'policy_hold',reason:'exception_metadata_inconsistent'};
  await requestApproval(sql,message.id,'daniel-worker');
  return {status:'business_exception'};
 }
 if(settings.required_draft_contract) {
  const gate=recoveryEligibility(message,{...settings,paused:false},knowledge);
  if(!gate.ok)return {status:'policy_hold',reason:gate.reason};
 }
 const eligible=message.kind==='intro'
   ? introductionEligible(message,knowledge,contact.research,new Date(),env)
   : routineEligible(message,knowledge,env);
 if(!eligible)return {status:'policy_hold',reason:'routine_eligibility_failed'};
 // Durable decision record is created only after checks; policy approves it
 // immediately instead of leaving routine outreach for Brandon to approve.
 try {
  await prepareBusinessOffer(sql,message,{env,promoSql});
  await requestApproval(sql,message.id,'daniel-worker');
  const [approval]=await sql`SELECT id FROM daniel_sales.approvals WHERE message_id=${message.id} AND decision='pending'`;
  if(approval)await decide(sql,approval.id,'approved','Grounded routine outreach passed all eligibility and independent content checks; fresh-thread dispatch and pacing remain mandatory.','daniel-policy',{env,promoSql});
  return {status:approval?'approved':'no_pending_approval'};
 } catch(error) {
  if(!['BUSINESS_OFFER_RETRYABLE','BUSINESS_OFFER_UNAVAILABLE'].includes(error.code))throw error;
  // A storefront outage is not a manual business exception or a reason to
  // discover another prospect. Retain this exact reviewed draft for retry.
  await sql.transaction([
   sql`UPDATE daniel_sales.approvals SET decision='superseded',decided_at=now(),decided_by='daniel-policy' WHERE message_id=${message.id} AND decision='pending'`,
   sql`UPDATE daniel_sales.messages SET status='draft',approved_at=NULL,approved_by=NULL,error='Business offer unavailable; no email sent',updated_at=now(),ai_metadata=ai_metadata || ${JSON.stringify({outreach_offer_retry:error.code==='BUSINESS_OFFER_RETRYABLE',outreach_offer_hold:error.code==='BUSINESS_OFFER_RETRYABLE'?'retryable':'unavailable'})}::jsonb WHERE id=${message.id} AND status IN ('draft','pending_approval')`
  ]);
  return {status:'business_offer_hold',retryable:error.code==='BUSINESS_OFFER_RETRYABLE'};
 }
}

export async function retryBusinessOfferDrafts(sql,settings,env,options={}) {
 if(options.gmailTest || settings.paused || settings.cold_outreach_paused)return {retried:0};
 const members=await releaseMembers(sql,settings);
 const drafts=await sql`SELECT m.* FROM daniel_sales.messages m
   JOIN daniel_sales.contacts c ON c.id=m.contact_id JOIN daniel_sales.accounts a ON a.id=c.account_id
   WHERE m.status='draft' AND m.ai_metadata->>'outreach_offer_retry'='true'
     AND (${members===null} OR m.contact_id=ANY(${members?.map(x=>x.id) ?? []}::uuid[]))
     AND daniel_sales.campaign_eligible(${settings.outreach_scope ?? 'all'},a.outreach_campaign,a.segment)
     AND ((m.kind='intro' AND (${settings.auto_prospect===true} OR
          (${schoolIntroductionsEnabled(settings)} AND a.outreach_campaign='schools-2027')))
          OR (m.kind='followup' AND ${settings.auto_followup===true}))
   ORDER BY m.updated_at,m.id LIMIT 10`;
 for(const message of drafts) {
  if(!releasedMessage(members,message))continue;
  try {
   const outcome=await routeApproval(sql,message,settings,env,options);
   if(outcome.status!=='approved' && outcome.retryable!==true) {
    await sql`UPDATE daniel_sales.messages SET ai_metadata=ai_metadata || ${JSON.stringify({outreach_offer_retry:false,outreach_offer_hold:outcome.status})}::jsonb,updated_at=now() WHERE id=${message.id} AND status='draft'`;
   }
  } catch {
   // Isolate a stale draft or reviewer error from every other message and the
   // rest of the worker. Rotate retries and bound non-issuance failures.
   const errors=Number(message.ai_metadata?.outreach_offer_retry_errors || 0)+1;
   await sql`UPDATE daniel_sales.messages SET ai_metadata=ai_metadata || ${JSON.stringify({outreach_offer_retry:errors<3,outreach_offer_retry_errors:errors,outreach_offer_hold:errors<3?'retryable':'review_required'})}::jsonb,error='Business offer retry held; no email sent',updated_at=now() WHERE id=${message.id} AND status='draft'`;
  }
 }
 return {retried:drafts.length};
}
