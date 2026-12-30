import { createHash } from 'node:crypto';
import type { Store } from '@netlify/blobs';
import { SITE_ISSUE_KINDS, assetRecoveryDetails, deviceInfo, issueDetails, issuePage, knownIssueCrawler, type SiteIssue } from '../../../src/lib/siteIssueSchema';

export const STORE_NAME = 'site-issues-v1';
export const MAX_REPORT_BYTES = 32768;
export const RETENTION_MS = 30 * 86_400_000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const reply = (status: number, body?: unknown, extra: Record<string, string> = {}) => new Response(body === undefined ? null : JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra },
});
export function validOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  return origin === 'https://bannersonthefly.com' || origin === 'https://www.bannersonthefly.com';
}
function assetReport(kind: SiteIssue['kind'], details: SiteIssue['details']) {
  return (kind === 'page_error' || kind === 'page_crash') && (
    details.phase === 'asset_load' || details.phase === 'route_import' || details.recovery === 'route_retry' ||
    /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk \S+ failed|ChunkLoadError|CSS_CHUNK_LOAD_FAILED|Unable to preload CSS for/i.test(String(details.errorMessage || ''))
  );
}
export function normalizeReport(body: any, agent: string, deployId: string, now = Date.now()): SiteIssue | null {
  if (!body || typeof body.id !== 'string' || !UUID.test(body.id) || typeof body.sessionId !== 'string' || !UUID.test(body.sessionId) || !SITE_ISSUE_KINDS.includes(body.kind)) return null;
  const occurred = Date.parse(body.occurredAt);
  if (!Number.isFinite(occurred) || occurred < now - 86_400_000 || occurred > now + 300_000) return null;
  const crawler = knownIssueCrawler(agent);
  const details = issueDetails(body.details);
  if (!assetReport(body.kind, details)) {
    for (const key of ['swControlled', 'swVersion', 'assetTrace', 'routeAttempts', 'routeOutcome']) delete details[key];
  }
  // Exact external CefSharp bridge failure, verified in its upstream source:
  // https://github.com/cefsharp/CefSharp/blob/05577b7bf3933a057d42dabe0dc915676f9463a8/CefSharp/Internals/JavascriptObjectRepository.cs
  // Retain the report in history. Never archive a crash, an upload/payment
  // failure, generic opaque errors, or anything carrying application frames.
  const externalBridge = body.kind === 'page_error'
    && /^Object Not Found Matching Id:\d+, MethodName:update, ParamCount:4$/.test(String(details.errorMessage || ''))
    && !details.source && !details.stack && !details.componentStack && !details.assetSources
    && !details.line && !details.column;
  // The server's request UA determines crawler classification, including old
  // clients. Never trust a caller-supplied crawler label to hide a real issue.
  delete details.crawler;
  if (crawler) details.crawler = crawler;
  return { id: body.id, sessionId: body.sessionId, kind: body.kind, occurredAt: new Date(occurred).toISOString(),
    receivedAt: new Date(now).toISOString(), page: issuePage(body.page),
    traffic: body.kind === 'monitor_test' ? 'test' : crawler ? 'crawler' : body.traffic === 'test' ? 'test' : 'customer',
    online: body.online !== false, details, ...deviceInfo(agent),
    status: externalBridge ? 'archived' : 'new',
    ...(externalBridge ? { reviewedAt: new Date(now).toISOString(), resolution: 'Archived known external CefSharp browser bridge error: exact update/4 signature with no application source or stack. Evidence retained; this is not a verified storefront defect.' } : {}),
    deployId: /^[a-zA-Z0-9-]{1,80}$/.test(deployId) ? deployId : 'unknown' };
}
export function issueKey(issue: Pick<SiteIssue, 'occurredAt' | 'id'>) { return `events/${issue.occurredAt}/${issue.id}`; }
export function validIssueKey(value: unknown): value is string {
  return typeof value === 'string' && /^events\/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\/[a-f0-9-]{36}$/.test(value);
}
type IssueStore = Pick<Store, 'getWithMetadata' | 'setJSON'>;

// The admin and late route evidence can arrive in either order. Re-apply the
// intended change to the latest row on conflict, never write a stale snapshot.
export async function updateIssue(store: IssueStore, key: string, revise: (saved: SiteIssue) => SiteIssue) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const entry = await store.getWithMetadata(key, { type: 'json' });
    if (!entry) return null;
    const next = revise(entry.data);
    if (next === entry.data) return next;
    if (!entry.etag) throw new Error('Missing issue version');
    if ((await store.setJSON(key, next, { onlyIfMatch: entry.etag })).modified) return next;
  }
  throw new Error('Concurrent issue updates');
}

