import { admin, json, production, services, startReviewRun, validId } from './_shared/review-automation-runtime.mjs';

export default async function handler(request, context) {
  const auth = admin(request);
  if (!auth.ok) return json({ ok: false, error: 'Verified administrator session required' }, 401);
  if (!['GET', 'POST'].includes(request.method)) return json({ ok: false, error: 'Method not allowed' }, 405);
  try {
    const data = await services();
    if (request.method === 'POST') {
      const summary = await startReviewRun({ data, context, trigger: 'admin', requestedBy: auth.session.email || auth.session.sub });
      return json({ ok: true, summary }, summary.status === 'completed' ? 200 : 202);
    }
    const id = new URL(request.url).searchParams.get('runId');
    if (id && !validId(id)) return json({ ok: false, error: 'Invalid run ID' }, 400);
    const run = id ? await data.getRun(id) : await data.latest(!production(context));
    if (run && run.dry_run !== !production(context)) return json({ ok: false, error: 'Run not found' }, 404);
    return json({ ok: true, summary: run ? await data.summary(run.id) : null });
  } catch (error) {
    console.error('[review-automation]', error.message);
    return json({ ok: false, error: 'Review automation could not start or load. Retry to resume the saved run.' }, 503);
  }
}
