'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const { planReviewStep, REVIEW_DELAY_MS } = require('../_shared/review-automation-plan.cjs');
const { ensureAutomationSchema, createAutomationData, runReviewAutomation } = require('../_shared/review-automation.cjs');
const { sendReviewEmailWithRetry } = require('../_shared/review-request-handler.cjs');
const NOW = '2026-12-07T14:00:00Z';
const paid = { status: 'paid', email: 'buyer@example.com', created_at: '2026-11-30T15:00:00Z' };
const sent = (email_kind, sent_at) => ({ id: randomUUID(), email_kind, status: 'sent', sent_at });
const plan = (extra = {}) => planReviewStep({ order: paid, now: NOW, ...extra });

test('initial is due at ET midnight delivery + 1, not at UTC midnight; old backlog is included', () => {
  assert.equal(plan({ now: '2026-12-03T04:59:59Z' }).reason, 'not_due');
  assert.equal(plan({ now: '2026-12-03T05:00:00Z' }).action, 'initial');
  assert.equal(plan({ now: '2027-01-20T14:00:00Z' }).action, 'initial');
  assert.equal(plan({ order: { ...paid, created_at: null } }).reason, 'delivery_date_unavailable');
});

test('follow-up and final each wait exactly seven elapsed days and only propose one step', () => {
  for (const [previous, next] of [['initial', 'followup'], ['followup', 'final']]) {
    const history = [sent(previous, '2026-11-30T14:00:00Z')];
    assert.equal(plan({ history, now: '2026-12-07T13:59:59Z' }).reason, 'not_due');
    assert.equal(plan({ history }).action, next);
    assert.equal(plan({ history: [sent(previous, '2026-10-01T14:00:00Z')] }).action, next);
  }
  // DST does not shorten the seven-day interval for follow-ups.
  assert.equal(plan({ history: [sent('initial', '2026-03-01T14:00:00Z')], now: '2026-03-08T13:00:00Z' }).reason, 'not_due');
  assert.equal(REVIEW_DELAY_MS, 604800000);
});

test('completion, any reward, sending locks, final history and eligibility stop the sequence', () => {
  assert.equal(plan({ coupon: { sent_at: null } }).reason, 'review_completed');
  assert.equal(plan({ order: { ...paid, review_customer_completed: true } }).reason, 'review_completed');
  assert.equal(plan({ history: [{ id: 1, status: 'sending', email_kind: 'initial' }] }).reason, 'sending');
  assert.equal(plan({ history: [sent('final', NOW)] }).reason, 'sequence_complete');
  assert.equal(plan({ history: [sent('initial', null)] }).reason, 'history_date_unavailable');
  for (const fields of [{ is_test_order: true }, { partial_refund_cents: 1 }, { status: 'pending' }, { status: 'refunded' }, { email: 'bad' }]) {
    assert.equal(plan({ order: { ...paid, ...fields } }).action, undefined);
  }
  assert.equal(plan({ order: { ...paid, status: 'pending', payment_method: 'paypal', paypal_capture_id: 'captured', payment_reconciliation_status: 'complete' } }).action, 'initial');
});

test('mixed shipments wait for the last displayed estimate and existing history does not need a delivery date', () => {
  // Hit-service banners arrive before specialty products on this order.
  const order = { ...paid, same_day_hit_service: true, items: [{ product_type: 'specialty' }, { product_type: 'banner' }] };
  assert.equal(plan({ order, now: '2026-12-02T14:00:00Z' }).reason, 'not_due');
  assert.equal(plan({ order, now: '2026-12-03T14:00:00Z' }).action, 'initial');
  assert.equal(plan({ order: { ...paid, created_at: null }, history: [sent('initial', '2026-11-20T14:00:00Z')] }).action, 'followup');
});

