import { randomUUID } from 'node:crypto';

// Run against a deployed origin, e.g. node scripts/verify-hosted-build-assets.mjs https://example.netlify.app
if (!process.argv[2]) throw new Error('Supply the deployed site URL.');
const origin = new URL(process.argv[2]).origin;
const request = (path, method) => fetch(new URL(path, origin), {
  method,
  redirect: 'error',
  signal: AbortSignal.timeout(30_000),
});

const home = await request('/', 'GET');
if (home.status !== 200) throw new Error(`Homepage returned HTTP ${home.status}`);
const html = await home.text();
// The storefront can pin asset URLs to a deploy permalink. Use the paths actually
// in its HTML and probe the requested origin so the alias is tested when supplied.
const assetPaths = [...html.matchAll(/<(?:script|link)\b[^>]*?\s(?:src|href)=["']([^"']+)["']/gi)]
  .map(([, href]) => new URL(href, origin).pathname)
  .filter(path => path.startsWith('/assets/'));

let failures = 0;
async function check(path, method, missing, contentType) {
  try {
    const response = await request(path, method);
    const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const cache = response.headers.get('cache-control') || '';
    const directives = cache.toLowerCase().split(',').map(value => value.trim());
    const body = await response.text();
    const bodyOK = method === 'HEAD'
      ? body.length === 0
      : body.trim().length > 0 && !/^\s*(?:<!doctype\s+html|<html\b)/i.test(body);
    const cacheOK = missing
      ? directives.includes('no-store') && !directives.includes('immutable')
      : directives.includes('immutable') && directives.includes('max-age=31536000') && !directives.includes('no-store');
    const ok = response.status === (missing ? 404 : 200) && contentType.test(type) && cacheOK && bodyOK;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${method} ${path} — ${response.status}, ${type}, ${cache}`);
    if (!ok) failures++;
  } catch (error) {
    console.error(`FAIL ${method} ${path} — ${error.message}`);
    failures++;
  }
}

console.log(`Checking ${origin}`);
const checks = [];
for (const [extension, type] of [['js', /^(?:text|application)\/javascript$/], ['css', /^text\/css$/]]) {
  const realPath = assetPaths.find(path => path.endsWith(`.${extension}`));
  if (!realPath) throw new Error(`Homepage references no /assets/ .${extension} file`);
  for (const method of ['GET', 'HEAD']) {
    // Use independent names so a preceding GET cannot prime the HEAD response.
    checks.push(check(`/assets/Probe-${randomUUID()}.${extension}`, method, true, /^text\/plain$/));
    checks.push(check(realPath, method, false, type));
  }
}
await Promise.all(checks);
process.exitCode = failures ? 1 : 0;
