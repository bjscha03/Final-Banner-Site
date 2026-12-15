import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

// Public script GETs only. Never execute vendor code here or send analytics.
const origin = 'https://bannersonthefly.com';
const directory = process.env.SCRIPT_AUDIT_DIR || '/tmp/bof-landing-script-audit';
const scripts = [
  ['bof_bundle', 'https://6b18f963c1a1ff7c0d084c46--bannersonthefly.netlify.app/assets/index-Dw9gNMbY.js'],
  ['google_tag', 'https://www.googletagmanager.com/gtag/js?id=G-2TQ6JYYZV7'],
  ['clarity', 'https://www.clarity.ms/tag/vb952a5v2f'],
  ['meta_pixel', 'https://connect.facebook.net/en_US/fbevents.js'],
  ['contentsquare', 'https://t.contentsquare.net/uxa/f68a18990d1b7.js'],
  ['linkedin', 'https://snap.licdn.com/li.lms-analytics/insight.min.js'],
];
await mkdir(directory, { recursive: true });
const results = await Promise.all(scripts.map(async ([provider, src]) => {
  const url = new URL(src);
  try {
    const response = await fetch(src, { headers: { Origin: origin }, signal: AbortSignal.timeout(20_000) });
    const body = Buffer.from(await response.arrayBuffer());
    const allowOrigin = response.headers.get('access-control-allow-origin');
    const blocked = response.headers.has('x-openai-site-blocked');
    if (response.ok) await writeFile(`${directory}/${provider}.js`, body);
    return { provider, host: url.hostname, path: url.pathname, status: response.status,
      allowOrigin, allowCredentials: response.headers.get('access-control-allow-credentials'),
      contentType: response.headers.get('content-type'), bytes: body.length,
      sha256: createHash('sha256').update(body).digest('hex'),
      anonymousCors: response.ok && !blocked && (allowOrigin === '*' || allowOrigin === origin),
      ...(blocked ? { unavailable: 'execution_environment_network_policy' } : {}),
    };
  } catch (error) {
    return { provider, host: url.hostname, path: url.pathname, unavailable: error.cause?.code || error.name };
  }
}));
await writeFile(`${directory}/report.json`, JSON.stringify({ checkedAt: new Date().toISOString(), origin, results }, null, 2));
console.log(JSON.stringify(results, null, 2));