let db, sql, data;
test.before(async () => {
  db = new PGlite();
  sql = async (strings, ...values) => (await db.query(strings.reduce((text, part, i) => text + (i ? `$${i}` : '') + part, ''), values)).rows;
  await db.exec(`
    CREATE TABLE profiles (id uuid primary key, email text, full_name text);
    CREATE TABLE orders (id uuid primary key, user_id uuid, email text, customer_name text, created_at timestamptz,
      status text, payment_method text, paypal_capture_id text, payment_reconciliation_status text,
      partial_refund_cents integer default 0, is_test_order boolean default false,
      same_day_hit_service boolean default false, saturday_delivery boolean default false);
    CREATE TABLE order_items (id uuid default gen_random_uuid(), order_id uuid, product_type text, design_service_enabled boolean);
    CREATE TABLE discount_codes (code text primary key, discount_percentage integer, email text, single_use boolean, used boolean,
      max_uses_per_customer integer, max_total_uses integer, campaign text, expires_at timestamptz,
      order_id uuid, used_by_user_id uuid, used_by_email text[]);
    CREATE TABLE email_events (type text, to_email text, order_id uuid, status text, provider_msg_id text, error_message text, created_at timestamptz);
  `);
  await ensureAutomationSchema(sql);
  await db.exec(readFileSync(new URL('../../../migrations/050_review_email_automation.sql', `file://${__filename}`), 'utf8'));
  data = createAutomationData(sql);
});
test.after(async () => db.close());
test.beforeEach(async () => db.exec('TRUNCATE review_automation_runs, review_automation_items, review_request_history, review_coupon_rewards, discount_codes, orders, order_items, email_events, profiles CASCADE'));
async function addOrder(email = 'buyer@example.com', userId = null) {
  const id = randomUUID();
  await sql`INSERT INTO orders (id, user_id, email, status, payment_method, created_at)
    VALUES (${id}, ${userId}, ${email}, 'paid', 'stripe', '2026-11-01T15:00:00Z')`;
  return id;
}
async function history(id, kind, at = '2026-11-27T14:00:00Z', status = 'sent') {
  await sql`INSERT INTO review_request_history (order_id, customer_email, email_kind, status, sent_at)
    VALUES (${id}, 'buyer@example.com', ${kind}, ${status}, ${status === 'sent' ? at : null})`;
}
async function start(dryRun = false) {
  const run = await data.start({ trigger: 'admin', dryRun });
  await sql`UPDATE review_automation_runs SET started_at = ${NOW} WHERE id = ${run.id}`;
  return run.id;
}
const execute = (runId, overrides = {}) => runReviewAutomation({ data, runId,
  emailConfig: { from: 'orders@example.com', replyTo: 'support@example.com' },
  sendEmail: async () => ({ data: { id: randomUUID() } }), ...overrides });

test('first run drains initial/followup/final backlog once, with automation audit and no separate coupon action', async () => {
  const initial = await addOrder('initial@example.com');
  const followup = await addOrder('followup@example.com'); await history(followup, 'initial');
  const final = await addOrder('final@example.com'); await history(final, 'initial', '2026-11-01T14:00:00Z'); await history(final, 'followup');
  let calls = 0;
  const runId = await start();
  const result = await execute(runId, { sendEmail: async () => { calls++; return { data: { id: randomUUID() } }; } });
  assert.equal(result.summary.status, 'completed');
  assert.equal(result.summary.ordersScanned, 3);
  assert.deepEqual(result.summary.sent, { initial: 1, followup: 1, final: 1 });
  const rows = await sql`SELECT * FROM review_request_history WHERE automation_run_id = ${runId}`;
  assert.equal(rows.length, 3); assert.ok(rows.every(row => row.admin_identifier === 'automation' && row.status === 'sent'));
  assert.equal((await sql`SELECT * FROM review_request_history WHERE email_kind = 'coupon'`).length, 0);
  assert.equal((await sql`SELECT * FROM review_coupon_rewards`).length, 1); // existing final's included 30% code
  await execute(runId, { sendEmail: async () => assert.fail('completed run must not send') });
  assert.equal(calls, 3);
  const again = await execute(await start(), { sendEmail: async () => assert.fail('no step is due twice') });
  assert.equal(again.summary.skipped, 3);
});

