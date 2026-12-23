'use strict';

const {
  LARGE_BANNER_PROMOTION_ENABLED,
  AUTOMATIC_LARGE_BANNER_PROMOTION_ID,
  LARGE_BANNER_RECOVERY_CAMPAIGN,
  LARGE_BANNER_RECOVERY_SCOPE,
  SEPTEMBER_LARGE_BANNER_CODE,
  SMALL_BANNER_DISCOUNT_CODE,
  buildAutomaticLargeBannerDiscount,
  buildSeptemberLargeBannerDiscount,
  buildSmallBannerDiscount,
  isQualifyingLargeBannerLine,
  isQualifyingSmallBannerLine,
  normalizeEligibleCartItemIds,
  positiveInteger,
  validateLargeBannerRecoveryMetadata,
} = require('./recovery-discount-policy.cjs');

function normalizeCode(code) {
  return String(code || '').trim().toUpperCase();
}

function validResult(discount) {
  return { valid: true, discount };
}

function invalidResult(error) {
  return { valid: false, error };
}

function normalizedCartId(value) {
  return String(value || '').trim().toLowerCase() || null;
}

function storedDiscountFromRow(discount, recoveryOffer) {
  const campaign = String(discount.campaign || '').trim() || null;
  const discountScope = campaign === 'louisville-neighbors-25-v1' ? 'banner_lines'
    : String(discount.discount_scope || 'order').trim() || 'order';
  const result = {
    id: discount.id,
    code: String(discount.code).toUpperCase(),
    discountPercentage: Number(discount.discount_percentage || 0) || null,
    discountAmountCents: Number(discount.discount_amount_cents || 0) || null,
    expiresAt: discount.expires_at,
    source: 'discount_codes',
    recoveryOffer,
    recoveryCartId: recoveryOffer ? normalizedCartId(discount.cart_id) : null,
    campaign,
    discountScope,
  };
  if (discountScope === 'order' && discount.max_discount_amount_cents != null) {
    result.maxDiscountAmountCents = positiveInteger(discount.max_discount_amount_cents) || 0;
  }
  if (discountScope === LARGE_BANNER_RECOVERY_SCOPE || campaign === LARGE_BANNER_RECOVERY_CAMPAIGN) {
    result.eligibleCartItemIds = normalizeEligibleCartItemIds(discount.eligible_cart_item_ids);
    result.maxDiscountAmountCents = positiveInteger(discount.max_discount_amount_cents);
    result.activatedAt = discount.activated_at || null;
  }
  return result;
}

async function findTradeShowDiscount(sql, normalizedCode) {
  try {
    const rows = await sql`
      SELECT trade_show_slug, code, discount_percentage
      FROM trade_show_promo_codes
      WHERE UPPER(code) = ${normalizedCode}
        AND is_active = TRUE
      LIMIT 1
    `;
    if (!rows.length) return null;
    return {
      id: `TRADE_SHOW_${rows[0].trade_show_slug}`,
      code: String(rows[0].code).toUpperCase(),
      discountPercentage: Number(rows[0].discount_percentage),
      discountAmountCents: null,
      expiresAt: '2099-12-31T23:59:59Z',
      source: 'trade_show',
      tradeShowSlug: rows[0].trade_show_slug,
    };
  } catch (error) {
    // Deploying application code before the additive migration must not break
    // existing promotions. Undefined-table means the migration is pending.
    if (error?.code === '42P01') return null;
    throw error;
  }
}

