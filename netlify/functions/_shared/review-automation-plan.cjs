'use strict';
const { getReviewRequestEligibility } = require('./review-request-email.cjs');
const { getOrderDeliveryEstimate } = require('./delivery/orderEstimate.cjs');
const { etPartsOf } = require('./delivery/timezone.cjs');

const REVIEW_DELAY_MS = 7 * 24 * 60 * 60 * 1000;
const latest = (history, kind) => history
  .filter(row => row.status === 'sent' && (row.email_kind || 'initial') === kind)
  .map(row => new Date(row.sent_at || '').getTime()).filter(Number.isFinite)
  .sort((a, b) => b - a)[0];

function planReviewStep({ order, history = [], coupon = null, now = new Date(), ignoreAttemptId = null }) {
  if (coupon || order.review_customer_completed) return { reason: 'review_completed' };
  const eligibility = getReviewRequestEligibility(order);
  if (!eligibility.eligible) return { reason: eligibility.code.toLowerCase() };
  if (history.some(row => row.status === 'sending' && String(row.id) !== String(ignoreAttemptId))) return { reason: 'sending' };
  if (history.some(row => row.status === 'sent' && row.email_kind === 'final')) return { reason: 'sequence_complete' };
  if (history.some(row => row.status === 'sent' && ['initial', 'followup'].includes(row.email_kind || 'initial')
    && !Number.isFinite(new Date(row.sent_at || '').getTime()))) return { reason: 'history_date_unavailable' };
  const initial = latest(history, 'initial');
  const followup = latest(history, 'followup');
  const at = new Date(now).getTime();
  if (!Number.isFinite(at)) throw new Error('Invalid review automation clock');
  if (followup !== undefined) return at >= followup + REVIEW_DELAY_MS
    ? { action: 'final', customerEmail: eligibility.customerEmail } : { reason: 'not_due' };
  if (initial !== undefined) return at >= initial + REVIEW_DELAY_MS
    ? { action: 'followup', customerEmail: eligibility.customerEmail } : { reason: 'not_due' };
  const deliveryDate = getOrderDeliveryEstimate(order).deliveryDate;
  if (!deliveryDate) return { reason: 'delivery_date_unavailable' };
  const nextDay = new Date(`${deliveryDate}T12:00:00Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  return etPartsOf(new Date(now)).ymd >= nextDay.toISOString().slice(0, 10)
    ? { action: 'initial', customerEmail: eligibility.customerEmail, deliveryDate }
    : { reason: 'not_due' };
}

module.exports = { planReviewStep, REVIEW_DELAY_MS };
