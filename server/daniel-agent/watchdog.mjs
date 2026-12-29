import { database } from './db.mjs';
import { mode } from './config.mjs';
import { easternBusinessDay } from './policy.mjs';
import { accessToken, sendGmail, gmailRequest } from './gmail.mjs';
import { BOF_SENDER, REPORT_RECIPIENT, verifySender } from './identity.mjs';
import { releaseMembers, releasedMessage } from './business-release.mjs';
import { recoveryEligibility } from './recovery-policy.mjs';

// Send-verification watchdog (spec section 4, Dec 24, 2026). The Dec 21-23
// failure mode — a worker failing every 15 minutes for three days while
// approved batches silently never sent — must be impossible to miss:
//   * worker_failed events appearing in the audit log,
//   * no completed worker run during the sending window,
//   * approved messages sitting past due (>1h) unsent outside deliberate holds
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

// Read only. Never claim a message, reserve quota or call the delivery worker
// to decide whether to alert. Temporary pacing slots do not hide a backlog.
export async function countDueUnsent(sql, settings) {
  if (!settings || settings.paused || settings.cold_outreach_paused) return 0;
  const members = await releaseMembers(sql, settings);
  if (members === null) {
    // With no restricted release, keep monitoring both normal and holiday batches.
    const [due] = await sql`SELECT count(*)::int AS n FROM daniel_sales.messages m
      JOIN daniel_sales.contacts c ON c.id=m.contact_id
      WHERE m.status IN ('queued','holiday_scheduled') AND m.due_at<now()-interval '1 hour'
        AND m.direction='outbound' AND m.kind IN ('intro','followup') AND m.approved_at IS NOT NULL
        AND m.sent_at IS NULL AND m.provider_message_id IS NULL
        AND c.suppressed_at IS NULL AND c.replied_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM daniel_sales.suppressions x WHERE x.email=lower(c.email))
        AND NOT EXISTS (SELECT 1 FROM daniel_sales.opportunities o
          WHERE o.id=m.opportunity_id AND o.stage IN ('do_not_contact','replied','won','lost'))`;
    return due.n;
  }
  // The restricted worker never opens a holiday batch. An installed empty
  // roster, or one whose members are all stopped, allows no messages.
  if (!members.length || settings.auto_reply || settings.reply_mode !== 'manual_only') return 0;
  const overdue = await sql`SELECT m.id,m.contact_id,m.kind,m.subject,m.body,m.ai_metadata,
      m.thread_key,m.reply_to_id,c.email
    FROM daniel_sales.messages m
    JOIN daniel_sales.contacts c ON c.id=m.contact_id
    JOIN daniel_sales.messages intro ON intro.contact_id=m.contact_id
      AND intro.id=ANY(${members.map(member => member.intro_id)}::uuid[])
      AND intro.opportunity_id=m.opportunity_id
    WHERE m.status='queued' AND m.due_at<now()-interval '1 hour'
      AND m.direction='outbound' AND m.approved_at IS NOT NULL
      AND m.sent_at IS NULL AND m.provider_message_id IS NULL
      AND daniel_sales.wave1_policy(m.id)='standard'
      AND nullif(btrim(intro.ai_metadata#>>'{research_review,response_id}'),'') IS NOT NULL
      AND ((m.kind='intro' AND ${settings.auto_prospect === true})
        OR (m.kind='followup' AND ${settings.auto_followup === true} AND intro.sent_at IS NOT NULL
          AND m.reply_to_id IS NOT NULL AND nullif(btrim(m.ai_metadata#>>'{followup_review,response_id}'),'') IS NOT NULL))`;
  if (!overdue.length) return 0;
  const [knowledge] = await sql`SELECT version,facts FROM daniel_sales.knowledge ORDER BY created_at DESC LIMIT 1`;
  return overdue.filter(m => releasedMessage(members, m, m.email) &&
    recoveryEligibility(m, settings, knowledge).ok).length;
}

export async function runWatchdog(env = process.env, options = {}) {
  if (mode(env) !== 'live') return { status: 'not_live' };
  const sql = options.sql || database(env);
  const [failures] = await sql`SELECT count(*)::int AS n FROM daniel_sales.audit_events WHERE event_type='worker_failed' AND created_at>now()-interval '1 hour'`;
  const [lastRun] = await sql`SELECT max(completed_at) AS at FROM daniel_sales.runs WHERE status='completed'`;
  const [settings] = await sql`SELECT * FROM daniel_sales.settings WHERE id=1`;
  const dueUnsent = await countDueUnsent(sql, settings);
  const alerts = evaluateWatchdog({
    now: options.now || new Date(),
    paused: settings?.paused === true,
    workerFailuresLastHour: failures?.n || 0,
    lastCompletedRunAt: lastRun?.at || null,
    dueUnsent,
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
