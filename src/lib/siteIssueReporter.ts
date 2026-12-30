import { getAssetTrace, installAssetTrace, traceRequest } from './assetTrace';
import { isProductionHost } from './environment';
import { isCurrentDeviceInternal } from './trackingPolicy';
import { issueDetails, issuePage, type SiteIssueInput, type SiteIssueKind } from './siteIssueSchema';
import { isChunkLoadFailure, isChunkRecoveryPending, isChunkFailureHandledLocally } from './chunkRecovery';
import { RouteImportTimeout } from './routeImportRecovery';
import { describeScriptSource, installScriptDiagnostics, scriptDiagnosticContext } from './scriptDiagnostics';

const QUEUE_KEY = 'bof_issue_queue_v1';
const SESSION_KEY = 'bof_issue_session_v1';
const ENDPOINT = '/.netlify/functions/report-site-issue';
const RESOURCE_FAILURE_MESSAGE = 'A required site asset failed to load.';
let queue: SiteIssueInput[] | null = null;
let sessionId = '';
let flushing = false;
let installed = false;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retries = 0;
let lastWindow = 0;
let sentInWindow = 0;
const recent = new Map<string, number>();
const recentAssets = new Map<string, { id: string; at: number; sources: Set<string>; crashed: boolean }>();
let assetFlushTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleAssetFlush() {
  if (assetFlushTimer) clearTimeout(assetFlushTimer);
  assetFlushTimer = setTimeout(() => { assetFlushTimer = undefined; void flushSiteIssues(); }, 750);
}
const RELOAD_KEY = 'bof_asset_reload_v1';
type Outcome = 'pending' | 'unavailable' | 'ready' | 'left' | 'reload_requested' | 'reload_completed';
let activeAsset: SiteIssueInput | undefined;
let completed: { page: string; outcome: Outcome } | undefined;

function queueOutcome(issue: SiteIssueInput, outcome: Outcome) {
  const trace = outcome === 'reload_completed' || outcome === 'left' ? {} : getAssetTrace();
  const updated: SiteIssueInput = { ...issue, details: { ...issue.details, ...trace, routeOutcome: outcome } };
  const items = getQueue();
  const index = items.findIndex(item => item.id === issue.id);
  // Replace rather than mutate a request that may already be in flight.
  if (index >= 0) items[index] = updated;
  else if (items.length < 20) items.push(updated);
  persist();
  scheduleAssetFlush();
  return updated;
}

// Reuse the original row even if its 750 ms coalescing window has expired.
// A late success can still replace the retry UI after a route timeout.
function finishAsset(outcome: Outcome) {
  const page = issuePage(window.location.pathname);
  completed = { page, outcome };
  if (activeAsset && (activeAsset.page === page || outcome === 'left')) {
    activeAsset = queueOutcome(activeAsset, outcome);
    if (outcome === 'reload_requested') {
      try { sessionStorage.setItem(RELOAD_KEY, JSON.stringify(activeAsset)); } catch { /* Private browsing. */ }
    }
    if (outcome !== 'unavailable') activeAsset = undefined;
  } else if (outcome === 'ready') {
    // A fully recovered transport failure is diagnostic only. Normal loads
    // send nothing and an automatic retry does not create an admin alert.
    const current = completed;
    setTimeout(() => {
      try {
        if (current !== completed || activeAsset || page !== issuePage(window.location.pathname)) return;
        const trace = getAssetTrace();
        if (!/ (worker|warmup) 2 /.test(trace.assetTrace || '')) return;
        void fetch(ENDPOINT, { method: 'POST', credentials: 'omit', keepalive: true,
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
            kind: 'asset_recovered', id: crypto.randomUUID(), occurredAt: new Date().toISOString(),
            sessionId: getSessionId(), page, traffic: isCurrentDeviceInternal() || navigator.webdriver ? 'test' : 'customer',
            details: { ...trace, routeOutcome: 'ready', clientBuild: import.meta.env.VITE_COMMIT_REF },
          }),
        }).catch(() => {});
      } catch { /* Best effort only. */ }
    }, 150);
  }
  if (outcome === 'ready' && new URLSearchParams(window.location.search).has('_botf_refresh')) {
    try {
      const prior = JSON.parse(sessionStorage.getItem(RELOAD_KEY) || 'null');
      sessionStorage.removeItem(RELOAD_KEY);
      if (prior?.page === page && prior.sessionId === getSessionId() && prior.details?.routeOutcome === 'reload_requested'
        && Date.now() - Date.parse(prior.occurredAt) < 300_000) {
        queueOutcome({ ...prior, details: issueDetails(prior.details) }, 'reload_completed');
      }
    } catch { /* No available reload correlation. */ }
  }
}

