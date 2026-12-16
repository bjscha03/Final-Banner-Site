import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createTestDatabase,TEST_NOW} from './tests/test-database.mjs';
import {createProspect,saveDraft} from './store.mjs';
import {runWorker} from './worker.mjs';
import {gmailRequest} from './gmail.mjs';
import {prepareBusinessOffer,businessOfferBody} from './business-offer.mjs';
import {campaignAllowed} from './schools-policy.mjs';
import {revalidateBacklog} from './backlog-revalidation.mjs';
import {dispatch} from './dispatch.mjs';
import promotion from '../../netlify/functions/_shared/outreach-business-promotion.cjs';
import validation from '../../netlify/functions/_shared/discount-validation.cjs';
import payments from '../../netlify/functions/_shared/payment-discount-reservation.cjs';
import totals from '../../netlify/functions/_shared/checkoutTotals.cjs';

const fixtureInput = (patch={}) => ({name:'Lincoln High School',website:'https://example.test',source_url:'https://example.test/contact',contact_name:'School office',email:randomUUID()+'@example.test',segment:'Education',outreach_campaign:'schools-2027',...patch});
test('school banner scope coexists with 041 scopes but is unavailable to unrelated or null campaigns',async()=>{
 const f=await createTestDatabase();
 try {
  const insert=(scope,campaign)=>f.db.query(
    "INSERT INTO discount_codes(code,discount_percentage,expires_at,discount_scope,campaign) VALUES($1,25,'2027-07-01 04:00Z',$2,$3)",
    [randomUUID(),scope,campaign]);
  await insert('order',null);
  await insert('recovery_qualifying_banner_lines','abandoned_cart_large_banner_25');
  for(const campaign of [null,'daniel-business-25-v1','another-campaign']){
   await assert.rejects(insert('banner_lines',campaign),{code:'23514'});
  }
  await assert.rejects(insert('unknown',promotion.SCHOOL_CAMPAIGN),{code:'23514'});
  const offer=await promotion.issueSchoolCode(f.sql,{accountId:randomUUID(),contactId:randomUUID(),businessName:'Fixture School'});
  const [row]=await f.sql`SELECT campaign,discount_scope FROM discount_codes WHERE code=${offer.code}`;
  assert.deepEqual(row,{campaign:promotion.SCHOOL_CAMPAIGN,discount_scope:'banner_lines'});
 }finally{await f.close();}
});
async function controls(sql,paused=true) { await sql`UPDATE daniel_sales.settings SET paused=${paused},auto_prospect=false,auto_followup=false,schools_intro_enabled=true,outreach_scope='schools_only' WHERE id=1`;return (await sql`SELECT * FROM daniel_sales.settings WHERE id=1`)[0]; }

test('Gmail reads retry transient 502 twice and recover, while sends and permanent 403 errors are never retried',async()=>{
 let calls=0;const waits=[];
 const read=await gmailRequest('fixture','/history',{}, {fetcher:async()=>++calls<3?new Response('gateway',{status:502}):Response.json({historyId:'fixture'}),sleep:async ms=>waits.push(ms)});
 assert.equal(read.historyId,'fixture');assert.equal(calls,3);assert.deepEqual(waits,[250,500]);
 for(const [options,status] of [[{method:'POST'},502],[{},403]]){
  calls=0;await assert.rejects(gmailRequest('fixture','/messages/send',options,{fetcher:async()=>{calls++;return Response.json({error:{}},{status});},sleep:async()=>{throw Error('No retry permitted');}}));
  assert.equal(calls,1);
 }
});

test('exhausted reads have bounded safe diagnostics and no response body or credentials in errors',async()=>{
 let calls=0;
 await assert.rejects(gmailRequest('PRIVATE_TOKEN','/history',{}, {fetcher:async()=>{calls++;return new Response('PRIVATE_RESPONSE',{status:502});},sleep:async()=>{}}),error=>{
  assert.equal(error.status,502);assert.equal(error.attempts,3);assert.equal(error.phase,'gmail_read');assert.equal(error.retryable,true);assert.doesNotMatch(error.message,/PRIVATE/);return true;
 });assert.equal(calls,3);
});

