import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createTestDatabase,TEST_NOW} from './test-database.mjs';
import {createProspect,saveDraft,requestApproval,decide} from '../store.mjs';
import {dispatch} from '../dispatch.mjs';
import {prepareBusinessOffer,businessOfferBody} from '../business-offer.mjs';
import {renderSalesEmail} from '../email-design.mjs';
import {handler} from '../api.mjs';
import {routeApproval,retryBusinessOfferDrafts} from '../automation.mjs';
import {contentHash} from '../recovery-policy.mjs';
import {replenishQualifiedIntroductions} from '../qualified-intro-supply.mjs';
import promotion from '../../../netlify/functions/_shared/outreach-business-promotion.cjs';
import validation from '../../../netlify/functions/_shared/discount-validation.cjs';
import payments from '../../../netlify/functions/_shared/payment-discount-reservation.cjs';
import totals from '../../../netlify/functions/_shared/checkoutTotals.cjs';

let f,sql;
test.beforeEach(async t=>{t.mock.timers.enable({apis:['Date'],now:new Date(TEST_NOW)});f=await createTestDatabase();sql=f.sql;});
test.afterEach(async()=>{await f.close();});
const issue=(businessName,accountId=randomUUID(),contactId=randomUUID())=>promotion.issueBusinessCode(sql,{businessName,accountId,contactId});
test('issuance sanitizes names, reuses one business code, and stores collisions without overwriting',async()=>{
  const account=randomUUID(),contact=randomUUID();
  const first=await issue("Momma's BBQ",account,contact);
  assert.equal(first.code,'MOMMASBBQ25');assert.equal(first.contact_id,contact);
  assert.equal((await issue('Renamed Business',account)).code,first.code);
  assert.equal((await issue('Elite Auto Spa')).code,'ELITEAUTOSPA25');
  const a=await issue('A & B'),b=await issue('A B');
  assert.equal(a.code,'AB25');assert.equal(b.code,'AB252');
  assert.equal((await sql`SELECT count(*)::int AS n FROM outreach_business_codes`)[0].n,4);
  assert.equal((await issue('Trixie')).code,'TRIXIE252');
  assert.equal((await issue('Postcard')).code,'POSTCARD252');
});
test('only issued codes validate; 25 percent uses NEW20 subtotal and replaces its discount',async()=>{
  const offer=await issue('Sample Business');
  const items=[{id:'banner',product_type:'banner',width_in:72,height_in:36,quantity:1,line_total_cents:9000}];
  const before=await validation.validateDiscountForCheckout({sql,code:'NEW20',items});
  const valid=await validation.validateDiscountForCheckout({sql,code:offer.code,items});
  assert.equal(valid.valid,true);assert.equal(valid.discount.discountPercentage,25);
  const options={minFloorCents:2000,freeShipping:true};
  const welcome=totals.computeTotals(items,.06,options,before.discount);
  const outreach=totals.computeTotals(items,.06,options,valid.discount);
  assert.equal(welcome.applied_discount_cents,1800);
  assert.equal(outreach.adjusted_subtotal_cents,9000);
  assert.equal(outreach.applied_discount_cents,2250);
  assert.equal(outreach.tax_cents,405);assert.equal(outreach.total_cents,7155);
  assert.equal(outreach.applied_promo_code,offer.code);
  const mixed=[...items,{id:'display',product_type:'specialty',quantity:1,line_total_cents:11000}];
  assert.equal(totals.computeTotals(mixed,.06,options,before.discount).applied_discount_cents,4000);
  assert.equal(totals.computeTotals(mixed,.06,options,valid.discount).applied_discount_cents,5000);
  assert.equal((await validation.validateDiscountForCheckout({sql,code:'UNISSUEDBUSINESS25',items})).valid,false);
  await sql`INSERT INTO discount_codes(code,discount_percentage,expires_at,campaign) VALUES('UNISSUEDROW25',25,'2099-01-01',${promotion.CAMPAIGN})`;
  assert.equal((await validation.validateDiscountForCheckout({sql,code:'UNISSUEDROW25',items})).valid,false);
});
test('reservation retries are valid only for their checkout; failed payment releases and paid redemption is idempotent',async()=>{
  const offer=await issue('Checkout Test');
  const id=randomUUID(),key='checkout-one';
  const [order]=await sql`INSERT INTO orders(id,email,checkout_idempotency_key,discount_code,applied_discount_type,applied_discount_cents) VALUES(${id},'fixture@example.test',${key},${offer.code},'promo',2250) RETURNING *`;
  assert.equal((await payments.claimPaymentDiscount(sql,order)).ok,true);
  assert.equal((await validation.validateDiscountForCheckout({sql,code:offer.code,checkoutKey:key})).valid,true);
  assert.equal((await validation.validateDiscountForCheckout({sql,code:offer.code,checkoutKey:'other'})).valid,false);
  await payments.releasePaymentDiscount(sql,order);
  assert.equal((await validation.validateDiscountForCheckout({sql,code:offer.code})).valid,true);
  await payments.claimPaymentDiscount(sql,order);
  await sql`UPDATE orders SET status='paid' WHERE id=${id}`;
  assert.equal((await payments.completePaymentDiscount(sql,order)).ok,true);
  assert.equal((await payments.completePaymentDiscount(sql,order)).ok,true);
  const [record]=await sql`SELECT * FROM outreach_business_codes WHERE code=${offer.code}`;
  assert.equal(record.redeemed_order_id,id);assert.equal(record.status,'redeemed');
  assert.equal((await validation.validateDiscountForCheckout({sql,code:offer.code})).valid,false);
});
async function draft(kind='intro') {
  const p=await createProspect(sql,{name:"Momma's BBQ",segment:'restaurant',website:'https://example.test',source_url:'https://example.test/contact',contact_name:'Sample Buyer',email:randomUUID()+'@example.test'},'test');
  const m=await saveDraft(sql,{contact_id:p.contact_id,kind,subject:'Sample banner idea',body:'Could a banner help announce your next event?'},'test');
  return {p,m};
}
test('intro and follow-up preview use the same persisted code; queuing and dispatch retain controls and reviewed copy',async()=>{
  const {p,m}=await draft();
  await requestApproval(sql,m.id,'test');
  const [a]=await sql`SELECT id FROM daniel_sales.approvals WHERE message_id=${m.id}`;
  await decide(sql,a.id,'approved','Test','test',{promoSql:sql});
  const [intro]=await sql`SELECT * FROM daniel_sales.messages WHERE id=${m.id}`;
  assert.equal(intro.status,'queued');assert.equal(intro.body,m.body);
  const followup=await saveDraft(sql,{contact_id:p.contact_id,kind:'followup',subject:'Re: Sample banner idea',body:'A window banner could highlight the next seasonal special.'},'test');
  const prepared=await prepareBusinessOffer(sql,followup,{promoSql:sql});
  assert.equal(intro.ai_metadata.outreach_offer.code,prepared.ai_metadata.outreach_offer.code);
  for(const message of [intro,prepared]) {
    const body=businessOfferBody(message,message.ai_metadata.outreach_offer),html=renderSalesEmail(body);
    assert.equal(body.split('Your code:').length-1,1);
    assert.match(body,/Your code: MOMMASBBQ25 — 25% off your first banner\./);
    assert.match(html,/PO Box 368, Crestwood, KY 40014/);
    assert.doesNotMatch(html,/sitewide|unlimited|no expiration/);
  }
  const [before]=await sql`SELECT * FROM daniel_sales.settings WHERE id=1`;
  let sends=0;
  const result=await dispatch(sql,{DANIEL_AGENT_MODE:'preview'},null,{promoSql:sql,now:new Date(TEST_NOW),send:async()=>{sends++;throw Error('No email allowed');}});
  assert.equal(sends,0);assert.equal(result.simulated,1);
  const [delivery]=await sql`SELECT body FROM daniel_sales.test_deliveries WHERE message_id=${m.id}`;
  assert.match(delivery.body,/Your code: MOMMASBBQ25/);
  assert.deepEqual((await sql`SELECT * FROM daniel_sales.settings WHERE id=1`)[0],before);
});
test('checkout database failure prevents queuing and prevents already-queued delivery before claiming quota',async()=>{
  const {m}=await draft();await requestApproval(sql,m.id,'test');
  const [a]=await sql`SELECT id FROM daniel_sales.approvals WHERE message_id=${m.id}`;
  const offline=()=>{throw Error('Storefront database unavailable');};
  await assert.rejects(decide(sql,a.id,'approved','Test','test',{promoSql:offline}),/unavailable/);
  assert.equal((await sql`SELECT status FROM daniel_sales.messages WHERE id=${m.id}`)[0].status,'pending_approval');
  await decide(sql,a.id,'approved','Test','test',{promoSql:sql});
  const result=await dispatch(sql,{DANIEL_AGENT_MODE:'preview'},null,{promoSql:offline,now:new Date(TEST_NOW)});
  assert.equal(result.held,1);assert.equal(result.simulated,0);
  assert.equal((await sql`SELECT status FROM daniel_sales.messages WHERE id=${m.id}`)[0].status,'queued');
  assert.equal((await sql`SELECT count(*)::int AS n FROM daniel_sales.test_deliveries`)[0].n,0);
});
test('editing a prepared draft clears its stale delivery preview without losing the stored business code',async()=>{
  const {m}=await draft();
  const prepared=await prepareBusinessOffer(sql,m,{promoSql:sql});
  const env={DANIEL_ALLOWED_HOST:'preview.test',DANIEL_ADMIN_PASSWORD:'fixture-password',DANIEL_SESSION_SECRET:'fixture-secret-at-least-32-characters'};
  const request=(path,data,cookie='')=>new Request('https://preview.test'+path,{method:'POST',headers:{origin:'https://preview.test',cookie,'content-type':'application/json'},body:JSON.stringify(data)});
  const login=await handler(request('/api/daniel/login',{password:'fixture-password'}),{},{sql,env});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const edited=await handler(request('/api/daniel/draft/edit',{id:m.id,subject:m.subject,body:'Updated reviewed copy.'},cookie),{},{sql,env});
  assert.equal(edited.status,200);
  const [saved]=await sql`SELECT * FROM daniel_sales.messages WHERE id=${m.id}`;
  assert.equal(saved.ai_metadata.outreach_rendered_body,undefined);
  assert.equal(saved.ai_metadata.outreach_offer.code,prepared.ai_metadata.outreach_offer.code);
  assert.equal(saved.body,'Updated reviewed copy.');
});

