import { easternDate } from "./policy.mjs";
export async function report(sql, day = easternDate(new Date())) {
  const [metrics] =
    await sql`SELECT count(*) FILTER(WHERE status='sent' AND NOT coalesce((ai_metadata->>'gmail_test')::boolean,false))::int AS sent,count(*) FILTER(WHERE status='sent' AND coalesce((ai_metadata->>'gmail_test')::boolean,false))::int AS gmailTestSent,count(*) FILTER(WHERE status='simulated')::int AS simulated,count(*) FILTER(WHERE direction='inbound')::int AS received,count(*) FILTER(WHERE status='uncertain')::int AS uncertain FROM daniel_sales.messages WHERE (coalesce(sent_at,created_at) AT TIME ZONE 'America/New_York')::date=${day}::date`;
  const stages =
    await sql`SELECT stage,count(*)::int AS count FROM daniel_sales.opportunities GROUP BY stage`;
  const [pending] =
    await sql`SELECT count(*)::int AS count FROM daniel_sales.approvals WHERE decision='pending'`;
  const [overdue] =
    await sql`SELECT count(*)::int AS count FROM daniel_sales.opportunities WHERE next_action_at<now() AND stage NOT IN ('won','lost','do_not_contact')`;
  const [suppressed] =
    await sql`SELECT count(*)::int AS count FROM daniel_sales.suppressions`;
  const [workerFailures] =
    await sql`SELECT count(*)::int AS count FROM daniel_sales.audit_events WHERE event_type='worker_failed' AND created_at>now()-interval '24 hours'`;
  const [lastRun] =
    await sql`SELECT max(completed_at) AS at FROM daniel_sales.runs WHERE status='completed'`;
  // Escalations: human replies that need Brandon (spec sections 2/3/7).
  // Daniel stops on these; they surface here and in the daily report.
  const escalations =
    await sql`SELECT a.name AS account,c.email,m.classification,left(m.body,160) AS snippet,m.created_at FROM daniel_sales.messages m JOIN daniel_sales.contacts c ON c.id=m.contact_id JOIN daniel_sales.accounts a ON a.id=c.account_id WHERE m.direction='inbound' AND m.classification IN ('quote_request','meeting_request','escalate','needs_review') AND (m.created_at AT TIME ZONE 'America/New_York')::date=${day}::date ORDER BY m.created_at DESC LIMIT 20`;
  const data = {
    date: day,
    timezone: "America/New_York",
    ...metrics,
    stages,
    pendingApprovals: pending.count,
    overdueActions: overdue.count,
    suppressed: suppressed.count,
    health: { workerFailures24h: workerFailures.count, lastCompletedRunAt: lastRun?.at ?? null },
    escalations,
    note: "Sent means Gmail accepted the message, not confirmed delivery. Gmail test sends go only to controlled owner inboxes and are excluded from sales sends. Won is a CRM stage, not recorded revenue. Simulated messages never leave the preview.",
  };
  await sql`INSERT INTO daniel_sales.daily_reports(local_date,data) VALUES(${day}::date,${JSON.stringify(data)}::jsonb) ON CONFLICT(local_date) DO UPDATE SET data=excluded.data,generated_at=now()`;
  return data;
}