export function checkAssetNavigation() {
  try {
    const page = issuePage(window.location.pathname);
    if (activeAsset && activeAsset.page !== page) {
      if (activeAsset.details.routeOutcome === 'pending') queueOutcome(activeAsset, 'left');
      activeAsset = undefined;
    }
    if (completed && completed.page !== page) completed = undefined;
  } catch { /* Never interfere with SPA navigation. */ }
}

let uploadStartedAt = 0;
const breadcrumbs: string[] = [];
export function recordIssueAction(action: string): void {
  try {
    if (!/^[A-Za-z0-9_:-]{1,80}$/.test(action)) return;
    breadcrumbs.push(`${new Date().toISOString()} ${issuePage(window.location.pathname)} ${action}`);
    if (breadcrumbs.length > 8) breadcrumbs.shift();
    if (enabled() && (action === 'route_import_ready' || action === 'route_import_unavailable')) {
      // Capture terminal state after the boundary also reports its error.
      const page = window.location.pathname;
      queueMicrotask(() => {
        try {
          if (window.location.pathname === page) finishAsset(action === 'route_import_ready' ? 'ready' : 'unavailable');
        } catch { /* Diagnostics must never interrupt rendering. */ }
      });
    }
  } catch { /* Diagnostics must not affect the page. */ }
}