test('one message per normalized email or signed-in customer, including backlog across multiple orders', async () => {
  await addOrder('BUYER@example.com'); await addOrder(' buyer@example.com ');
  const account = randomUUID(); await addOrder('first@example.com', account); await addOrder('changed@example.com', account);
  const result = await execute(await start());
  assert.equal(result.summary.sent.initial, 2);
  assert.equal(result.summary.skippedReasons.customer_already_selected, 2);
});

test('preview scans and deduplicates without creating history, rewards or provider calls', async () => {
  await addOrder();
  const result = await execute(await start(true), { sendEmail: async () => assert.fail('preview must not send') });
  assert.equal(result.summary.wouldSend.initial, 1);
  assert.equal(result.summary.sent.initial, 0);
  assert.equal((await sql`SELECT * FROM review_request_history`).length, 0);
  assert.equal((await sql`SELECT * FROM review_coupon_rewards`).length, 0);
});

test('existing sending attempts are never expired, resumed or resent by automation', async () => {
  const id = await addOrder(); await history(id, 'initial', null, 'sending');
  await sql`UPDATE review_request_history SET requested_at = NOW() - INTERVAL '3 days'`;
  const result = await execute(await start(), { sendEmail: async () => assert.fail('still sending') });
  assert.equal(result.summary.skippedReasons.sending, 1);
  assert.equal((await sql`SELECT status FROM review_request_history`)[0].status, 'sending');
});

test('definite provider rejection records failed/reason, consumes the customer for this run, and can retry next run', async () => {
  await addOrder(); await addOrder(); let calls = 0;
  const result = await execute(await start(), { sendEmail: async () => { calls++; throw Object.assign(new Error('Rejected address'), { statusCode: 422 }); } });
  assert.equal(calls, 1); assert.equal(result.summary.failed, 1); assert.equal(result.summary.skipped, 1);
  const [attempt] = await sql`SELECT * FROM review_request_history`;
  assert.equal(attempt.status, 'failed'); assert.equal(attempt.failure_reason, 'Rejected address');
  const retry = await execute(await start()); assert.equal(retry.summary.sent.initial, 1);
});

test('uncertain provider outcome keeps its sending lock and reason; later runs never resend it', async () => {
  await addOrder();
  const result = await execute(await start(), { sendEmail: async () => { throw new Error('Connection timed out'); } });
  assert.equal(result.summary.unconfirmed, 1);
  const [attempt] = await sql`SELECT * FROM review_request_history`;
  assert.equal(attempt.status, 'sending'); assert.equal(attempt.failure_reason, 'Connection timed out');
  const retry = await execute(await start(), { sendEmail: async () => assert.fail('uncertain send') });
  assert.equal(retry.summary.skippedReasons.sending, 1);
});

test('the installed SDK name-only rejection is audited as failed, not left sending', async () => {
  await addOrder();
  const resend = { emails: { send: async () => ({ error: { name: 'validation_error', message: 'Invalid recipient' } }) } };
  const result = await execute(await start(), { sendEmail: (payload, options) => sendReviewEmailWithRetry(resend, payload, 1, options) });
  assert.equal(result.summary.failed, 1);
  assert.equal((await sql`SELECT status FROM review_request_history`)[0].status, 'failed');
});

test('overlapping triggers share one active run; overlapping workers cannot send twice', async () => {
  await addOrder();
  const runId = await start();
  assert.equal((await data.start({ trigger: 'scheduled', dryRun: false, scheduledDate: '2026-12-07' })).id, runId);
  let calls = 0;
  await Promise.all([execute(runId, { sendEmail: async () => { calls++; return { data: { id: randomUUID() } }; } }),
    execute(runId, { sendEmail: async () => { calls++; return { data: { id: randomUUID() } }; } })]);
  assert.equal(calls, 1);
});

test('continuations finish the same run without repeating a customer or dropping backlog rows', async () => {
  await addOrder(); await addOrder('other@example.com');
  const runId = await start();
  let ticks = 0;
  const first = await execute(runId, { clock: () => ticks++ * 100, budgetMs: 250 });
  assert.equal(first.continueRun, true);
  const second = await execute(runId);
  assert.equal(second.summary.status, 'completed'); assert.equal(second.summary.sent.initial, 2);
});

