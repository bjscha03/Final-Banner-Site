import { assetRecoveryDetails } from './siteIssueSchema';

type RouteResult = 'started' | 'failed' | 'timeout' | 'ready' | 'aborted';
type Phase = 'warmup' | 'refresh' | 'resource';
type Trace = {
  path: string;
  initialWorker?: ServiceWorker | null;
  version: string;
  attempts: string[];
  requests: Map<string, boolean>;
  size: number;
};

let trace: Trace | undefined;
let installed = false;
let onUpdate: (() => void) | undefined;
let scheduled = false;

// Keep diagnostics local. Only the issue reporter decides when to send a snapshot.
function changed() {
  if (!onUpdate || scheduled) return;
  scheduled = true;
  const owner = trace;
  void Promise.resolve().then(() => {
    scheduled = false;
    if (trace === owner) return onUpdate?.();
  }).catch(() => {});
}

function controller() {
  try { return navigator.serviceWorker?.controller; }
  catch { return undefined; } // Storage can be disabled in private browsing.
}

function probe() {
  try { controller()?.postMessage({ type: 'bof-asset-worker-probe' }); }
  catch { /* The controller may have stopped or been replaced. */ }
}

function current() {
  return trace && trace.path === window.location.pathname ? trace : undefined;
}

export function beginAssetTrace() {
  try {
    // Speculative warmup and the mounted route share one initial control state.
    const previous = current();
    if (previous && !previous.attempts.length) return;
    trace = { path: window.location.pathname, initialWorker: controller(), version: 'unknown',
      attempts: [], requests: new Map(), size: 0 };
    if (installed) probe();
  } catch { /* Diagnostics must never block an import. */ }
}

function append(t: Trace, host: string, path: string, phase: Phase | 'worker', attempt: number,
  stage: string, status: number, bytes?: number | null) {
  if (![host, path, stage].every(s => typeof s === 'string' && s.length <= 160 && !/\s/.test(s))
    || !Number.isInteger(attempt) || !Number.isInteger(status) || (bytes != null && !Number.isSafeInteger(bytes))) return;
  const line = `${host} ${path} ${phase} ${attempt} ${stage} ${status} ${bytes ?? '?'}`;
  // Reuse the server's allowlist before retaining any untrusted worker data.
  if (t.requests.has(line) || assetRecoveryDetails({ assetTrace: line }).assetTrace !== line) return;
  const routine = phase === 'worker' && attempt === 1 && status === 200 && ['headers', 'complete'].includes(stage);
  t.requests.set(line, routine);
  t.size += line.length + 1;
  // Leave space in the existing 32 KiB report for the original error and stack.
  while (t.requests.size > 80 || t.size > 8500) {
    const removed = [...t.requests].find(([, routine]) => routine)?.[0] ?? t.requests.keys().next().value!;
    t.requests.delete(removed);
    t.size -= removed.length + 1;
  }
  changed();
}

function receive(event: MessageEvent) {
  try {
    const t = current();
    const data = event.data;
    if (!t || !event.source || event.source !== controller()
      || !['bof-asset-worker-ready', 'bof-asset-attempts'].includes(data?.type)
      || typeof data.version !== 'string' || !/^asset-retry-v\d{1,4}$/.test(data.version)) return;
    // A new worker can claim an existing document. Do not attribute the new
    // version to an older controller that never answered its probe.
    if (t.version === 'unknown' && (!t.initialWorker || event.source === t.initialWorker)) {
      t.version = data.version;
      changed();
    }
    if (data.type !== 'bof-asset-attempts' || !Array.isArray(data.attempts)) return;
    for (let i = 0; i < 2; i++) {
      const item = data.attempts[i];
      if (item) append(t, data.host, data.path, 'worker', i + 1, item.stage, item.status, item.bytes);
    }
  } catch { /* Ignore malformed or late worker messages. */ }
}

export function installAssetTrace(update?: () => void) {
  if (update) onUpdate = update;
  try {
    const workers = navigator.serviceWorker;
    if (!workers || installed) return;
    workers.addEventListener('message', receive);
    workers.addEventListener('controllerchange', probe);
    installed = true;
    if (trace) probe();
  } catch { /* The page can still record its own requests without a worker. */ }
}

export function traceRequest(url: string, phase: Phase, attempt: number, stage: string, status = 0, bytes?: number) {
  try {
    const t = current();
    if (!t) return;
    const asset = new URL(url, window.location.href);
    if (asset.protocol !== 'https:' || asset.username || asset.password) return;
    append(t, asset.host, asset.pathname, phase, attempt, stage, status, bytes);
  } catch { /* Ignore malformed resource URLs. */ }
}

export function traceRoute(attempt: number, result: RouteResult) {
  try {
    const t = current();
    if (!t || !Number.isInteger(attempt) || attempt < 1 || attempt > 3) return;
    const previous = t.attempts[attempt - 1];
    if (previous && !previous.endsWith(' started') && result !== 'ready') return;
    t.attempts[attempt - 1] = `${attempt} ${result}`;
    changed();
  } catch { /* Reporting is best effort. */ }
}

export function getAssetTrace(): { swControlled?: boolean; swVersion?: string; routeAttempts?: string; assetTrace?: string } {
  try {
    const t = current();
    if (t) return {
      swControlled: !!t.initialWorker,
      swVersion: t.version,
      ...(t.attempts.length > 0 && { routeAttempts: t.attempts.filter(Boolean).join('\n') }),
      ...(t.requests.size > 0 && { assetTrace: [...t.requests.keys()].join('\n') }),
    };
  } catch { /* The document may have gone away. */ }
  return {};
}
