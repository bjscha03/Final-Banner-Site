import {campaignAllowed,schoolCampaignAccount} from './schools-policy.mjs';
import { neon } from '@neondatabase/serverless';
import promotion from '../../netlify/functions/_shared/outreach-business-promotion.cjs';
import { offerText as legacyOfferText } from './team-offer.mjs';
import { environment } from './config.mjs';

export function promotionDatabase(env) {
  const url=env.DATABASE_URL || env.NETLIFY_DATABASE_URL;
  if (!url) throw Error('Checkout promotion database is not configured');
  // Never use DANIEL_DATABASE_URL: checkout reads a separate database.
  return neon(url);
}

export function businessOfferBody(message, offer) {
  if (!offer || offer.status!=='issued' || !/^[A-Z0-9]+$/.test(offer.code)) throw Error('An issued business offer is required');
  let body=String(message.body);
  // Retain reviewed copy byte-for-byte except an exact obsolete server offer.
  // Never add the old unlimited/sitewide claims to the current school/business offer.
  if(message.ai_metadata?.team_offer?.code) body=body.replace(legacyOfferText(message.ai_metadata.team_offer.code),'').trim();
  body=body.replace(/^Your code: [A-Z0-9]+ — 25% off your first banner\.$/gm,'').trim();
  body=body.replace(/^Your school code: [A-Z0-9]+ — .*$/gm,'').trim();
  return body+'\n\n'+(offer.offer_type==='school' ? promotion.schoolOfferText(offer.code) : promotion.offerText(offer.code));
}

export async function prepareBusinessOffer(sql, message, {env=environment(),promoSql}={}) {
  if(!['intro','followup'].includes(message.kind)) return message;
  const [contact]=await sql`SELECT c.id,c.account_id,a.name AS company,a.segment,a.outreach_campaign FROM daniel_sales.contacts c JOIN daniel_sales.accounts a ON a.id=c.account_id WHERE c.id=${message.contact_id}`;
  if(!contact) throw Error('Business offer contact is missing');
  const [settings]=await sql`SELECT * FROM daniel_sales.settings WHERE id=1`;
  if(settings?.outreach_scope==='schools_only' && !schoolCampaignAccount(contact)) throw Object.assign(Error('Custom introduction codes are restricted to the schools campaign. Non-school offers remain shared-code/manual after a confirmed reply.'),{code:'SCHOOL_CAMPAIGN_REQUIRED'});
  if(!campaignAllowed(settings,contact))
    throw Object.assign(Error('Business offer requires an enrolled account with a matching segment.'),{code:'CAMPAIGN_SCOPE_HOLD'});
  let offer;
  try {
    if(!String(contact.company || '').toUpperCase().replace(/[^A-Z0-9]/g,'')) {
      throw Object.assign(Error('Business name cannot form an offer code'),{code:'BUSINESS_OFFER_UNAVAILABLE'});
    }
    offer=await (schoolCampaignAccount(contact) ? promotion.issueSchoolCode : promotion.issueBusinessCode)(promoSql || promotionDatabase(env),{
      accountId:contact.account_id,contactId:contact.id,businessName:contact.company,
    });
  } catch(error) {
    const permanent=error.code==='BUSINESS_OFFER_UNAVAILABLE' || error.code==='P0001' || /^22/.test(String(error.code || ''));
    throw Object.assign(Error('Business offer issuance unavailable'),{code:permanent?'BUSINESS_OFFER_UNAVAILABLE':'BUSINESS_OFFER_RETRYABLE'});
  }
  const body=businessOfferBody(message,offer);
  const metadata={outreach_offer:offer,outreach_rendered_body:body,outreach_offer_retry:false,outreach_offer_hold:null,outreach_offer_retry_errors:0};
  // Persist only separate delivery metadata: independent content-review hashes
  // continue to cover the unmodified draft. Failure here prevents queuing/sending.
  const [saved]=await sql`UPDATE daniel_sales.messages SET ai_metadata=ai_metadata || ${JSON.stringify(metadata)}::jsonb,error=NULL,updated_at=now() WHERE id=${message.id} AND status IN ('draft','pending_approval','queued') RETURNING *`;
  if(!saved) throw Error('Message changed before business offer was attached');
  return saved;
}