test('an interrupted worker reconciles a sent receipt without sending again', async () => {
  const id = await addOrder(); const runId = await start();
  await data.claimOrder(runId, id, { action: 'initial', customerEmail: 'buyer@example.com' });
  await sql`INSERT INTO review_request_history (order_id, customer_email, email_kind, status, sent_at, automation_run_id)
    VALUES (${id}, 'buyer@example.com', 'initial', 'sent', ${NOW}, ${runId})`;
  const result = await execute(runId, { sendEmail: async () => assert.fail('receipt already exists') });
  assert.equal(result.summary.sent.initial, 1); assert.equal(result.summary.status, 'completed');
});

test('provider acceptance with a failed history update stays locked and visible for verification', async () => {
  await addOrder(); const runId = await start();
  const original = data.review.completeAttempt;
  data.review.completeAttempt = async () => { throw new Error('Database interrupted'); };
  try {
    const result = await execute(runId);
    assert.equal(result.summary.unconfirmed, 1);
    const [attempt] = await sql`SELECT * FROM review_request_history`;
    assert.equal(attempt.status, 'sending'); assert.match(attempt.failure_reason, /Provider accepted/);
  } finally { data.review.completeAttempt = original; }
});

test('a manual send winning after automation plans is rechecked under the per-order lock', async () => {
  const id = await addOrder(); const runId = await start();
  const original = data.review.beginAttempt;
  data.review.beginAttempt = async args => { await history(id, 'initial', NOW); return original(args); };
  try {
    const result = await execute(runId, { sendEmail: async () => assert.fail('manual send won') });
    assert.equal(result.summary.sent.initial, 0); assert.equal(result.summary.skipped, 1);
  } finally { data.review.beginAttempt = original; }
});

test('a reward created after planning stops the automatic pipeline before provider delivery', async () => {
  const id = await addOrder(); const runId = await start();
  const original = data.review.beginAttempt;
  data.review.beginAttempt = async args => {
    const attempt = await original(args);
    await data.review.createCoupon({ orderId: id, customerEmail: 'buyer@example.com', percentage: 25, adminIdentifier: 'admin' });
    return attempt;
  };
  try {
    const result = await execute(runId, { sendEmail: async () => assert.fail('reward already exists') });
    assert.equal(result.summary.skipped, 1);
    assert.equal((await sql`SELECT status FROM review_request_history`)[0].status, 'failed');
  } finally { data.review.beginAttempt = original; }
});

test('schedule follows 9 a.m. ET across DST and worker dispatch is authenticated and deploy-pinned', async () => {
  const runtime = await import('../_shared/review-automation-runtime.mjs');
  assert.equal(runtime.scheduledDay(new Date('2026-12-07T14:00:00Z')), '2026-12-07');
  assert.equal(runtime.scheduledDay(new Date('2026-12-07T13:00:00Z')), null);
  assert.equal(runtime.scheduledDay(new Date('2026-07-07T13:00:00Z')), '2026-07-07');
  assert.equal(runtime.scheduledDay(new Date('2026-07-07T14:00:00Z')), null);
  const id = randomUUID(); const env = { AUTH_SESSION_SECRET: 'test-only-not-a-real-secret' };
  let called = false;
  await runtime.dispatchReviewRun({ id, status: 'queued' }, { deploy: { id: 'deploy123' }, site: { name: 'bannersonthefly' } }, { env,
    fetchImpl: async (url, options) => {
      called = true; assert.equal(url, 'https://deploy123--bannersonthefly.netlify.app/.netlify/functions/review-automation-background');
      const request = new Request(url, options);
      assert.equal(runtime.authorizedWorker(request, id, env), true);
      assert.equal(runtime.authorizedWorker(request, randomUUID(), env), false);
      return new Response(null, { status: 202 });
    } });
  assert.ok(called);
  const { default: endpoint } = await import('../review-automation.mjs');
  assert.equal((await endpoint(new Request('https://bannersonthefly.com/.netlify/functions/review-automation', { method: 'POST' }), {})).status, 401);
});
