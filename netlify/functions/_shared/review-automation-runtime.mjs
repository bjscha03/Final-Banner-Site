import { createHmac, timingSafeEqual } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { Resend } from 'resend';
import automation from './review-automation.cjs';
import reviews from './review-request-handler.cjs';
import auth from './server-auth.cjs';
import timezone from './delivery/timezone.cjs';

export const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
export const validId = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));
export const production = context => context?.deploy?.context === 'production';
export function admin(request) {
  return auth.requireAdmin({ httpMethod: request.method, headers: Object.fromEntries(request.headers) });
}
export function scheduledDay(now = new Date()) {
  const et = timezone.etPartsOf(now);
  return et.hour === 9 ? et.ymd : null;
}
function workerSignature(id, env = process.env) {
  const secret = env.INTERNAL_JOB_SECRET || env.AUTH_SESSION_SECRET || env.CLOUDINARY_API_SECRET;
  if (!secret) throw new Error('Review worker authentication is not configured');
  return createHmac('sha256', secret).update(`review-automation:${id}`).digest('hex');
}
export function authorizedWorker(request, id, env = process.env) {
  if (!validId(id)) return false;
  try {
    const expected = Buffer.from(workerSignature(id, env));
    const received = Buffer.from(request.headers.get('x-review-worker-token') || '');
    return expected.length === received.length && timingSafeEqual(expected, received);
  } catch { return false; }
}
export async function dispatchReviewRun(run, context, { fetchImpl = fetch, env = process.env } = {}) {
  if (run.status === 'completed') return;
  const { id } = context?.deploy || {};
  const { name } = context?.site || {};
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (!label.test(id || '') || !label.test(name || '')) throw new Error('Review worker deploy origin is unavailable');
  const response = await fetchImpl(`https://${id}--${name}.netlify.app/.netlify/functions/review-automation-background`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { 'content-type': 'application/json', 'x-review-worker-token': workerSignature(run.id, env) },
    body: JSON.stringify({ runId: run.id }),
  });
  if (response.status !== 202) throw new Error(`Review worker dispatch returned ${response.status}`);
}
export async function services() {
  const url = reviews.getDbUrl();
  if (!url) throw new Error('Review database is not configured');
  const sql = neon(url);
  await automation.ensureAutomationSchema(sql);
  return automation.createAutomationData(sql);
}
export async function startReviewRun({ data, context, trigger, requestedBy = null, scheduledDate = null, dispatch = dispatchReviewRun }) {
  const dryRun = !production(context);
  if (!dryRun && !process.env.RESEND_API_KEY) throw new Error('Review email delivery is not configured');
  const run = await data.start({ trigger, requestedBy, scheduledDate, dryRun });
  await dispatch(run, context);
  return data.summary(run.id);
}
export function emailServices(env = process.env) {
  const resend = new Resend(env.RESEND_API_KEY);
  const raw = env.EMAIL_FROM || env.FROM_EMAIL || 'orders@bannersonthefly.com';
  return {
    emailConfig: { from: raw.includes('<') ? raw : `Banners on the Fly <${raw}>`, replyTo: env.EMAIL_REPLY_TO || 'support@bannersonthefly.com' },
    sendEmail: async (payload, options) => {
      // Serial sends below Resend's default request rate, one provider attempt
      // per order/run. Its exact persisted payload/idempotency key is reused.
      await new Promise(resolve => setTimeout(resolve, 650));
      return reviews.sendReviewEmailWithRetry(resend, payload, 1, { ...options, signal: AbortSignal.timeout(15_000) });
    },
  };
}
export { automation };
