'use strict';
const SCHOOL_CAMPAIGN = 'daniel-schools-25-2027';
const SCHOOL_EXPIRES_AT = '2027-07-01T04:00:00Z';
const schoolOfferText = code => `Your school code: ${code} — 25% off banner orders for your school, all season through June 30, 2027 (Eastern Time). Use the same code on multiple orders.`;
const CAMPAIGN = 'daniel-business-25-v1';
const offerText = code => `Your code: ${code} — 25% off your first banner.`;

async function issueBusinessCode(sql, { accountId, contactId, businessName }) {
  const [offer] = await sql`SELECT * FROM issue_outreach_business_code(${accountId}::uuid,${contactId}::uuid,${businessName})`;
  if (!offer || offer.status !== 'issued' || !/^[A-Z0-9]+$/.test(offer.code)) {
    throw Object.assign(Error('Business offer is unavailable'),{code:'BUSINESS_OFFER_UNAVAILABLE'});
  }
  return offer;
}

async function validateIssuedBusinessCode(sql, discount) {
  const [offer] = await sql`SELECT code, status FROM outreach_business_codes WHERE code=${discount.code}`;
  return offer?.status === 'issued' && Number(discount.discount_percentage) === 25
    && discount.discount_scope === 'order';
}

async function recordBusinessRedemption(sql, order) {
  const rows = await sql`
    UPDATE outreach_business_codes
       SET redeemed_order_id=${order.id}::uuid, redeemed_at=coalesce(redeemed_at,now()),
           status=CASE WHEN status='revoked' THEN 'revoked' ELSE 'redeemed' END
     WHERE code=${String(order.discount_code).trim().toUpperCase()}
       AND (redeemed_order_id IS NULL OR redeemed_order_id=${order.id}::uuid)
       AND EXISTS (SELECT 1 FROM discount_codes dc WHERE dc.code=outreach_business_codes.code
         AND dc.order_id=${order.id}::uuid AND dc.used=TRUE)
    RETURNING id
  `;
  if (!rows.length) throw Error('Business offer redemption conflict');
}
async function claimBusinessCode(sql,order,code) {
  const rows=await sql`
    WITH target AS MATERIALIZED (
      SELECT id FROM orders WHERE id=${order.id}::uuid AND status='pending' FOR UPDATE
    ), offer AS MATERIALIZED (
      SELECT id,code FROM outreach_business_codes WHERE code=${code} AND status='issued'
        AND redeemed_order_id IS NULL AND EXISTS(SELECT 1 FROM target) FOR UPDATE
    ), reserved AS (
      UPDATE discount_codes dc SET used=TRUE,used_at=coalesce(dc.used_at,now()),order_id=${order.id}::uuid,updated_at=now()
      FROM offer WHERE dc.code=offer.code AND dc.campaign=${CAMPAIGN}
        AND dc.discount_percentage=25 AND dc.discount_scope='order'
        AND (dc.expires_at IS NULL OR dc.expires_at>=now())
        AND (dc.order_id=${order.id}::uuid OR (coalesce(dc.used,FALSE)=FALSE AND dc.order_id IS NULL))
      RETURNING dc.id
    )
    UPDATE orders SET payment_reconciliation_status='discount_reserved',updated_at=now()
    WHERE id IN (SELECT id FROM target) AND EXISTS(SELECT 1 FROM reserved) RETURNING id
  `;
  return rows.length>0;
}
module.exports = { CAMPAIGN, offerText, issueBusinessCode, validateIssuedBusinessCode, recordBusinessRedemption, claimBusinessCode };


async function issueSchoolCode(sql, {accountId, contactId, businessName}) {
  const [offer] = await sql`SELECT * FROM issue_outreach_school_code(${accountId}::uuid,${contactId}::uuid,${businessName})`;
  if (!offer || offer.status !== 'issued' || offer.offer_type !== 'school' || !/^[A-Z0-9]+$/.test(offer.code)) {
    throw Object.assign(Error('School offer is unavailable'), {code:'BUSINESS_OFFER_UNAVAILABLE'});
  }
  return offer;
}
async function validateSchoolCode(sql, discount, now) {
  const [offer] = await sql`SELECT code,status,offer_type,expires_at FROM outreach_business_codes WHERE code=${discount.code}`;
  return offer?.status === 'issued' && offer.offer_type === 'school'
    && new Date(offer.expires_at).getTime() === Date.parse(SCHOOL_EXPIRES_AT)
    && new Date(now).getTime() < Date.parse(SCHOOL_EXPIRES_AT)
    && new Date(discount.expires_at).getTime() === Date.parse(SCHOOL_EXPIRES_AT)
    && Number(discount.discount_percentage) === 25 && discount.discount_scope === 'banner_lines'
    && discount.single_use === false && discount.max_total_uses == null && discount.max_uses_per_customer == null;
}
async function claimSchoolCode(sql, order, code) {
  const rows = await sql`
    WITH target AS MATERIALIZED (
      SELECT id FROM orders WHERE id=${order.id}::uuid AND status='pending' FOR UPDATE
    ), coupon AS MATERIALIZED (
      SELECT dc.code FROM discount_codes dc JOIN outreach_business_codes ob ON ob.code=dc.code
      WHERE dc.code=${code} AND dc.campaign=${SCHOOL_CAMPAIGN} AND dc.discount_percentage=25
        AND dc.discount_scope='banner_lines' AND dc.single_use=false
        AND dc.max_total_uses IS NULL AND dc.max_uses_per_customer IS NULL
        AND dc.expires_at=${SCHOOL_EXPIRES_AT}::timestamptz AND dc.expires_at>now()
        AND ob.offer_type='school' AND ob.status='issued' AND ob.expires_at=dc.expires_at
      FOR UPDATE OF dc,ob
    ) UPDATE orders SET payment_reconciliation_status='discount_reserved',updated_at=now()
      WHERE id IN (SELECT id FROM target) AND EXISTS(SELECT 1 FROM coupon) RETURNING id
  `;
  return rows.length>0;
}
async function recordSchoolRedemption(sql, order, code) {
  const rows = await sql`
    INSERT INTO outreach_school_redemptions(order_id,code)
    SELECT o.id,ob.code FROM orders o JOIN outreach_business_codes ob ON ob.code=UPPER(BTRIM(o.discount_code))
      JOIN discount_codes dc ON dc.code=ob.code
    WHERE o.id=${order.id}::uuid AND ob.code=${code} AND ob.offer_type='school'
      AND dc.campaign=${SCHOOL_CAMPAIGN}
      AND o.status IN ('paid','in_production','shipped','delivered','fulfilled','refunded')
    ON CONFLICT(order_id) DO UPDATE SET code=outreach_school_redemptions.code
      WHERE outreach_school_redemptions.code=excluded.code
    RETURNING order_id
  `;
  return rows.length>0;
}
Object.assign(module.exports,{SCHOOL_CAMPAIGN,SCHOOL_EXPIRES_AT,schoolOfferText,issueSchoolCode,validateSchoolCode,claimSchoolCode,recordSchoolRedemption});
