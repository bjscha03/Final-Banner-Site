import { json, production, scheduledDay, services, startReviewRun } from './_shared/review-automation-runtime.mjs';

export default async function handler(_request, context) {
  const day = scheduledDay();
  if (!production(context) || !day) return json({ ok: true, skipped: true });
  const data = await services();
  return json({ ok: true, summary: await startReviewRun({ data, context, trigger: 'scheduled', scheduledDate: day }) });
}
// Netlify cron is UTC. Exactly one invocation lands at 9 a.m. New York;
// the other is a no-op. The database also deduplicates the ET calendar date.
export const config = { schedule: '0 13,14 * * *' };