test('paused worker checks pause before OAuth/mailbox work and finishes cleanly with zero provider calls',async()=>{
 const f=await createTestDatabase();try{
  await controls(f.sql,true);
  await f.sql`INSERT INTO daniel_sales.mailbox(id,email,encrypted_refresh_token) VALUES(1,'fixture@example.test','not-a-real-token')`;
  let calls=0;const forbidden=async()=>{calls++;throw Object.assign(Error('fixture 502'),{status:502});};
  const result=await runWorker({DANIEL_AGENT_MODE:'live',CONTEXT:'production',DANIEL_CUTOVER_APPROVED:'true'},{sql:f.sql,accessToken:forbidden,syncMailbox:forbidden});
  assert.equal(result.status,'paused');assert.equal(result.sent,0);assert.equal(calls,0);
  assert.equal((await f.sql`SELECT status FROM daniel_sales.runs ORDER BY started_at DESC LIMIT 1`)[0].status,'paused');
 }finally{await f.close();}
});

test('persistent transient sync errors defer a resumed fixture worker before any outbound work',async()=>{
 const f=await createTestDatabase();try{
  await controls(f.sql,false);
  await f.sql`INSERT INTO daniel_sales.mailbox(id,email,encrypted_refresh_token) VALUES(1,'fixture@example.test','not-a-real-token')`;
  const result=await runWorker({DANIEL_AGENT_MODE:'live',CONTEXT:'production',DANIEL_CUTOVER_APPROVED:'true'},{sql:f.sql,accessToken:async()=> 'fixture',syncMailbox:async()=>{throw Object.assign(Error('fixture 502'),{status:502,phase:'gmail_read',attempts:3,retryable:true});}});
  assert.equal(result.status,'sync_deferred');assert.equal(result.sent,0);assert.equal(result.gmailDiagnostic.attempts,3);
  assert.equal((await f.sql`SELECT count(*)::int AS n FROM daniel_sales.messages WHERE direction='outbound'`)[0].n,0);
 }finally{await f.close();}
});

test('only explicit Education + campaign enrollment passes the SQL claim; paused, legacy Education and non-school accounts stay blocked',async()=>{
 const f=await createTestDatabase();try{
  await controls(f.sql,false);
  const eligible=await createProspect(f.sql,fixtureInput(),'fixture');
  const oldSchool=await createProspect(f.sql,fixtureInput({outreach_campaign:null}),'fixture');
  const business=await createProspect(f.sql,fixtureInput({outreach_campaign:null,segment:'Construction'}),'fixture');
  const queue=async p=>{const m=await saveDraft(f.sql,{contact_id:p.contact_id,kind:'intro',due_at:TEST_NOW,subject:'Fixture',body:'Fixture only; no sending provider.'},'fixture');await f.sql`UPDATE daniel_sales.messages SET status='queued',approved_at=now() WHERE id=${m.id}`;return m;};
  for(const p of [oldSchool,business]){
   const m=await queue(p);assert.equal((await f.sql`SELECT * FROM daniel_sales.claim_message(${m.id},25)`).length,0);
  }
  const m=await queue(eligible);
  await controls(f.sql,true);assert.equal((await f.sql`SELECT * FROM daniel_sales.claim_message(${m.id},25)`).length,0);
  await controls(f.sql,false);assert.equal((await f.sql`SELECT * FROM daniel_sales.claim_message(${m.id},25)`).length,1);
  assert.equal((await f.sql`SELECT auto_prospect FROM daniel_sales.settings WHERE id=1`)[0].auto_prospect,false);
  const settings=await controls(f.sql,false);
  assert.equal(campaignAllowed(settings,{segment:'Education'}),false);
  assert.equal(campaignAllowed(settings,{segment:'Construction',outreach_campaign:'schools-2027'}),false);
  await assert.rejects(createProspect(f.sql,fixtureInput({segment:'Construction'}),'fixture'),/require.*Education/);
 }finally{await f.close();}
});