test('revocation blocks payment reservation but cannot strand an already captured reserved order',async()=>{
  const offer=await issue('Revocation Test');
  const [order]=await sql`INSERT INTO orders(id,email,discount_code,applied_discount_type,applied_discount_cents) VALUES(${randomUUID()},'fixture@example.test',${offer.code},'promo',2250) RETURNING *`;
  await sql`UPDATE outreach_business_codes SET status='revoked' WHERE code=${offer.code}`;
  assert.equal((await payments.claimPaymentDiscount(sql,order)).ok,false);
  assert.equal((await sql`SELECT used FROM discount_codes WHERE code=${offer.code}`)[0].used,false);
  await sql`UPDATE outreach_business_codes SET status='issued' WHERE code=${offer.code}`;
  assert.equal((await payments.claimPaymentDiscount(sql,order)).ok,true);
  await sql`UPDATE outreach_business_codes SET status='revoked' WHERE code=${offer.code}`;
  await sql`UPDATE orders SET status='paid' WHERE id=${order.id}`;
  assert.equal((await payments.completePaymentDiscount(sql,order)).ok,true);
  assert.equal((await payments.completePaymentDiscount(sql,order)).ok,true);
  const [saved]=await sql`SELECT * FROM outreach_business_codes WHERE code=${offer.code}`;
  assert.equal(saved.redeemed_order_id,order.id);assert.equal(saved.status,'revoked');
  assert.equal((await validation.validateDiscountForCheckout({sql,code:offer.code})).valid,false);
});

