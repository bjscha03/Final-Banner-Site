import {businessOfferBody, promotionDatabase} from './business-offer.mjs';

// No issuance or rewrites. The live checkout row must still be the single-use
// coupon bound to this exact manual review.
export async function holidayOfferValid(item, env, promoSql) {
  const offer=item.ai_metadata?.outreach_offer;
  if (!offer || offer.offer_type!=='business' || offer.status!=='issued' ||
      businessOfferBody(item,offer)!==item.body) return false;
  const checkout=promoSql || promotionDatabase(env);
  const [row]=await checkout`
    SELECT b.id FROM public.outreach_business_codes b
    JOIN public.discount_codes d ON d.code=b.code
    WHERE b.id=${offer.id} AND b.account_id=${offer.account_id}
      AND b.contact_id=${item.contact_id} AND b.code=${offer.code}
      AND b.business_name=${offer.business_name} AND b.offer_type='business'
      AND b.status='issued' AND b.redeemed_at IS NULL AND b.redeemed_order_id IS NULL
      AND d.campaign='daniel-business-25-v1' AND d.discount_scope='order'
      AND d.discount_percentage=25 AND d.single_use AND d.max_total_uses=1
      AND d.max_uses_per_customer=1 AND NOT d.used AND d.status='unused'
      AND d.order_id IS NULL AND d.expires_at>now()`;
  return !!row;
}

export async function holidayCandidate(sql,owner) {
  return sql`SELECT m.* FROM daniel_sales.holiday_2026_due d
    JOIN daniel_sales.messages m ON m.id=d.message_id
    WHERE d.active_owner=${owner} AND d.status='holiday_scheduled'
    ORDER BY d.ordinal LIMIT 1`;
}

export async function holidayFinalCheck(sql,owner,m,recipient) {
  return sql`SELECT d.message_id FROM daniel_sales.holiday_2026_due d
    JOIN daniel_sales.messages live ON live.id=d.message_id
    WHERE d.active_owner=${owner} AND d.message_id=${m.id} AND d.status='sending'
      AND d.email=${recipient} AND d.contact_id=${m.contact_id}
      AND live.subject=${m.subject} AND live.body=${m.body}
      AND live.ai_metadata->'outreach_offer'=${JSON.stringify(m.ai_metadata.outreach_offer)}::jsonb
      AND live.rfc_message_id=${m.rfc_message_id}`;
}