test('school intro gets a stable school-name 25% checkout code before any reply; non-schools cannot issue custom codes',async()=>{
 const f=await createTestDatabase();try{
  await controls(f.sql,true);
  const p=await createProspect(f.sql,fixtureInput(),'fixture');
  const m=await saveDraft(f.sql,{contact_id:p.contact_id,kind:'intro',due_at:TEST_NOW,subject:'School banner',body:'Could a banner help families find the school entrance?'},'fixture');
  const first=await prepareBusinessOffer(f.sql,m,{promoSql:f.sql});
  const second=await prepareBusinessOffer(f.sql,m,{promoSql:f.sql});
  assert.equal(first.ai_metadata.outreach_offer.code,'LINCOLNHIGHSCHOOL25');
  assert.equal(first.ai_metadata.outreach_offer.code,second.ai_metadata.outreach_offer.code);
  assert.match(businessOfferBody(first,first.ai_metadata.outreach_offer),/Your school code: LINCOLNHIGHSCHOOL25 — 25% off/);
  assert.equal((await f.sql`SELECT replied_at FROM daniel_sales.contacts WHERE id=${p.contact_id}`)[0].replied_at,null);
  const old=await createProspect(f.sql,fixtureInput({outreach_campaign:null}),'fixture');
  const oldDraft=await saveDraft(f.sql,{contact_id:old.contact_id,kind:'intro',due_at:TEST_NOW,subject:'Hold',body:'Legacy must remain held.'},'fixture');
  await assert.rejects(prepareBusinessOffer(f.sql,oldDraft,{promoSql:f.sql}),error=>error.code==='SCHOOL_CAMPAIGN_REQUIRED');
  assert.equal((await f.sql`SELECT count(*)::int AS n FROM outreach_business_codes`)[0].n,1);
 }finally{await f.close();}
});

test('school-only research cannot consume a legacy prospect, and dispatch cannot send an old queued introduction',async()=>{
 const f=await createTestDatabase();try{
  const settings=await controls(f.sql,false);
  const p=await createProspect(f.sql,fixtureInput({outreach_campaign:null}),'fixture');
  await f.sql`UPDATE daniel_sales.contacts SET research='{"requires_revalidation":true}'::jsonb WHERE id=${p.contact_id}`;
  let calls=0;const noResearch=async()=>{calls++;throw Error('Legacy research forbidden');};
  assert.equal(await revalidateBacklog(f.sql,{},'fixture',{settings,research:noResearch,readPage:noResearch,validate:noResearch}),null);
  const m=await saveDraft(f.sql,{contact_id:p.contact_id,kind:'intro',due_at:TEST_NOW,subject:'Hold',body:'Legacy hold.'},'fixture');
  await f.sql`UPDATE daniel_sales.messages SET status='queued',approved_at=now() WHERE id=${m.id}`;
  const result=await dispatch(f.sql,{DANIEL_AGENT_MODE:'preview'},null,{now:new Date(TEST_NOW),promoSql:f.sql,send:async()=>{calls++;throw Error('Sends forbidden');}});
  assert.equal(result.sent,0);assert.equal(result.simulated,0);assert.equal(calls,0);
  // A full old backlog cannot starve a new, explicitly enrolled school.
  for(let index=0;index<26;index++) {
    const old=await saveDraft(f.sql,{contact_id:p.contact_id,kind:'intro',due_at:TEST_NOW,subject:'Legacy '+index,body:'Legacy held.'},'fixture');
    await f.sql`UPDATE daniel_sales.messages SET status='queued',approved_at=now() WHERE id=${old.id}`;
  }
  const school=await createProspect(f.sql,fixtureInput(),'fixture');
  const intro=await saveDraft(f.sql,{contact_id:school.contact_id,kind:'intro',due_at:TEST_NOW,subject:'School entrance banner',body:'Could a banner help visitors find the school entrance?'},'fixture');
  await prepareBusinessOffer(f.sql,intro,{promoSql:f.sql});
  await f.sql`UPDATE daniel_sales.messages SET status='queued',approved_at=now() WHERE id=${intro.id}`;
  const schoolResult=await dispatch(f.sql,{DANIEL_AGENT_MODE:'preview'},null,{now:new Date(TEST_NOW),promoSql:f.sql,send:async()=>{calls++;throw Error('No sends');}});
  assert.equal(schoolResult.simulated,1);assert.equal(schoolResult.sent,0);assert.equal(calls,0);
  const [delivered]=await f.sql`SELECT body FROM daniel_sales.test_deliveries WHERE message_id=${intro.id}`;
  assert.match(delivered.body,/LINCOLNHIGHSCHOOL25/);
 }finally{await f.close();}
});