test('routine issuance outage retries the same reviewed draft without pending approvals or duplicate prospects',async()=>{
  const {p,m}=await draft();
  const [kb]=await sql`SELECT * FROM daniel_sales.knowledge ORDER BY created_at DESC LIMIT 1`;
  const meta={requires_approval:false,knowledge_version:kb.version,fact_ids:[Object.keys(kb.facts)[0]],research_review:{approved:true,response_id:'qa-review',content_hash:contentHash(m)}};
  await sql`UPDATE daniel_sales.contacts SET research=${JSON.stringify({verified:true,recurring_buyer:true,verified_at:TEST_NOW,reviewer:{response_id:'qa-research'}})}::jsonb WHERE id=${p.contact_id}`;
  const [message]=await sql`UPDATE daniel_sales.messages SET ai_metadata=${JSON.stringify(meta)}::jsonb WHERE id=${m.id} RETURNING *`;
  const [settings]=await sql`SELECT * FROM daniel_sales.settings WHERE id=1`;
  let calls=0;
  const flaky=(strings,...values)=>{if(++calls===2)throw Error('Storefront outage after first preparation');return sql(strings,...values);};
  assert.deepEqual(await routeApproval(sql,message,settings,{}, {promoSql:flaky}),{status:'business_offer_hold',retryable:true});
  assert.equal((await sql`SELECT count(*)::int AS n FROM daniel_sales.approvals WHERE decision='pending'`)[0].n,0);
  assert.equal((await sql`SELECT status FROM daniel_sales.messages WHERE id=${m.id}`)[0].status,'draft');
  await retryBusinessOfferDrafts(sql,settings,{}, {promoSql:sql});
  const [queued]=await sql`SELECT * FROM daniel_sales.messages WHERE id=${m.id}`;
  assert.equal(queued.status,'queued');assert.equal(queued.ai_metadata.outreach_offer_retry,false);
  assert.equal((await sql`SELECT count(*)::int AS n FROM daniel_sales.accounts`)[0].n,1);
  assert.equal((await sql`SELECT count(*)::int AS n FROM daniel_sales.messages`)[0].n,1);
  assert.equal((await sql`SELECT count(*)::int AS n FROM outreach_business_codes`)[0].n,1);
});

