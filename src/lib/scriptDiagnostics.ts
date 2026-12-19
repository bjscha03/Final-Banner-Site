export type ScriptSource = { scriptProvider: string; scriptHost: string; scriptPath: string };
const vendors: Array<[string, RegExp, RegExp]> = [
  ['google_tag', /^(?:www\.)?googletagmanager\.com$/, /^\/gtag\/js$/],
  ['google_ads', /^www\.googleadservices\.com$/, /^\/pagead\/[A-Za-z0-9_./-]+\.js$/],
  ['clarity', /^(?:www\.|scripts\.)?clarity\.ms$/, /^\/(?:tag\/[A-Za-z0-9]+|[A-Za-z0-9_./-]+\.js)$/],
  ['meta_pixel', /^connect\.facebook\.net$/, /^\/(?:[a-z]{2}_[A-Z]{2}\/fbevents\.js|signals\/config\/\d+)$/],
  ['contentsquare', /^t\.contentsquare\.net$/, /^\/[A-Za-z0-9_./-]+\.js$/],
  ['linkedin', /^snap\.licdn\.com$/, /^\/li\.lms-analytics\/insight\.min\.js$/],
  ['stripe', /^js\.stripe\.com$/, /^\/(?:v3(?:\/[A-Za-z0-9_./-]*)?|[a-z]+\/stripe\.js)$/],
  ['paypal', /^(?:www\.)?paypal\.com$/, /^\/sdk\/js$/],
  ['paypal', /^www\.paypalobjects\.com$/, /^\/(?:api\/checkout\.js|web\/[A-Za-z0-9_./-]+\.js)$/],
  ['posthog', /^(?:app\.posthog\.com|[a-z-]+\.i\.posthog\.com)$/, /^\/static\/[A-Za-z0-9_./-]+\.js$/],
];

// Public executable paths only. Drop queries, credentials and customer paths.
// These rules are reused by the server when it ingests a diagnostic report.
export function describeScriptSource(source: string, pageOrigin = 'https://bannersonthefly.com'): ScriptSource | undefined {
  if (!source) return;
  try {
    const url = new URL(source, pageOrigin);
    if (!['https:', 'http:'].includes(url.protocol) || url.pathname.length > 180) return;
    if (/@|%40|%2f|%3f|%3d|(?:sk|pk|pi|cs|seti|pm)_[A-Za-z0-9_]+|password|authorization|secret/i.test(url.pathname)) return;
    const ownHost = url.origin === pageOrigin || /^(?:www\.)?bannersonthefly\.com$/.test(url.hostname)
      || /^[a-f0-9]{24}--bannersonthefly\.netlify\.app$/.test(url.hostname);
    if (ownHost && (/^\/assets\/[A-Za-z0-9_.-]+\.(?:m?js)$/.test(url.pathname)
      || url.pathname === '/bof-asset-retry.js'
      || (url.origin === pageOrigin && ['/', '/google-ads-banner', '/design', '/checkout'].includes(url.pathname)))) {
      return { scriptProvider: 'bof', scriptHost: url.hostname, scriptPath: url.pathname };
    }
    const vendor = vendors.find(([, host, path]) => host.test(url.hostname) && path.test(url.pathname));
    if (vendor) return { scriptProvider: vendor[0], scriptHost: url.hostname, scriptPath: url.pathname };
  } catch { /* Malformed sources must not break reporting. */ }
}

export function safeScriptSource(input: Record<string, unknown>): ScriptSource | undefined {
  if (typeof input.scriptHost !== 'string' || !/^[a-z0-9.-]{1,253}$/.test(input.scriptHost)
    || typeof input.scriptPath !== 'string' || !/^\/[A-Za-z0-9_./-]{0,180}$/.test(input.scriptPath)) return;
  const source = describeScriptSource(`https://${input.scriptHost}${input.scriptPath}`);
  if (source?.scriptProvider === input.scriptProvider) return source;
}

const states = ['present', 'loading', 'loaded', 'failed'] as const;
const corsModes = ['unset', 'anonymous', 'use-credentials'] as const;
type ScriptEvidence = ScriptSource & { state: typeof states[number]; cors: typeof corsModes[number]; ageMs?: number };
const scriptStates = new WeakMap<HTMLScriptElement, ScriptEvidence['state']>();
const events: Array<ScriptEvidence & { at: number }> = [];
let installed = false;

export function sanitizeScriptEvidence(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 6000) return;
  try {
    const input: unknown = JSON.parse(value);
    if (!Array.isArray(input)) return;
    return JSON.stringify(input.slice(-8).flatMap(item => {
      if (!item || typeof item !== 'object') return [];
      const source = safeScriptSource(item);
      if (!source || !states.includes(item.state) || !corsModes.includes(item.cors)) return [];
      return [{ ...source, state: item.state, cors: item.cors,
        ...(Number.isFinite(item.ageMs) && item.ageMs >= 0 && item.ageMs <= 86_400_000 ? { ageMs: Math.round(item.ageMs) } : {}) }];
    }));
  } catch { /* Reject malformed evidence. */ }
}

function observation(script: HTMLScriptElement, state: ScriptEvidence['state']): ScriptEvidence | undefined {
  const source = describeScriptSource(script.src, window.location.origin);
  if (!source || !script.src) return;
  const cors = script.crossOrigin === 'anonymous' || script.crossOrigin === 'use-credentials' ? script.crossOrigin : 'unset';
  return { ...source, state, cors };
}

export function recordScriptLoading(script: HTMLScriptElement): void {
  try {
    const entry = observation(script, 'loading');
    if (!entry) return;
    scriptStates.set(script, 'loading');
    events.push({ ...entry, at: performance.now() });
    if (events.length > 8) events.shift();
  } catch { /* Never interrupt a script load. */ }
}

export function installScriptDiagnostics(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  const observe = (event: Event) => {
    try {
      if (!(event.target instanceof HTMLScriptElement)) return;
      const state = event.type === 'load' ? 'loaded' : 'failed';
      const entry = observation(event.target, state);
      if (!entry) return;
      scriptStates.set(event.target, state);
      events.push({ ...entry, at: performance.now() });
      if (events.length > 8) events.shift();
    } catch { /* Includes browser-restricted resource events. */ }
  };
  // Observe only: no DOM interception, callback wrapping, SDK modification,
  // or changes to third-party-injected script attributes/event ordering.
  document.addEventListener('load', observe, true);
  document.addEventListener('error', observe, true);
}

export function scriptDiagnosticContext(): Record<string, unknown> {
  try {
    const scripts = Array.from(document.scripts).filter(script => script.src);
    const known = scripts.flatMap(script => {
      const entry = observation(script, scriptStates.get(script) || 'present');
      return entry ? [entry] : [];
    });
    return {
      scriptInventory: JSON.stringify(known.slice(-8)),
      scriptLoadEvents: JSON.stringify(events.map(({ at, ...entry }) => ({ ...entry, ageMs: Math.max(0, Math.round(performance.now() - at)) }))),
      unrecognizedScriptCount: scripts.length - known.length,
    };
  } catch { return {}; }
}
