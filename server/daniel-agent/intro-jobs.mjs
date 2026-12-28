import { randomUUID } from 'node:crypto';
import { checkIntroContact, draftDashboardIntro } from './dashboard-intro.mjs';
import { fail, uuid } from './validation.mjs';

// These are draft-only jobs. Separate statuses keep them out of worker claims,
// watchdog completion counts and the dispatch queue, including during a deploy.
export async function enqueueIntro(sql, env, contactId, actor, fetcher = fetch) {
  const contact = await checkIntroContact(sql, contactId);
  if (!env.OPENAI_API_KEY) fail('AI drafting is not configured. Check the server’s AI connection.', 503);
  if (!env.DANIEL_CRON_SECRET || !env.DANIEL_ALLOWED_HOST)
    fail('Background drafting is unavailable. Check the Daniel job configuration.', 503);
  contactId = contact.contact_id; // Use the canonical UUID for the lock and all later lookups.
  const runId = randomUUID();
  const summary = {contactId, actor, needsResearch: contact.needsResearch};
  const [job] = await sql`WITH lock AS (
      INSERT INTO daniel_sales.worker_locks(name, owner, expires_at)
      VALUES(${'intro:'+contactId},${runId},now()+interval '16 minutes')
      ON CONFLICT(name) DO UPDATE SET owner=excluded.owner, expires_at=excluded.expires_at
      WHERE daniel_sales.worker_locks.expires_at < now() RETURNING owner
    ) INSERT INTO daniel_sales.runs(id,status,summary)
      SELECT owner::uuid,'intro_queued',${JSON.stringify(summary)}::jsonb FROM lock RETURNING id`;
  if (!job) fail('An introduction is already in progress for this contact. Check the account for the result.', 409);
  try {
    const res = await fetcher('https://'+env.DANIEL_ALLOWED_HOST+'/api/internal/daniel-agent/job', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: {authorization:'Bearer '+env.DANIEL_CRON_SECRET,'content-type':'application/json'},
      body: JSON.stringify({runId, action:'dashboard-intro'}),
    });
    if (!res.ok) throw Error('Job unavailable');
  } catch {
    // A lost response can occur after the worker took the job. Never start a
    // second job or overwrite the result if the first one already started.
    const [failed] = await sql`UPDATE daniel_sales.runs
      SET status='intro_failed', completed_at=now(), summary=summary || '{"error":"Unable to queue the introduction. Try again later."}'::jsonb
      WHERE id=${runId} AND status='intro_queued' RETURNING id`;
    if (failed) {
      await release(sql, contactId, runId);
      fail('Unable to queue the introduction. Try again later.', 503);
    }
  }
  return {status:'intro_queued',runId,needsResearch:contact.needsResearch};
}

const release = (sql,contactId,runId) => sql`DELETE FROM daniel_sales.worker_locks WHERE name=${'intro:'+contactId} AND owner=${runId}`;

export async function runIntroJob(sql, env, runId, options = {}) {
  const [job] = await sql`UPDATE daniel_sales.runs r SET status='intro_running'
    WHERE r.id=${uuid(runId)} AND r.status='intro_queued'
      AND EXISTS (SELECT 1 FROM daniel_sales.worker_locks l WHERE l.owner=r.id::text
        AND l.name='intro:'||(r.summary->>'contactId') AND l.expires_at>now())
    RETURNING r.summary`;
  if (!job) return;
  const {contactId,actor} = job.summary;
  try {
    let message;
    try {
      message = await draftDashboardIntro(sql,env,contactId,actor,{...options,runId});
    } catch (error) {
      const reason = [404,409,422,502,503].includes(error.status) ? error.message :
        'The introduction could not be completed. Check the account before retrying.';
      await sql`UPDATE daniel_sales.runs SET status='intro_failed',completed_at=now(),
        summary=summary || ${JSON.stringify({error:reason})}::jsonb WHERE id=${runId}`;
      return;
    }
    await sql`UPDATE daniel_sales.runs SET status='intro_saved',completed_at=now(),
      summary=summary || ${JSON.stringify({messageId:message.id})}::jsonb WHERE id=${runId}`;
  } finally {
    await release(sql,contactId,runId);
  }
}

export async function introStatus(sql, runId) {
  const [row] = await sql`SELECT status,summary->>'error' AS error,summary->>'messageId' AS message_id,
    started_at < now()-interval '16 minutes' AS expired FROM daniel_sales.runs WHERE id=${uuid(runId)}
    AND status IN ('intro_queued','intro_running','intro_saved','intro_failed')`;
  if (!row) fail('Introduction job not found.',404);
  if (row.expired && ['intro_queued','intro_running'].includes(row.status))
    return {status:'intro_failed',error:'Drafting timed out. Refresh the account before retrying.'};
  return row;
}