function enabled() { return typeof window !== 'undefined' && isProductionHost(window.location.hostname) && window.location.protocol === 'https:'; }
function persist() { try { sessionStorage.setItem(QUEUE_KEY, JSON.stringify(queue)); } catch { /* Memory queue still works. */ } }
function getQueue() {
  if (!queue) {
    try { const saved = JSON.parse(sessionStorage.getItem(QUEUE_KEY) || '[]'); queue = Array.isArray(saved) ? saved.slice(-20) : []; }
    catch { queue = []; }
    queue = queue.filter(item => item && Date.parse(item.occurredAt) > Date.now() - 86_400_000);
  }
  return queue;
}
function getSessionId() {
  if (sessionId) return sessionId;
  try { sessionId = sessionStorage.getItem(SESSION_KEY) || ''; } catch { /* No storage in some private browsers. */ }
  if (!/^[a-f0-9-]{36}$/.test(sessionId)) sessionId = crypto.randomUUID();
  try { sessionStorage.setItem(SESSION_KEY, sessionId); } catch { /* Memory ID is sufficient. */ }
  return sessionId;
}
export async function flushSiteIssues(): Promise<void> {
  if (assetFlushTimer) { clearTimeout(assetFlushTimer); assetFlushTimer = undefined; }
  if (!enabled() || flushing || navigator.onLine === false) return;
  flushing = true;
  try {
    const pending = getQueue();
    while (pending.length) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      try {
        const sending = pending[0];
        let body = JSON.stringify(sending);
        if (sending.details?.assetTrace && new TextEncoder().encode(body).length > 32768) {
          const { assetTrace, ...details } = sending.details;
          body = JSON.stringify({ ...sending, details });
        }
        const response = await fetch(ENDPOINT, { method: 'POST', credentials: 'omit', keepalive: true,
          headers: { 'Content-Type': 'application/json' }, body, signal: controller.signal });
        if (!response.ok && (response.status >= 500 || response.status === 429)) break;
        // Invalid reports are discarded; never retry a permanent validation failure.
        if (pending[0] === sending) pending.shift();
        persist(); retries = 0;
      } catch { break; }
      finally { clearTimeout(timeout); }
    }
    if (pending.length && retries < 3 && !retryTimer) {
      retries += 1;
      retryTimer = setTimeout(() => { retryTimer = undefined; void flushSiteIssues(); }, retries * 15_000);
    }
  } catch { /* Monitoring must never interrupt the storefront. */ }
  finally { flushing = false; }
}
export function reportSiteIssue(kind: SiteIssueKind, details: Record<string, unknown> = {}): void {
  try {
    if (!enabled() || window.location.pathname.startsWith('/admin')) return;
    const now = Date.now();
    const recoveryDocument = new URLSearchParams(window.location.search).has('_botf_refresh');
    const recoveryPending = isChunkRecoveryPending();
    if (now - lastWindow > 300_000) { lastWindow = now; sentInWindow = 0; recent.clear(); recentAssets.clear(); }
    const safeDetails = issueDetails({ ...details,
      breadcrumbs: breadcrumbs.join('\n'),
      viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
      recoveryAttempted: details.recoveryAttempted === true || recoveryDocument || recoveryPending,
      ...(recoveryPending ? { recovery: 'reload_requested' } : {}),
      assetHost: new URL(import.meta.env.BASE_URL || '/', window.location.origin).hostname,
      clientBuild: import.meta.env.VITE_COMMIT_REF || 'unknown',
      browserVersion: navigator.userAgent.match(/(?:Chrome|CriOS|Firefox|FxiOS|Version|Edg)\/([\d.]+)/)?.[1],
    });
    const page = issuePage(window.location.pathname);
    const pageFailure = kind === 'page_error' || kind === 'page_crash';
    const asset = pageFailure && (safeDetails.phase === 'asset_load' || isChunkLoadFailure(safeDetails.errorMessage))
      ? String(safeDetails.errorMessage || '').match(/\/assets\/[A-Za-z0-9_.-]+\.(?:css|m?js)\b/)?.[0] || String(safeDetails.source || 'unknown-module')
      : null;
    // A failed route import can fail many dependent preloads at once. Keep
    // that burst as one incident and retain each failed asset as evidence.
    const assetKey = asset ? JSON.stringify([page, safeDetails.clientBuild, recoveryDocument]) : null;
    const trackRoute = assetKey || (pageFailure && safeDetails.phase === 'route_import');
    if (trackRoute) {
      const trace = getAssetTrace();
      if (trace.swControlled !== undefined) Object.assign(safeDetails, trace, {
        routeOutcome: completed?.page === page ? completed.outcome : 'pending',
      });
    }
    if (asset && asset !== 'unknown-module') {
      safeDetails.assetSources = asset;
      safeDetails.assetCount = 1;
    }
    if (assetKey && asset) {
      const previous = recentAssets.get(assetKey);
      if (previous && now - previous.at < 5000) {
        // Resource error -> Vite rejection -> React boundary is one incident.
        // Enrich its persisted queue entry before sending, preserving the crash
        // severity and component stack instead of creating three admin rows.
        const pending = getQueue().find(item => item.id === previous.id);
        if (pending) {
          const sources = Array.from(new Set([
            ...String(pending.details.assetSources || pending.details.source || '').split('\n'), asset,
          ].filter(value => value && value !== 'unknown-module'))).slice(0, 20);
          const wasCrash = pending.kind === 'page_crash';
          if (kind === 'page_crash') pending.kind = kind;
          previous.sources.add(asset);
          previous.crashed ||= kind === 'page_crash';
          const source = pending.details.source || sources[0];
          // Link errors can arrive after the import was already caught.
          // They add filenames but cannot undo a retry or explain its cause.
          const keepMessage = (wasCrash && kind !== 'page_crash') || safeDetails.errorMessage === RESOURCE_FAILURE_MESSAGE;
          pending.details = {
            ...pending.details, ...safeDetails,
            ...(source ? { source } : {}),
            assetSources: sources.join('\n'), assetCount: sources.length,
            recoveryAttempted: pending.details.recoveryAttempted === true || safeDetails.recoveryAttempted === true,
            ...(keepMessage && pending.details.errorMessage ? { errorMessage: pending.details.errorMessage } : {}),
          };
          persist();
          scheduleAssetFlush();
          return;
        }
        // After transmission, suppress only evidence already represented by
        // that incident. A newly failed asset or later crash must stay visible.
        if (previous.sources.has(asset) && (kind !== 'page_crash' || previous.crashed)) return;
      }
    }
    if (sentInWindow >= 10) return;
    const { breadcrumbs: _breadcrumbs, scriptInventory: _inventory, scriptLoadEvents: _scriptEvents, unrecognizedScriptCount: _scriptCount, ...stableDetails } = safeDetails;
    const fingerprint = JSON.stringify([kind, page, stableDetails]);
    if (now - (recent.get(fingerprint) || 0) < 5000) return;
    recent.set(fingerprint, now); sentInWindow += 1;
    const id = crypto.randomUUID();
    getQueue().push({ id, kind, occurredAt: new Date(now).toISOString(), page,
      sessionId: getSessionId(), traffic: isCurrentDeviceInternal() || navigator.webdriver ? 'test' : 'customer',
      online: navigator.onLine, details: safeDetails });
    if (trackRoute && safeDetails.routeOutcome && safeDetails.routeOutcome !== 'ready') activeAsset = queue![queue!.length - 1];
    if (queue!.length > 20) queue!.shift();
    persist();
    if (assetKey && asset) {
      recentAssets.set(assetKey, { id, at: now, sources: new Set([asset]), crashed: kind === 'page_crash' });
      // Only asset failures coalesce; checkout/upload failures send immediately.
      // Persist first so a reload cannot lose an unsent incident.
      scheduleAssetFlush();
    } else void flushSiteIssues();
  } catch { /* Never throw into an upload or checkout. */ }
}
export function trackUploadIssue(event: string, details?: Record<string, unknown>): void {
  recordIssueAction(event);
  if (event === 'upload_start') { uploadStartedAt = Date.now(); return; }
  if (event === 'upload_success') { uploadStartedAt = 0; return; }
  // Keep the breadcrumb and funnel event for a file rejected by the picker.
  // A storage 413 or a rejection inside the advertised limit is still an incident.
  if (event === 'upload_error' && details?.phase === 'validation' && details.status === 413
    && details.retryable === false && typeof details.fileBytes === 'number'
    && typeof details.fileLimitBytes === 'number' && details.fileLimitBytes > 0
    && details.fileBytes > details.fileLimitBytes) return;
  if (event === 'upload_error' || event === 'upload_timeout' || event === 'upload_preview_error') {
    reportSiteIssue(event, { ...details, ...(uploadStartedAt ? { durationMs: Date.now() - uploadStartedAt } : {}) });
  }
}
export function reportPageIssue(kind: 'page_error' | 'page_crash', error: unknown, source?: string, line?: number, column?: number, componentStack?: string,
  integration?: { provider: string; method: string; phase: 'analytics_call' }) {
  try {
    const err = error instanceof Error ? error : null;
    const errorName = err && ['Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'ChunkLoadError'].includes(err.name) ? err.name : 'Error';
    // Inspect the top frame only; a recognized caller further down the stack
    // must not be promoted to the source of an unknown external/eval failure.
    const topFrame = (err?.stack || '').split('\n').find(value => /^\s*at\s|@https?:\/\//.test(value));
    const frame = topFrame && !/https?:\/\/|\beval\b|<anonymous>/.test(topFrame)
      ? topFrame.match(/(\/assets\/[A-Za-z0-9_.-]+\.js):(\d+):(\d+)/) : undefined;
    const stackFrame = topFrame && !/\beval\b|<anonymous>/.test(topFrame)
      ? topFrame.match(/(https?:\/\/[^\s)]+):(\d+):(\d+)/) : undefined;
    const script = describeScriptSource(source || stackFrame?.[1] || '', window.location.origin);
    const sourcePath = source
      ? (isFirstPartyScriptSource(source, window.location.origin) ? new URL(source, window.location.origin).pathname : undefined)
      : script?.scriptProvider === 'bof' ? script.scriptPath : frame?.[1];
    reportSiteIssue(kind, { ...integration, ...scriptDiagnosticContext(), ...script,
      scriptAttribution: script ? 'browser_source' : integration ? 'integration_call' : 'unknown',
      errorMessage: err?.message || (typeof error === 'string' ? error : 'Non-Error rejection'), stack: err?.stack, componentStack, errorName, source: sourcePath,
      recovery: /^Script error\.?$/.test(err?.message || String(error)) && !source && !stackFrame ? 'browser_details_withheld' : undefined,
      line: line || Number(stackFrame?.[2] || frame?.[2] || 0), column: column || Number(stackFrame?.[3] || frame?.[3] || 0),
      ...(isChunkFailureHandledLocally(error) ? { recovery: 'route_retry', recoveryAttempted: true } : {}),
      ...(error instanceof RouteImportTimeout ? { errorName: error.name, phase: 'route_import', stage: error.stage,
        attempt: error.attempt, timeoutMs: error.timeoutMs, durationMs: error.durationMs } : {}),
    });
  } catch { /* Error reporting itself must remain safe. */ }
}
export function isFirstPartyScriptSource(source: string, pageOrigin: string, assetBase = import.meta.env.BASE_URL): boolean {
  if (!source) return true; // Opaque reports must stay visible for investigation.
  try {
    const url = new URL(source, pageOrigin);
    if (url.origin === pageOrigin) return true;
    const assets = new URL(assetBase || '/', pageOrigin);
    return url.origin === assets.origin && /^\/assets\/[A-Za-z0-9_.-]+\.js$/.test(url.pathname);
  } catch { return false; }
}
export function installSiteIssueMonitoring() {
  if (!enabled() || installed) return;
  installed = true;
  installScriptDiagnostics();
  installAssetTrace(() => {
    // Include messages received between the first link error and the flush.
    if (activeAsset && activeAsset.page === issuePage(window.location.pathname)) {
      Object.assign(activeAsset.details, getAssetTrace());
    }
  });
  recordIssueAction('monitor_started');
  document.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target.closest('button,a,[role="button"]') : null;
    if (!target) return;
    // Record control type and safe destination, never text, input values or artwork.
    if (target instanceof HTMLAnchorElement && target.origin === window.location.origin) {
      recordIssueAction('link_clicked');
    } else {
      const knownActions: Record<string, string> = {
        'Create with AI': 'open_ai_designer', 'Upload artwork': 'choose_artwork',
        'Upload your artwork': 'choose_artwork', 'Custom size': 'choose_custom_size',
        'Inches': 'size_units_inches', 'Feet': 'size_units_feet',
        'Choose finishing': 'choose_finishing', 'Retry upload': 'retry_artwork',
        'Keep current artwork': 'keep_current_artwork', 'Checkout': 'checkout',
        'Add & design another': 'add_design_another',
      };
      const action = target.getAttribute('data-issue-action') || knownActions[(target.textContent || '').trim()];
      recordIssueAction(action && /^[a-z_]{1,60}$/.test(action) ? action : target.tagName === 'BUTTON' ? 'button_clicked' : 'control_clicked');
    }
  }, { capture: true, passive: true });
  window.addEventListener('error', event => {
    const element = event.target;
    if (!(element instanceof HTMLScriptElement || element instanceof HTMLLinkElement)) return;
    const raw = element instanceof HTMLScriptElement ? element.src : element.href;
    try {
      const url = new URL(raw);
      const base = new URL(import.meta.env.BASE_URL || '/', window.location.origin);
      if (![window.location.origin, base.origin].includes(url.origin) || !/^\/assets\/[A-Za-z0-9_.-]+\.(js|css|mjs)$/.test(url.pathname)) return;
      // Some browsers expose the failed transfer's timing. A zero size
      // can also mean cross-origin details were withheld, so keep it unknown.
      try {
        const entries = performance.getEntriesByName(url.href, 'resource');
        const timing = entries[entries.length - 1] as PerformanceResourceTiming | undefined;
        if (timing && ['script', 'link'].includes(timing.initiatorType)) {
          traceRequest(url.href, 'resource', 1, 'error', timing.responseStatus, timing.decodedBodySize || undefined);
        } else traceRequest(url.href, 'resource', 1, 'error');
      } catch { traceRequest(url.href, 'resource', 1, 'error'); }
      reportSiteIssue('page_error', { phase: 'asset_load', source: url.pathname, assetHost: url.hostname, errorMessage: RESOURCE_FAILURE_MESSAGE });
    } catch { /* Ignore non-site resources. */ }
  }, true);
  window.addEventListener('vite:preloadError', event => {
    const reason = (event as Event & { payload?: unknown }).payload;
    // Vite emits before the import rejects. Let a route claim its retry so
    // diagnostics distinguish in-page recovery from a forced document reload.
    setTimeout(() => reportPageIssue('page_error', reason), 0);
  });
  window.addEventListener('popstate', () => recordIssueAction('navigation'));

  window.addEventListener('error', event => {
    // Retain named errors from the integrations used here. An opaque error
    // remains unknown: inventory/load timing is context, never a guessed source.
    if (!(event instanceof ErrorEvent) || (!event.error && !event.message)) return;
    if (!isFirstPartyScriptSource(event.filename, window.location.origin)
      && !describeScriptSource(event.filename, window.location.origin)) return;
    reportPageIssue('page_error', event.error || event.message, event.filename, event.lineno, event.colno);
  });
  window.addEventListener('unhandledrejection', event => {
    if (!(event.reason instanceof Error && event.reason.name === 'AbortError')) reportPageIssue('page_error', event.reason);
  });
  window.addEventListener('online', () => { retries = 0; void flushSiteIssues(); });
  window.addEventListener('pagehide', () => {
    try {
      if (activeAsset && isChunkRecoveryPending()) finishAsset('reload_requested');
      else if (activeAsset && activeAsset.details.routeOutcome === 'pending') finishAsset('left');
    } catch { /* Best effort on unload. */ }
    void flushSiteIssues();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { retries = 0; void flushSiteIssues(); } });
  void flushSiteIssues();
}

