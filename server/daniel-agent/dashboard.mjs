// Read-only dashboard data. Use only from authenticated server routes.
export async function dashboardData(sql) {
  const [counts, opportunities, tasks, recent] = await Promise.all([
    sql`SELECT stage,count(*)::int AS total FROM daniel_sales.opportunities GROUP BY stage`,
    sql`SELECT o.id,o.stage,o.product_interest,o.estimated_quantity,o.next_action,o.next_action_at,a.name AS account FROM daniel_sales.opportunities o JOIN daniel_sales.accounts a ON a.id=o.account_id WHERE o.stage NOT IN ('won','lost','do_not_contact') ORDER BY o.next_action_at ASC LIMIT 100`,
    sql`SELECT t.id,t.kind,t.due_at,t.status,a.name AS account FROM daniel_sales.tasks t LEFT JOIN daniel_sales.opportunities o ON o.id=t.opportunity_id LEFT JOIN daniel_sales.accounts a ON a.id=o.account_id WHERE t.status='pending' ORDER BY t.due_at LIMIT 100`,
    sql`SELECT direction,classification,status,created_at FROM daniel_sales.messages ORDER BY created_at DESC LIMIT 30`,
  ]);
  const [health] = await Promise.all([
    sql`SELECT (SELECT count(*)::int FROM daniel_sales.audit_events WHERE event_type='worker_failed' AND created_at>now()-interval '24 hours') AS worker_failures_24h,(SELECT count(*)::int FROM daniel_sales.audit_events WHERE event_type='watchdog_alert' AND created_at>now()-interval '24 hours') AS watchdog_alerts_24h,(SELECT max(completed_at) FROM daniel_sales.runs WHERE status='completed') AS last_completed_run_at`,
  ]);
  // Demand calendar is living data (migration 010); tolerate its absence so
  // the dashboard never breaks before the migration is applied.
  let demand = [];
  const [reg] = await sql`SELECT to_regclass('daniel_sales.demand_events') IS NOT NULL AS ok`;
  if (reg?.ok)
    demand = await sql`SELECT segment,name,region,event_start,wave1_start,wave1_end,wave2_start,wave2_end FROM daniel_sales.demand_events WHERE active AND wave2_end>=current_date AND wave1_start<=current_date+45 ORDER BY wave1_start LIMIT 24`;
  return { counts, opportunities, tasks, recent, health: health[0], demand };
}