async function retryDraft() {
  const {p,m}=await draft();
  const [kb]=await sql`SELECT * FROM daniel_sales.knowledge ORDER BY created_at DESC LIMIT 1`;
  const meta={outreach_offer_retry:true,requires_approval:false,knowledge_version:kb.version,fact_ids:[Object.keys(kb.facts)[0]],research_review:{approved:true,response_id:'qa-review',content_hash:contentHash(m)}};
  await sql`UPDATE daniel_sales.contacts SET research=${JSON.stringify({verified:true,recurring_buyer:true,verified_at:TEST_NOW,reviewer:{response_id:'qa-research'}})}::jsonb WHERE id=${p.contact_id}`;
  await sql`UPDATE daniel_sales.opportunities SET stage='qualified' WHERE id=${p.opportunity_id}`;
  const [message]=await sql`UPDATE daniel_sales.messages SET ai_metadata=${JSON.stringify(meta)}::jsonb WHERE id=${m.id} RETURNING *`;
  return {p,message,settings:(await sql`SELECT * FROM daniel_sales.settings WHERE id=1`)[0]};
}

test('controlled Gmail acceptance cannot select or prepare production retry drafts',async()=>{
  const {message,settings}=await retryDraft();
  const result=await retryBusinessOfferDrafts(()=>{throw Error('No production query allowed');},settings,{}, {gmailTest:true});
  assert.deepEqual(result,{retried:0});
  assert.equal((await sql`SELECT status FROM daniel_sales.messages WHERE id=${message.id}`)[0].status,'draft');
  assert.equal((await sql`SELECT count(*)::int AS n FROM outreach_business_codes`)[0].n,0);
});

