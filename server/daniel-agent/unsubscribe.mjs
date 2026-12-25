import { createHmac, timingSafeEqual } from 'node:crypto';

// One-click unsubscribe (Brandon's requirement, Dec 24, 2026): every outreach
// email carries a footer link AND a List-Unsubscribe header with RFC 8058
// one-click POST. The token is an HMAC over the normalized address, so links
// cannot be forged or enumerated. Clicking suppresses the address instantly
// and permanently through the single shared suppression path
// (store.suppress), which also cancels queued messages and pending follow-up
// tasks across every campaign and sequence.

function secret(env) {
  return env.DANIEL_PROMO_SIGNING_SECRET || env.DANIEL_SESSION_SECRET || '';
}
export function normalizeAddress(email) {
  return String(email || '').trim().toLowerCase();
}
export function unsubscribeToken(email, env = process.env) {
  const key = secret(env);
  if (!key) throw Error('Unsubscribe signing secret is not configured');
  return createHmac('sha256', key).update('unsubscribe:' + normalizeAddress(email)).digest('base64url');
}
export function verifyUnsubscribeToken(email, token, env = process.env) {
  try {
    const expected = Buffer.from(unsubscribeToken(email, env));
    const given = Buffer.from(String(token || ''));
    return expected.length === given.length && timingSafeEqual(expected, given);
  } catch { return false; }
}
export function unsubscribeUrl(email, env = process.env) {
  const host = env.DANIEL_ALLOWED_HOST;
  if (!host) throw Error('Unsubscribe host is not configured');
  const e = encodeURIComponent(normalizeAddress(email));
  return `https://${host}/api/daniel/unsubscribe?e=${e}&t=${unsubscribeToken(email, env)}`;
}
export function listUnsubscribeHeaders(email, env = process.env) {
  return {
    'List-Unsubscribe': `<${unsubscribeUrl(email, env)}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}
