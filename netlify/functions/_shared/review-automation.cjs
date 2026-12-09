'use strict';
const { randomUUID } = require('node:crypto');
const { planReviewStep } = require('./review-automation-plan.cjs');
const { createDataAccess, processReviewRequest, ensureReviewRequestSchema, normalizeProviderError } = require('./review-request-handler.cjs');

async function ensureAutomationSchema(sql) {
  await ensureReviewRequestSchema(sql);
  await sql`CREATE TABLE IF NOT EXISTS review_automation_runs (
    id UUID PRIMARY KEY, trigger TEXT NOT NULL, dry_run BOOLEAN NOT NULL,
    scheduled_date DATE UNIQUE, status TEXT NOT NULL DEFAULT 'queued',
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), finished_at TIMESTAMPTZ,
    requested_by TEXT, lease_owner UUID, lease_until TIMESTAMPTZ, error TEXT,
    CHECK (status IN ('queued', 'running', 'completed')))`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS review_automation_one_active_idx
    ON review_automation_runs (dry_run) WHERE status IN ('queued', 'running')`;
  await sql`CREATE TABLE IF NOT EXISTS review_automation_items (
    run_id UUID NOT NULL REFERENCES review_automation_runs(id) ON DELETE CASCADE,
    order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE, customer_email TEXT, customer_id UUID, action TEXT,
    status TEXT NOT NULL, reason TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (run_id, order_id),
    CHECK (action IS NULL OR action IN ('initial', 'followup', 'final')),
    CHECK (status IN ('pending', 'sent', 'failed', 'skipped', 'would_send', 'unconfirmed')))`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS review_automation_one_customer_idx
    ON review_automation_items (run_id, customer_email) WHERE action IS NOT NULL`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS review_automation_one_account_idx
    ON review_automation_items (run_id, customer_id) WHERE action IS NOT NULL AND customer_id IS NOT NULL`;
  await sql`CREATE INDEX IF NOT EXISTS review_request_automation_run_idx
    ON review_request_history (automation_run_id, order_id) WHERE automation_run_id IS NOT NULL`;
}

function createAutomationData(sql) {
  const review = createDataAccess(sql);
  return {
    review,
    async start({ trigger, dryRun, scheduledDate = null, requestedBy = null }) {
      const rows = await sql`INSERT INTO review_automation_runs (id, trigger, dry_run, scheduled_date, requested_by)
        VALUES (${randomUUID()}, ${trigger}, ${dryRun}, ${scheduledDate}, ${requestedBy})
        ON CONFLICT DO NOTHING RETURNING *`;
      if (rows[0]) return rows[0];
      const existing = await sql`SELECT * FROM review_automation_runs WHERE dry_run = ${dryRun}
        AND ((status IN ('queued', 'running')) OR scheduled_date = ${scheduledDate}::date)
        ORDER BY started_at DESC LIMIT 1`;
      if (!existing[0]) throw new Error('Review run changed while starting; retry the request.');
      return existing[0];
    },
    async getRun(id) {
      const rows = await sql`SELECT * FROM review_automation_runs WHERE id = ${id}`;
      return rows[0] || null;
    },
    async latest(dryRun) {
      const rows = await sql`SELECT * FROM review_automation_runs WHERE dry_run = ${dryRun} ORDER BY started_at DESC LIMIT 1`;
      return rows[0] || null;
    },
    async claimRun(id, owner) {
      // Longer than Netlify's 15-minute maximum: two live invocations cannot
      // overlap. Normal continuations release the lease before dispatching.
      const rows = await sql`UPDATE review_automation_runs SET status = 'running', lease_owner = ${owner},
        lease_until = NOW() + INTERVAL '16 minutes', error = NULL
        WHERE id = ${id} AND status <> 'completed' AND (lease_until IS NULL OR lease_until < NOW()) RETURNING *`;
      return rows[0] || null;
    },
    async settleInterrupted(id) {
      // Never attempt the same order/customer twice within a run after a
      // crash. Reconcile the durable email receipt before continuing the scan.
      await sql`UPDATE review_automation_items item SET
        status = CASE WHEN EXISTS (SELECT 1 FROM review_request_history h WHERE h.automation_run_id = item.run_id
          AND h.order_id = item.order_id AND h.status = 'sent') THEN 'sent'
          WHEN EXISTS (SELECT 1 FROM review_request_history h WHERE h.automation_run_id = item.run_id
            AND h.order_id = item.order_id AND h.status = 'failed') THEN 'failed'
          WHEN EXISTS (SELECT 1 FROM review_request_history h WHERE h.automation_run_id = item.run_id
            AND h.order_id = item.order_id AND h.status = 'sending') THEN 'unconfirmed' ELSE 'skipped' END,
        reason = 'interrupted_attempt_check_history', updated_at = NOW()
        WHERE run_id = ${id} AND status = 'pending'`;
    },
    async nextOrders(run) {
      return sql`SELECT o.id FROM orders o WHERE (o.created_at <= ${run.started_at} OR o.created_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM review_automation_items i WHERE i.run_id = ${run.id} AND i.order_id = o.id)
        ORDER BY o.created_at ASC NULLS LAST, o.id LIMIT 50`;
    },
    async claimOrder(runId, orderId, plan) {
      const rows = await sql`INSERT INTO review_automation_items (run_id, order_id, customer_email, customer_id, action, status, reason)
        VALUES (${runId}, ${orderId}, ${plan.customerEmail || null}, ${plan.customerId || null}, ${plan.action || null},
          ${plan.action ? 'pending' : 'skipped'}, ${plan.reason || null})
        ON CONFLICT DO NOTHING RETURNING order_id`;
      if (rows.length) return Boolean(plan.action);
      await sql`INSERT INTO review_automation_items (run_id, order_id, status, reason)
        VALUES (${runId}, ${orderId}, 'skipped', 'customer_already_selected') ON CONFLICT DO NOTHING`;
      return false;
    },
    async finishOrder(runId, orderId, status, reason = null) {
      await sql`UPDATE review_automation_items item SET status = CASE
        WHEN EXISTS (SELECT 1 FROM review_request_history h WHERE h.automation_run_id = item.run_id
          AND h.order_id = item.order_id AND h.status = 'sent') THEN 'sent'
        WHEN ${status} = 'failed' AND EXISTS (SELECT 1 FROM review_request_history h WHERE h.automation_run_id = item.run_id
          AND h.order_id = item.order_id AND h.status = 'sending') THEN 'unconfirmed'
        ELSE ${status} END, reason = ${reason}, updated_at = NOW()
        WHERE run_id = ${runId} AND order_id = ${orderId} AND status = 'pending'`;
    },
    async release(id, owner, completed, error = null) {
      await sql`UPDATE review_automation_runs SET status = ${completed ? 'completed' : 'queued'},
        finished_at = ${completed ? new Date().toISOString() : null}, lease_owner = NULL, lease_until = NULL, error = ${error}
        WHERE id = ${id} AND lease_owner = ${owner}`;
    },
    async summary(id) {
      const run = await this.getRun(id);
      if (!run) return null;
      const groups = await sql`SELECT status, action, reason, COUNT(*)::integer AS count
        FROM review_automation_items WHERE run_id = ${id} GROUP BY status, action, reason`;
      const summary = { runId: id, status: run.status, dryRun: run.dry_run, startedAt: run.started_at,
        finishedAt: run.finished_at, ordersScanned: 0, sent: { initial: 0, followup: 0, final: 0 },
        wouldSend: { initial: 0, followup: 0, final: 0 }, skipped: 0, skippedReasons: {}, failed: 0, pending: 0, unconfirmed: 0, error: run.error };
      for (const row of groups) {
        const count = Number(row.count);
        summary.ordersScanned += count;
        if (row.status === 'sent') summary.sent[row.action] += count;
        else if (row.status === 'would_send') summary.wouldSend[row.action] += count;
        else if (row.status === 'skipped') {
          summary.skipped += count;
          summary.skippedReasons[row.reason || 'unknown'] = (summary.skippedReasons[row.reason || 'unknown'] || 0) + count;
        } else if (row.status === 'failed') summary.failed += count;
        else if (row.status === 'unconfirmed') summary.unconfirmed += count;
        else summary.pending += count;
      }
      return summary;
    },
  };
}

async function runReviewAutomation({ data, runId, sendEmail, emailConfig, clock = Date.now, budgetMs = 10 * 60 * 1000 }) {
  const owner = randomUUID();
  const run = await data.claimRun(runId, owner);
  if (!run) return { summary: await data.summary(runId), continueRun: false };
  const deadline = clock() + budgetMs;
  try {
    await data.settleInterrupted(runId);
    while (clock() < deadline) {
      const orders = await data.nextOrders(run);
      if (!orders.length) {
        await data.release(runId, owner, true);
        return { summary: await data.summary(runId), continueRun: false };
      }
      for (const { id } of orders) {
        if (clock() >= deadline) break;
        const order = await data.review.loadOrder(id);
        const [history, coupon, items] = await Promise.all([
          data.review.loadHistory(id), data.review.loadCoupon(id), data.review.loadDeliveryItems(id),
        ]);
        const plan = order ? planReviewStep({ order: { ...order, items }, history, coupon, now: run.started_at }) : { reason: 'order_missing' };
        plan.customerId = order?.user_id || null;
        if (!await data.claimOrder(runId, id, plan)) continue;
        if (run.dry_run) { await data.finishOrder(runId, id, 'would_send'); continue; }
        try {
          const latest = await data.review.loadLatestSent(id);
          const result = await processReviewRequest({ orderId: id, action: plan.action,
            confirmedPreviousSentAt: latest?.sent_at || null, adminIdentifier: 'automation',
            data: data.review, sendEmail, emailConfig, now: () => new Date(run.started_at).getTime(),
            automation: { runId, asOf: run.started_at } });
          await data.finishOrder(runId, id, result.alreadySent ? 'skipped' : 'sent', result.alreadySent ? 'already_sent' : null);
        } catch (error) {
          const skipped = [409, 422].includes(error.statusCode);
          await data.finishOrder(runId, id, skipped ? 'skipped' : 'failed',
            skipped ? error.code : normalizeProviderError(error));
        }
      }
    }
    await data.release(runId, owner, false);
    return { summary: await data.summary(runId), continueRun: true };
  } catch (error) {
    await data.release(runId, owner, false, normalizeProviderError(error));
    throw error;
  }
}

module.exports = { ensureAutomationSchema, createAutomationData, runReviewAutomation };