test('temporarily disabling an outreach kind preserves its retry until re-enabled',async()=>{
  const {message,settings}=await retryDraft();
  assert.deepEqual(await retryBusinessOfferDrafts(sql,{...settings,auto_prospect:false},{},{promoSql:sql}),{retried:0});
  assert.equal((await sql`SELECT ai_metadata FROM daniel_sales.messages WHERE id=${message.id}`)[0].ai_metadata.outreach_offer_retry,true);
  await retryBusinessOfferDrafts(sql,settings,{}, {promoSql:sql});
  assert.equal((await sql`SELECT status FROM daniel_sales.messages WHERE id=${message.id}`)[0].status,'queued');
  const {m:followup}=await draft('followup');
  await sql`UPDATE daniel_sales.messages SET ai_metadata='{"outreach_offer_retry":true}'::jsonb WHERE id=${followup.id}`;
  assert.deepEqual(await retryBusinessOfferDrafts(sql,{...settings,auto_followup:false},{},{promoSql:sql}),{retried:0});
  assert.equal((await sql`SELECT ai_metadata FROM daniel_sales.messages WHERE id=${followup.id}`)[0].ai_metadata.outreach_offer_retry,true);
});

test('one retry exception does not stop other drafts and repeated non-offer errors are bounded',async()=>{
  const a=await retryDraft(),b=await retryDraft();
  await sql`UPDATE daniel_sales.messages SET updated_at='2026-01-01' WHERE id=${a.message.id}`;
  let fail=true;
  const flaky=(strings,...values)=>{if(fail && strings.join('').includes('FROM daniel_sales.knowledge')){fail=false;throw Error('Reviewer dependency temporarily unavailable');}return sql(strings,...values);};
  flaky.transaction=sql.transaction;
  await retryBusinessOfferDrafts(flaky,a.settings,{}, {promoSql:sql});
  assert.equal((await sql`SELECT status FROM daniel_sales.messages WHERE id=${b.message.id}`)[0].status,'queued');
  for(let i=0;i<2;i++){fail=true;await retryBusinessOfferDrafts(flaky,a.settings,{}, {promoSql:sql});}
  const [held]=await sql`SELECT ai_metadata,status FROM daniel_sales.messages WHERE id=${a.message.id}`;
  assert.equal(held.status,'draft');assert.equal(held.ai_metadata.outreach_offer_retry,false);
  assert.equal(held.ai_metadata.outreach_offer_retry_errors,3);
});

test('ineligible old retry drafts leave the queue so a newer eligible draft is not starved',async()=>{
  for(let i=0;i<10;i++){
    const {m}=await draft();
    await sql`UPDATE daniel_sales.messages SET ai_metadata='{"outreach_offer_retry":true}'::jsonb,updated_at='2026-01-01' WHERE id=${m.id}`;
  }
  const {message,settings}=await retryDraft();
  await retryBusinessOfferDrafts(sql,settings,{}, {promoSql:sql});
  assert.equal((await sql`SELECT count(*)::int AS n FROM daniel_sales.messages WHERE ai_metadata->>'outreach_offer_retry'='true'`)[0].n,1);
  await retryBusinessOfferDrafts(sql,settings,{}, {promoSql:sql});
  assert.equal((await sql`SELECT status FROM daniel_sales.messages WHERE id=${message.id}`)[0].status,'queued');
});

test('permanent issuance errors stay held and qualified supply does not rebuild an unavailable offer',async()=>{
  const {p,message,settings}=await retryDraft();
  await sql`UPDATE daniel_sales.accounts SET name='東京' WHERE id=${p.id}`;
  assert.deepEqual(await routeApproval(sql,message,settings,{}, {promoSql:()=>{throw Error('Invalid names must not query checkout');}}),{status:'business_offer_hold',retryable:false});
  let rewrites=0;
  const result=await replenishQualifiedIntroductions(sql,{},settings,{promoSql:sql,draft:async()=>{rewrites++;throw Error('No rewrite allowed');}});
  assert.equal(result.status,'no_eligible_qualified_drafts');assert.equal(rewrites,0);
  await sql`UPDATE daniel_sales.accounts SET name='Valid Name' WHERE id=${p.id}`;
  const deterministic=()=>{throw Object.assign(Error('SQL issuance input rejected'),{code:'P0001'});};
  assert.deepEqual(await routeApproval(sql,message,settings,{}, {promoSql:deterministic}),{status:'business_offer_hold',retryable:false});
  assert.equal((await sql`SELECT count(*)::int AS n FROM daniel_sales.approvals WHERE decision='pending'`)[0].n,0);
});