test('school season code supports multiple pending orders, repeat paid orders from one purchaser, and idempotent redemption without consuming the code',async()=>{
 const f=await createTestDatabase();try{
  const offer=await promotion.issueSchoolCode(f.sql,{accountId:randomUUID(),contactId:randomUUID(),businessName:'Lincoln High School'});
  const email='school-purchaser@example.test',userId=randomUUID();
  const makeOrder=async key=>(await f.sql`INSERT INTO orders(id,email,user_id,checkout_idempotency_key,discount_code,applied_discount_type,applied_discount_cents) VALUES(${randomUUID()},${email},${userId},${key},${offer.code},'promo',2500) RETURNING *`)[0];
  const a=await makeOrder('school-a'),b=await makeOrder('school-b');
  assert.equal((await payments.claimPaymentDiscount(f.sql,a)).ok,true);
  assert.equal((await payments.claimPaymentDiscount(f.sql,b)).ok,true);
  for(const order of [a,b]){
   await f.sql`UPDATE orders SET status='paid' WHERE id=${order.id}`;
   assert.equal((await payments.completePaymentDiscount(f.sql,order)).ok,true);
   assert.equal((await payments.completePaymentDiscount(f.sql,order)).ok,true);
   assert.equal((await validation.validateDiscountForCheckout({sql:f.sql,code:offer.code,email,userId,now:new Date(TEST_NOW)})).valid,true);
  }
  assert.equal((await f.sql`SELECT count(*)::int AS n FROM outreach_school_redemptions WHERE code=${offer.code}`)[0].n,2);
  const coupon=(await f.sql`SELECT * FROM discount_codes WHERE code=${offer.code}`)[0];
  assert.equal(coupon.single_use,false);assert.equal(coupon.used,false);assert.equal(coupon.order_id,null);
  assert.equal(coupon.max_total_uses,null);assert.equal(coupon.max_uses_per_customer,null);
  assert.equal(new Date(coupon.expires_at).toISOString(),'2027-07-01T04:00:00.000Z');
  const again=await promotion.issueSchoolCode(f.sql,{accountId:offer.account_id,contactId:randomUUID(),businessName:'Renamed School'});
  assert.equal(again.code,offer.code);
  const c=await makeOrder('school-c');await payments.claimPaymentDiscount(f.sql,c);await payments.releasePaymentDiscount(f.sql,c);
  assert.equal((await validation.validateDiscountForCheckout({sql:f.sql,code:offer.code,email,userId,now:new Date(TEST_NOW)})).valid,true);
  const body=businessOfferBody({body:'An entrance banner can help families find the office.'},offer);
  assert.match(body,/all season through June 30, 2027/);assert.match(body,/multiple orders/);assert.doesNotMatch(body,/first banner|sitewide|no expiration/i);
 }finally{await f.close();}
});

