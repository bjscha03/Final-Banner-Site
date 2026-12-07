-- Review reminder automation: durable runs, per-run customer dedupe and audit association.
ALTER TABLE review_request_history ADD COLUMN IF NOT EXISTS automation_run_id UUID;

CREATE TABLE IF NOT EXISTS review_automation_runs (
    id UUID PRIMARY KEY, trigger TEXT NOT NULL, dry_run BOOLEAN NOT NULL,
    scheduled_date DATE UNIQUE, status TEXT NOT NULL DEFAULT 'queued',
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), finished_at TIMESTAMPTZ,
    requested_by TEXT, lease_owner UUID, lease_until TIMESTAMPTZ, error TEXT,
    CHECK (status IN ('queued', 'running', 'completed')));

CREATE UNIQUE INDEX IF NOT EXISTS review_automation_one_active_idx
    ON review_automation_runs (dry_run) WHERE status IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS review_automation_items (
    run_id UUID NOT NULL REFERENCES review_automation_runs(id) ON DELETE CASCADE,
    order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE, customer_email TEXT, customer_id UUID, action TEXT,
    status TEXT NOT NULL, reason TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (run_id, order_id),
    CHECK (action IS NULL OR action IN ('initial', 'followup', 'final')),
    CHECK (status IN ('pending', 'sent', 'failed', 'skipped', 'would_send', 'unconfirmed')));

CREATE UNIQUE INDEX IF NOT EXISTS review_automation_one_customer_idx
    ON review_automation_items (run_id, customer_email) WHERE action IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS review_automation_one_account_idx
    ON review_automation_items (run_id, customer_id) WHERE action IS NOT NULL AND customer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS review_request_automation_run_idx
    ON review_request_history (automation_run_id, order_id) WHERE automation_run_id IS NOT NULL;