async function validateDiscountForCheckout({
  sql,
  code,
  email = null,
  userId = null,
  checkoutKey = null,
  authenticatedUserId = null,
  recoveryCartId = null,
  requireRecoveryEmailMatch = false,
  requireRecoveryCartMatch = false,
  items = null,
  now = new Date(),
}) {
  const normalizedCode = normalizeCode(code);
  const normalizedEmail = email ? String(email).trim().toLowerCase() : null;
  // Admin sessions (server-admin/preview-admin) are not customer UUIDs. Never
  // cast a client-provided identifier to uuid before validating its format.
  const customerUserId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(userId || ''))
    ? userId : null;
  const normalizedRecoveryCartId = normalizedCartId(recoveryCartId);
  if (!normalizedCode) return invalidResult('Discount code is required');
  const reusablePromotion = require('./reusable-promotions.cjs').getReusablePromotion(normalizedCode);
  if (reusablePromotion) return validResult(reusablePromotion);
  if (require('./bof-service.cjs').isBofCode(normalizedCode)) {
    return require('./bof-service.cjs').validate(sql, {code:normalizedCode,items,email,userId,authenticatedUserId,checkoutKey});
  }
  if (!LARGE_BANNER_PROMOTION_ENABLED && [AUTOMATIC_LARGE_BANNER_PROMOTION_ID, SEPTEMBER_LARGE_BANNER_CODE].includes(normalizedCode)) return invalidResult('This large-banner promotion has ended');

  const hasQualifyingLargeBanner = Array.isArray(items)
    && items.some(isQualifyingLargeBannerLine);

  // LARGE_BANNER_25 is the stable internal id for automatic pricing. It is
  // accepted by server retries/canonical quotes, but customers do not need to
  // type it and it is never reserved like a single-use coupon.
  if (normalizedCode === AUTOMATIC_LARGE_BANNER_PROMOTION_ID) {
    if (!hasQualifyingLargeBanner) {
      return invalidResult("Large Banner 25% Off requires at least one 6' × 3' or larger banner");
    }
    return validResult(buildAutomaticLargeBannerDiscount());
  }

  // Keep the original one-week BIG25 campaign behavior for previously sent
  // emails. During its valid window it resolves to the same line eligibility;
  // authoritative order persistence then records LARGE_BANNER_25 as the actual
  // automatic promotion that priced the order.
  if (normalizedCode === SEPTEMBER_LARGE_BANNER_CODE) {
    const promotion = buildSeptemberLargeBannerDiscount(now);
    if (!promotion.valid) {
      return invalidResult(promotion.reason === 'not_started'
        ? 'BIG25 begins September 1, 2026'
        : 'BIG25 expired after September 8, 2026');
    }
    if (!hasQualifyingLargeBanner) {
      return invalidResult("BIG25 requires at least one 6' × 3' or larger banner");
    }
    return validResult(promotion.discount);
  }

  if (normalizedCode === 'NEW20' || normalizedCode === 'POSTCARD25') {
    // A customer may have applied NEW20 before adding a qualifying banner.
    // Resolve that stale state to the automatic 25% offer instead of stacking
    // discounts or failing the provider checkout after the cart is repriced.
    if (normalizedCode === 'NEW20' && LARGE_BANNER_PROMOTION_ENABLED && hasQualifyingLargeBanner) {
      return validResult(buildAutomaticLargeBannerDiscount());
    }

    if (customerUserId || normalizedEmail) {
      const priorOrders = await sql`
        SELECT id FROM orders
        WHERE (
          (${customerUserId}::uuid IS NOT NULL AND user_id = ${customerUserId}::uuid)
          OR (${normalizedEmail}::text IS NOT NULL AND LOWER(BTRIM(email)) = ${normalizedEmail})
        )
          AND COALESCE(is_test_order, FALSE) = FALSE
          AND (
            status IN ('paid', 'in_production', 'shipped', 'delivered', 'fulfilled', 'refunded')
            OR NULLIF(to_jsonb(orders)->>'paypal_capture_id', '') IS NOT NULL
            OR (status = 'pending' AND payment_reconciliation_status IN ('complete', 'completed'))
          )
          AND (${checkoutKey || null}::text IS NULL OR checkout_idempotency_key IS DISTINCT FROM ${checkoutKey || null})
        LIMIT 1
      `;
      if (priorOrders.length) {
        return invalidResult('The first-order offer is not available for this customer.');
      }
    }
    return validResult({
      id: `${normalizedCode}_PROMO`,
      code: normalizedCode,
      discountPercentage: normalizedCode === 'POSTCARD25' ? 25 : 20,
      discountAmountCents: null,
      expiresAt: '2099-12-31T23:59:59Z',
      source: 'new_customer',
    });
  }

  if (normalizedCode === SMALL_BANNER_DISCOUNT_CODE) {
    // 20OFF always resolves to its own (small-banner-scoped) metadata, even
    // when a qualifying 6' × 3'+ banner is also in the cart. Authoritative
    // totals independently compute the automatic 25% large-banner discount
    // from the cart contents and pick whichever is larger (see
    // checkoutTotals.cjs / discount-resolver.ts resolveBestDiscount). This
    // lets 20OFF stay "remembered" on the cart so it applies again if the
    // customer later switches back to a smaller banner, instead of being
    // permanently replaced by LARGE_BANNER_25 metadata.
    const hasQualifyingSmallBanner = Array.isArray(items)
      && items.some(isQualifyingSmallBannerLine);
    if (!hasQualifyingSmallBanner && !hasQualifyingLargeBanner) {
      return invalidResult('20OFF requires a banner in your order');
    }
    return validResult(buildSmallBannerDiscount());
  }

  if (normalizedCode === 'CUSTOM60') return invalidResult('Invalid discount code');

  const tradeShowDiscount = await findTradeShowDiscount(sql, normalizedCode);
  if (tradeShowDiscount) return validResult(tradeShowDiscount);

  const rows = await sql`
    SELECT id, code, discount_percentage, discount_amount_cents, used, expires_at,
           single_use, used_by_user_id, used_by_email,
           max_uses_per_customer, max_total_uses, email, cart_id, order_id, campaign,
           COALESCE(to_jsonb(discount_codes)->>'discount_scope', 'order') AS discount_scope,
           to_jsonb(discount_codes)->'eligible_cart_item_ids' AS eligible_cart_item_ids,
           to_jsonb(discount_codes)->>'max_discount_amount_cents' AS max_discount_amount_cents,
           to_jsonb(discount_codes)->>'activated_at' AS activated_at,
           (
             SELECT recovery_status
               FROM abandoned_carts AS recovery_cart
              WHERE recovery_cart.id = discount_codes.cart_id
              LIMIT 1
           ) AS recovery_cart_status,
           EXISTS (
             SELECT 1
               FROM orders reserved_order
              WHERE reserved_order.id = discount_codes.order_id
                AND ${checkoutKey || null}::text IS NOT NULL
                AND reserved_order.checkout_idempotency_key = ${checkoutKey || null}
           ) AS owned_by_checkout
    FROM discount_codes
    WHERE UPPER(code) = ${normalizedCode}
    LIMIT 1
  `;
  if (!rows.length) return invalidResult('Invalid discount code');

  const discount = rows[0];
  const outreach = require('./outreach-business-promotion.cjs');
  if (discount.campaign === outreach.SCHOOL_CAMPAIGN) {
    if (!await outreach.validateSchoolCode(sql,discount,now)) return invalidResult('This school code is unavailable or has expired');
    return validResult(storedDiscountFromRow(discount,false));
  }
  if (discount.campaign === outreach.CAMPAIGN
      && !await outreach.validateIssuedBusinessCode(sql, discount)) {
    return invalidResult('This business code has not been issued or is no longer available');
  }
  if (!LARGE_BANNER_PROMOTION_ENABLED && discount.campaign === LARGE_BANNER_RECOVERY_CAMPAIGN) return invalidResult('This large-banner promotion has ended');
  // READ25 codes are first-order-only, email-bound, and never stack with NEW20/SAVE20.
  if (discount.campaign === 'blog-reader-25-2026') {
    if (!normalizedEmail) return invalidResult('Enter the email address that received your 25% code');
    const previous = await sql`
      SELECT id FROM orders
      WHERE (
        (${customerUserId}::uuid IS NOT NULL AND user_id = ${customerUserId}::uuid)
        OR LOWER(BTRIM(email)) = ${normalizedEmail}
      )
        AND COALESCE(is_test_order, FALSE) = FALSE
        AND (
          status IN ('paid', 'in_production', 'shipped', 'delivered', 'fulfilled', 'refunded')
          OR NULLIF(to_jsonb(orders)->>'paypal_capture_id', '') IS NOT NULL
          OR (status = 'pending' AND payment_reconciliation_status IN ('complete', 'completed'))
        )
        AND (${checkoutKey || null}::text IS NULL OR checkout_idempotency_key IS DISTINCT FROM ${checkoutKey || null})
      LIMIT 1
    `;
    if (previous.length) return invalidResult('This 25% offer is for first orders only');
  }
  const boundEmail = discount.email ? String(discount.email).trim().toLowerCase() : null;
  const recoveryOffer = Boolean(discount.cart_id);
  const discountRecoveryCartId = normalizedCartId(discount.cart_id);
  if (requireRecoveryEmailMatch && recoveryOffer
      && (!boundEmail || !normalizedEmail || boundEmail !== normalizedEmail)) {
    return invalidResult('This cart-recovery discount was issued to a different email address');
  }
  // Email binding applies even to the opaque checkout that already owns a
  // reservation. Otherwise an account switch could retain another recipient's
  // recovery offer merely by retrying the same checkout key.
  if (boundEmail && normalizedEmail && boundEmail !== normalizedEmail) {
    return invalidResult('This discount code was issued to a different email address');
  }
  if (recoveryOffer && normalizedRecoveryCartId && discountRecoveryCartId !== normalizedRecoveryCartId) {
    return invalidResult('This cart-recovery discount was issued for a different cart');
  }
  if (requireRecoveryCartMatch && recoveryOffer
      && (!normalizedRecoveryCartId || discountRecoveryCartId !== normalizedRecoveryCartId)) {
    return invalidResult('This cart-recovery discount was issued for a different cart');
  }

  const storedDiscount = storedDiscountFromRow(discount, recoveryOffer);
  if (storedDiscount.campaign === LARGE_BANNER_RECOVERY_CAMPAIGN) {
    if (!storedDiscount.expiresAt || new Date(storedDiscount.expiresAt).getTime() <= Date.now()) {
      return invalidResult('This discount code has expired');
    }
    const metadata = validateLargeBannerRecoveryMetadata(storedDiscount);
    if (!metadata.valid) {
      return invalidResult('This cart-recovery discount is not available');
    }
  }
  // A provider reservation is taken immediately before confirmation. The
  // same opaque checkout key must be able to retry that exact pending order
  // (including after a decline or recovery transition) without presenting the
  // code as stolen. Email binding above still applies, and no other checkout
  // receives this exception.
  if (discount.owned_by_checkout === true || discount.owned_by_checkout === 'true') {
    return validResult(storedDiscount);
  }
  if (recoveryOffer && !['active', 'abandoned'].includes(String(discount.recovery_cart_status || ''))) {
    return invalidResult('This cart-recovery discount is no longer active');
  }
  if (discount.expires_at && new Date(discount.expires_at) < new Date(now)) {
    return invalidResult('This discount code has expired');
  }
  if (discount.used) return invalidResult('This code has already been used');

  const usedEmails = Array.isArray(discount.used_by_email)
    ? discount.used_by_email.map((value) => String(value).toLowerCase())
    : [];
  const perCustomerLimit = discount.max_uses_per_customer == null
    ? null
    : Number(discount.max_uses_per_customer);
  if (normalizedEmail && perCustomerLimit !== null) {
    const customerUses = usedEmails.filter((value) => value === normalizedEmail).length;
    if (customerUses >= perCustomerLimit) return invalidResult('This code has already been used');
  }

  if (userId && discount.used_by_user_id) {
    const usedUserIds = Array.isArray(discount.used_by_user_id)
      ? discount.used_by_user_id
      : [discount.used_by_user_id];
    if (usedUserIds.map(String).includes(String(userId))) {
      return invalidResult('This code has already been used');
    }
  }

  if (discount.max_total_uses != null && usedEmails.length >= Number(discount.max_total_uses)) {
    return invalidResult(Number(discount.max_total_uses) === 1
      ? 'This code has already been used'
      : 'This discount code has reached its maximum number of uses');
  }

  return validResult(storedDiscount);
}

module.exports = {
  normalizeCode,
  normalizedCartId,
  storedDiscountFromRow,
  validateDiscountForCheckout,
};
