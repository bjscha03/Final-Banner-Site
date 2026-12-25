import { database } from './db.mjs';
import { mode } from './config.mjs';
import { easternBusinessDay } from './policy.mjs';
import { accessToken, sendGmail, gmailRequest } from './gmail.mjs';
import { BOF_SENDER, REPORT_RECIPIENT, verifySender } from './identity.mjs';

// Send-verification watchdog (spec section 4, Dec 24, 2026). The Dec 21-23
// failure mode — a worker failing every 15 minutes for three days while
// approved batches silently never sent — must be impossible to miss:
//   * worker_failed events appearing in the audit log,
//   * no completed worker run during the sending window,
//   * approved messages sitting past due (>1h) unsent
// each raise an alert within the hour: a watchdog_alert audit event plus an
// email to Brandon. Alerts dedupe to at most one per hour.

export function evaluateWatchdog({ now = new Date(), paused = false, workerFailuresLastHour = 0, lastCompletedRunAt = null, dueUnsent = 0 } = {}) {
  const alerts = [];
  if (workerFailuresLastHour >= 2)
    alerts.push(`Worker is failing: ${workerFailuresLastHour} worker_failed events in the last hour. No outreach sends can be trusted until this clears.`);
  const windowOpen = easternBusinessDay(now);
  if (windowOpen && !paused) {
    const ageMs = lastCompletedRunAt ? +now - +new Date(lastCompletedRunAt) : Infinity;
    if (ageMs > 45 * 60000)
      alerts.push('No completed worker run in the last 45 minutes during the sending window.');
    if (dueUnsent > 0)
      alerts.push(`${dueUnsent} approved message(s) are more than an hour past due and still unsent.`);
  }
  return alerts;
}

export async function runWatchdog(env = process.env, options = {}) {
  if (mode(env) !== 'live') return { status: 'not_live' };
  const sql = options.sql || database(env);
  const [failures] = await sql`SELECT count(*)::int AS n FROM daniel_sales.audit_events WHERE event_type='worker_failed' AND created_at>now()-interval '1 hour'`;
  const [lastRun] = await sql`SELECT max(completed_at) AS at FROM daniel_sales.runs WHERE status='completed'`;
  const [due] = await sql`SELECT count(*)::int AS n FROM daniel_sales.messages WHERE status IN ('queued','holiday_scheduled') AND due_at<now()-interval '1 hour'`;
  const [settings] = await sql`SELECT paused FROM daniel_sales.settings WHERE id=1`;
  const alerts = evaluateWatchdog({
    now: options.now || new Date(),
    paused: settings?.paused === true,
    workerFailuresLastHour: failures?.n || 0,
    lastCompletedRunAt: lastRun?.at || null,
    dueUnsent: due?.n || 0,
  });
  if (!alerts.length) return { status: 'healthy', alerts };
  const [recent] = await sql`SELECT count(*)::int AS n FROM daniel_sales.audit_events WHERE event_type='watchdog_alert' AND created_at>now()-interval '1 hour'`;
  if (recent?.n > 0) return { status: 'already_alerted', alerts };
  let email = 'not_attempted';
  try {
    const token = await (options.accessToken || accessToken)(env, sql);
    await verifySender(token, gmailRequest);
    const html = '<p><strong>Daniel outreach watchdog alert</strong> — ' + new Date().toISOString() + '</p><ul>' +
      alerts.map(a => '<li>' + a.replace(/</g, '&lt;') + '</li>').join('') +
      '</ul><p>Details: bannersonthefly.com/daniel (Audit log). Approved batches must never sit unsent silently; this alert repeats at most once an hour while the condition holds.</p>';
    await (options.send || sendGmail)(token, {
      from: 'BOF Watchdog <' + BOF_SENDER + '>',
      to: REPORT_RECIPIENT, replyTo: BOF_SENDER,
      subject: 'Daniel watchdog alert — outreach needs attention', html,
    });
    email = 'sent';
  } catch { email = 'failed'; }
  await sql`INSERT INTO daniel_sales.audit_events(entity_type,entity_id,event_type,actor,metadata_json) VALUES('watchdog','daniel','watchdog_alert','daniel-watchdog',${JSON.stringify({ alerts, email })}::jsonb)`;
  return { status: 'alerted', alerts, email };
}