function mergeRecovery(saved: SiteIssue, issue: SiteIssue, incoming: SiteIssue['details']) {
  if (saved.id !== issue.id || saved.occurredAt !== issue.occurredAt || saved.sessionId !== issue.sessionId ||
      saved.kind !== issue.kind || saved.page !== issue.page || !assetReport(saved.kind, saved.details)) return saved;
  const prior = saved.details;
  const from = prior.routeOutcome;
  const to = incoming.routeOutcome;
  const reload = to === 'reload_requested' || to === 'reload_completed';
  const advances = !from || from === 'pending' || (from === 'unavailable' && to === 'ready') ||
    ((from === 'unavailable' || from === 'left') && reload) || (from === 'reload_requested' && to === 'reload_completed');
  // Revalidate the union to cap each field across replays. Do not copy any
  // identity, status, free text or error evidence from the follow-up request.
  const evidence = assetRecoveryDetails({
    swControlled: prior.swControlled ?? incoming.swControlled,
    swVersion: prior.swVersion && prior.swVersion !== 'unknown' ? prior.swVersion : incoming.swVersion ?? prior.swVersion,
    routeOutcome: advances ? to ?? from : from,
    routeAttempts: [prior.routeAttempts, incoming.routeAttempts].filter(Boolean).join('\n'),
    assetTrace: [prior.assetTrace, incoming.assetTrace].filter(Boolean).join('\n'),
  });
  if (Object.entries(evidence).every(([key, value]) => prior[key] === value)) return saved;
  return { ...saved, details: { ...prior, ...evidence } };
}

export async function saveIssue(store: IssueStore, issue: SiteIssue) {
  const key = issueKey(issue);
  // Queue retries are idempotent and cannot reopen a reviewed issue.
  const result = await store.setJSON(key, issue, { onlyIfNew: true });
  if (result.modified || !assetReport(issue.kind, issue.details)) return key;
  const incoming = assetRecoveryDetails(issue.details);
  if (!Object.keys(incoming).length) return key;
  await updateIssue(store, key, saved => mergeRecovery(saved, issue, incoming));
  return null; // Evidence update, not another site_issue_received event.
}

// A successful worker retry can be invisible to the page. Keep these samples
// out of the issue store and accept only the constrained diagnostic format.
export function recoveredAssetEvent(body: any, agent: string, deployId: string) {
  const issue = normalizeReport({ ...body, kind: 'page_error' }, agent, deployId);
  if (!issue || typeof body.page !== 'string' || typeof body.occurredAt !== 'string') return null;
  const evidence = assetRecoveryDetails(body.details);
  const trace = evidence.assetTrace;
  if (evidence.routeOutcome !== 'ready' || typeof trace !== 'string' || !/ (?:worker|warmup) 2 /.test(trace)) return null;
  // The log-only path must reject malformed evidence, even when accompanied
  // by a valid retry. The incident path above keeps whatever can be verified.
  for (const key of ['swControlled', 'swVersion', 'assetTrace', 'routeAttempts']) {
    if (evidence[key] !== body.details[key]) return null;
  }
  const build = issue.details.clientBuild;
  return { event: 'asset_recovered', id: issue.id, page: issue.page, traffic: issue.traffic, deployId: issue.deployId,
    clientBuild: typeof build === 'string' && /^[0-9a-f]{40}$/i.test(build) ? build : 'unknown', details: evidence };
}
// Scheduled monitoring can read hosting logs without an administrator browser
// session. Keep the log envelope explicit: no artwork, free text, stack, contact
// data, resolution notes, or request headers. Deduplicate receipt retries by id.
export function issueLogEvent(issue: SiteIssue, event: 'site_issue_received' | 'site_issue_status') {
  const details: SiteIssue['details'] = {};
  for (const key of ['code', 'stage', 'phase', 'status', 'clientBuild']) {
    const value = issue.details[key];
    if (typeof value === 'number' && Number.isFinite(value)) details[key] = value;
    if (typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value)
      && !/^(?:sk|pk|pi|cs|seti|pm)_/i.test(value)) details[key] = value;
  }
  return { event, id: issue.id, kind: issue.kind, occurredAt: issue.occurredAt,
    loggedAt: new Date().toISOString(), page: issuePage(issue.page), traffic: issue.traffic,
    ...(event === 'site_issue_status' ? { status: issue.status } : {}), deployId: issue.deployId, details };
}
export async function listIssues(store: any, ifNoneMatch: string | null, now = Date.now(), before: string | null = null) {
  if (before && !validIssueKey(before)) return reply(400, { ok: false, error: 'Invalid issue cursor.' });
  const { blobs } = await store.list({ prefix: 'events/' });
  const available = blobs.filter((b: { key: string }) => validIssueKey(b.key) && Date.parse(b.key.split('/')[1]) >= now - RETENTION_MS)
    .sort((a: { key: string }, b: { key: string }) => b.key.localeCompare(a.key));
  const remaining = before ? available.filter((b: { key: string }) => b.key < before) : available;
  const selected = remaining.slice(0, 200);
  // The first-page ETag covers the whole retained log, including old reports.
  const etag = '"' + createHash('sha256').update(JSON.stringify([before, available.map((b: any) => [b.key, b.etag])])).digest('hex') + '"';
  if (etag === ifNoneMatch) return reply(304, undefined, { ETag: etag });
  const rows: any[] = [];
  for (let i = 0; i < selected.length; i += 10) {
    const batch = await Promise.all(selected.slice(i, i + 10).map(async (b: any) => {
      const issue = await store.get(b.key, { type: 'json' });
      return issue ? { ...issue, key: b.key } : null;
    }));
    rows.push(...batch.filter(Boolean));
  }
  const truncated = remaining.length > selected.length;
  return reply(200, { ok: true, issues: rows, truncated, nextCursor: truncated ? selected[selected.length - 1].key : null, checkedAt: new Date(now).toISOString() }, { ETag: etag });
}
