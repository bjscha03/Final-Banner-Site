'use strict';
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
