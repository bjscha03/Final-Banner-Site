import { authorizedWorker, json, production, services, emailServices, automation, dispatchReviewRun } from './_shared/review-automation-runtime.mjs';

export default async function handler(request, context) {
  if (request.method !== 'POST') return json({ ok: false }, 405);
  let runId;
  try { ({ runId } = await request.json()); } catch { return json({ ok: false }, 400); }
  if (!authorizedWorker(request, runId)) return json({ ok: false }, 401);
  const data = await services();
  const run = await data.getRun(runId);
  if (!run || (!run.dry_run && !production(context))) return json({ ok: false }, 403);
  // Preview runs audit eligibility only, never call the email/coupon pipeline.
  const delivery = run.dry_run ? {} : emailServices();
  const result = await automation.runReviewAutomation({ data, runId, ...delivery });
  if (result.continueRun) await dispatchReviewRun(await data.getRun(runId), context);
  return json({ ok: true, summary: result.summary });
}
export const config = { background: true };