test('school discount applies only to banner lines and expires precisely after June 30 Eastern; revocation still wins',async()=>{
 const f=await createTestDatabase();try{
  const offer=await promotion.issueSchoolCode(f.sql,{accountId:randomUUID(),contactId:randomUUID(),businessName:'Season School'});
  const items=[{id:'banner',product_type:'banner',width_in:24,height_in:24,quantity:1,line_total_cents:10000},{id:'display',product_type:'specialty',quantity:1,line_total_cents:10000}];
  const before=await validation.validateDiscountForCheckout({sql:f.sql,code:offer.code,items,now:new Date('2027-07-01T03:59:59.999Z')});
  assert.equal(before.valid,true);assert.equal(before.discount.discountScope,'banner_lines');
  assert.equal(totals.computeTotals(items,.06,{minFloorCents:2000,freeShipping:true},before.discount).applied_discount_cents,2500);
  const order=(await f.sql`INSERT INTO orders(id,email,discount_code,applied_discount_type,applied_discount_cents) VALUES(${randomUUID()},'school@example.test',${offer.code},'promo',2500) RETURNING *`)[0];
  await f.setClock('2027-07-01T03:59:59.999Z');assert.equal((await payments.claimPaymentDiscount(f.sql,order)).ok,true);
  await f.setClock('2027-07-01T04:00:00Z');
  assert.equal((await validation.validateDiscountForCheckout({sql:f.sql,code:offer.code,items,now:new Date('2027-07-01T04:00:00Z')})).valid,false);
  assert.equal((await payments.claimPaymentDiscount(f.sql,order)).ok,false);
  await assert.rejects(promotion.issueSchoolCode(f.sql,{accountId:offer.account_id,contactId:offer.contact_id,businessName:'Season School'}),/season has ended/);
  await f.setClock(TEST_NOW);await f.sql`UPDATE outreach_business_codes SET status='revoked' WHERE code=${offer.code}`;
  assert.equal((await validation.validateDiscountForCheckout({sql:f.sql,code:offer.code,now:new Date(TEST_NOW)})).valid,false);
  assert.equal((await payments.claimPaymentDiscount(f.sql,order)).ok,false);
  await assert.rejects(promotion.issueSchoolCode(f.sql,{accountId:offer.account_id,contactId:offer.contact_id,businessName:'Season School'}));
 }finally{await f.close();}
});

test('school conversion preserves its name/code and historical redemption reference while non-school issuance stays single-use',async()=>{
 const f=await createTestDatabase();try{
  const accountId=randomUUID(),contactId=randomUUID();
  const old=await promotion.issueBusinessCode(f.sql,{accountId,contactId,businessName:'Converted School'});
  const previous=(await f.sql`INSERT INTO orders(id,email,discount_code,applied_discount_type,applied_discount_cents) VALUES(${randomUUID()},'old-school@example.test',${old.code},'promo',2500) RETURNING *`)[0];
  await payments.claimPaymentDiscount(f.sql,previous);
  await f.sql`UPDATE orders SET status='paid' WHERE id=${previous.id}`;
  await payments.completePaymentDiscount(f.sql,previous);
  const school=await promotion.issueSchoolCode(f.sql,{accountId,contactId,businessName:'Converted School'});
  assert.equal(school.code,old.code);assert.equal(school.offer_type,'school');assert.equal(school.redeemed_order_id,previous.id);
  const business=await promotion.issueBusinessCode(f.sql,{accountId:randomUUID(),contactId:randomUUID(),businessName:'Ordinary Business'});
  const coupon=(await f.sql`SELECT * FROM discount_codes WHERE code=${business.code}`)[0];
  assert.equal(coupon.single_use,true);assert.equal(coupon.max_total_uses,1);assert.equal(coupon.campaign,promotion.CAMPAIGN);
  const order=(await f.sql`INSERT INTO orders(id,email,discount_code,applied_discount_type,applied_discount_cents) VALUES(${randomUUID()},'buyer@example.test',${business.code},'promo',2500) RETURNING *`)[0];
  assert.equal((await payments.claimPaymentDiscount(f.sql,order)).ok,true);
  await f.sql`UPDATE orders SET status='paid' WHERE id=${order.id}`;
  assert.equal((await payments.completePaymentDiscount(f.sql,order)).ok,true);
  assert.equal((await validation.validateDiscountForCheckout({sql:f.sql,code:business.code,now:new Date(TEST_NOW)})).valid,false);
  assert.match(businessOfferBody({body:'A business banner.'},business),/first banner/);
 }finally{await f.close();}
});
