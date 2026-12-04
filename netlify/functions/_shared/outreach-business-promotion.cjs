'use strict';
const CAMPAIGN = 'daniel-business-25-v1';
const offerText = code => `Your code: ${code} — 25% off your first banner.`;

async function issueBusinessCode(sql, { accountId, contactId, businessName }) {
  const [offer] = await sql`SELECT * FROM issue_outreach_business_code(${accountId}::uuid,${contactId}::uuid,${businessName})`;
  if (!offer || offer.status !== 'issued' || !/^[A-Z0-9]+$/.test(offer.code)) {
    throw Error('Business offer is unavailable');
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
       SET redeemed_order_id=${order.id}::uuid, redeemed_at=coalesce(redeemed_at,now()), status='redeemed'
     WHERE code=${String(order.discount_code).trim().toUpperCase()}
       AND (redeemed_order_id IS NULL OR redeemed_order_id=${order.id}::uuid)
       AND status IN ('issued','redeemed')
    RETURNING id
  `;
  if (!rows.length) throw Error('Business offer redemption conflict');
}
module.exports = { CAMPAIGN, offerText, issueBusinessCode, validateIssuedBusinessCode, recordBusinessRedemption };
