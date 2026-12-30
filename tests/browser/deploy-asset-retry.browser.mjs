// Run with: node --test tests/browser/deploy-asset-retry.browser.mjs
// A local HTTPS tunnel keeps all fixture traffic (including fake Stripe) on loopback.
// Clients use distinct origins and the production worker's real URL allowlist.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium, webkit } from '@playwright/test';

const site = 'shop.test';
const articlePath = '/blog/banner-grommet-spacing-guide';
const bannerPath = '/google-ads-banner';
const hosts = {
  A: 'aaaaaaaaaaaaaaaaaaaaaaaa--bannersonthefly.netlify.app',
  B: 'bbbbbbbbbbbbbbbbbbbbbbbb--bannersonthefly.netlify.app',
};
const provider = 'js.stripe.com';
const filename = (release, name) => `${name}-${release.repeat(8)}.js`;
const assets = (release, name) => '/assets/' + filename(release, name);
const statusOf = (page, name) => page.evaluate(name => window.openRoute(name), name);

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

async function serveReleases() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'bof-asset-fixture-'));
  const key = path.join(directory, 'key.pem');
  const cert = path.join(directory, 'cert.pem');
  const tunnelSockets = new Set();
  const worker = await readFile(new URL('../../public/bof-asset-retry.js', import.meta.url));
  let active = 'A';
  const calls = [];
  const failures = new Map();
  const allowedHosts = new Set([site, ...Object.values(hosts), provider]);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', key, '-out', cert, '-subj', '/CN=shop.test',
    '-addext', `subjectAltName=${[...allowedHosts].map(host => 'DNS:' + host).join(',')}`], { stdio: 'ignore' });

  const origin = https.createServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    const host = req.headers.host;
    const resource = new URL(req.url, 'https://' + host).pathname;
    const requestKey = `${req.method} ${host}${resource}`;
    calls.push(requestKey);
    const release = host === site ? active : Object.keys(hosts).find(id => hosts[id] === host);
    res.setHeader('access-control-allow-origin', '*');
    const reply = (status, type, body, cache = 'no-store') => {
      res.writeHead(status, { 'content-type': type, 'cache-control': cache });
      res.end(body);
    };
    const failure = failures.get(requestKey);
    if (failure && failure.remaining > 0) {
      failure.remaining--;
      if (failure.status === 'truncated') {
        // Fetch resolves with a 200 before the script stream fails.
        res.writeHead(200, { 'content-type': 'application/javascript', 'content-length': '4096' });
        res.write('export const release = ');
        setTimeout(() => res.destroy(), 100);
        return;
      }
      return reply(failure.status, 'text/plain', 'Fixture failure');
    }
    if (host === site && resource === '/bof-asset-retry.js') return reply(200, 'application/javascript', worker);
    if (host === site && (resource === '/' || resource === articlePath || resource === bannerPath)) {
      return reply(200, 'text/html', `<input id="draft"><main></main>
        <script type="module" src="https://${hosts[release]}${assets(release, 'entry')}"></script>`);
    }
    if (!release || !resource.endsWith('-' + release.repeat(8) + '.js')) return reply(404, 'text/plain', 'Missing in this release');
    // A keeps the old origin-only response. B models the emitted JS rules
    // checked by scripts/verify-local-build.mjs, including on OPTIONS.
    if (host === hosts.B) res.setHeader('Access-Control-Allow-Headers', '*');
    const js = body => reply(200, 'application/javascript', body, 'public, max-age=31536000, immutable');
    if (resource === assets(release, 'entry')) {
      return js(`window.openRoute = async name => {
        try {
          const route = await import('./' + name + '-${release.repeat(8)}.js');
          document.querySelector('main').textContent = route.release;
          return route.release;
        } catch { return 'rejected'; }
      };`);
    }
    if (resource === assets(release, 'article')) return js(`export { release } from './${filename(release, 'posts')}';`);
    if (resource === assets(release, 'GoogleAdsBanner')) return js(`export { release } from './${filename(release, 'AIWorkspace')}';`);
    if (resource === assets(release, 'AIWorkspace')) return js(`export const release = '${release}';`);
    if (resource === assets(release, 'BlogPostPage')) return js(`import './${filename(release, 'index')}';
      export { release } from './${filename(release, 'posts')}';`);
    if (resource === assets(release, 'index')) return js('export const ready = true;');
    if (resource === assets(release, 'posts')) return js(`export const release = '${release}';`);
    return reply(404, 'text/plain', 'Missing module');
  });
  const tlsPort = await listen(origin);
  const proxy = http.createServer((_req, res) => { res.writeHead(403); res.end(); });
  proxy.on('connect', (req, client, head) => {
    if (!allowedHosts.has(req.url.split(':')[0]) || !req.url.endsWith(':443')) { client.destroy(); return; }
    const upstream = net.connect(tlsPort, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    for (const socket of [client, upstream]) {
      tunnelSockets.add(socket);
      socket.on('close', () => tunnelSockets.delete(socket));
    }
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
  });
  const proxyPort = await listen(proxy);
  return {
    proxy: { server: 'http://127.0.0.1:' + proxyPort },
    reset(release) { active = release; calls.length = 0; failures.clear(); },
    publishB() { active = 'B'; },
    fail(host, resource, status, remaining = Infinity, method = 'GET') {
      failures.set(`${method} ${host}${resource}`, { status, remaining });
    },
    count(host, resource, method = 'GET') {
      return calls.filter(call => call === `${method} ${host}${resource}`).length;
    },
    async close() {
      for (const socket of tunnelSockets) socket.destroy();
      await Promise.all([origin, proxy].map(server => new Promise(resolve => server.close(resolve))));
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test('native module delivery across two releases', { timeout: 120_000 }, async t => {
  const fixture = await serveReleases();
  t.after(() => fixture.close());
  const browser = process.env.ASSET_TEST_BROWSER === 'webkit'
    ? await webkit.launch({ proxy: fixture.proxy })
    : await chromium.launch({
      executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
      proxy: fixture.proxy, args: ['--ignore-certificate-errors'],
    });
  t.after(() => browser.close());

  async function open(t, controlled, pathname = '/', release = 'A') {
    fixture.reset(release);
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    t.after(() => context.close());
    const page = await context.newPage();
    await page.goto('https://' + site + pathname);
    await page.waitForFunction(() => typeof window.openRoute === 'function');
    if (controlled) {
      await page.evaluate(async () => {
        await navigator.serviceWorker.register('/bof-asset-retry.js', { updateViaCache: 'none' });
        await navigator.serviceWorker.ready;
      });
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    }
    return page;
  }

  for (const controlled of [false, true]) {
    await t.test(controlled ? 'controlled page recovers a transient dependency' : 'uncontrolled page rejects the same import', async t => {
      const page = await open(t, controlled);
      await page.locator('#draft').fill('unfinished design');
      fixture.publishB();
      const docCount = fixture.count(site, '/');
      // The alias loses the old hash. A's permalink still has it.
      const aliasStatus = await page.evaluate(async url => (await fetch(url)).status, assets('A', 'posts'));
      assert.equal(aliasStatus, 404);
      fixture.fail(hosts.A, assets('A', 'posts'), 503, 1);
      assert.equal(await statusOf(page, 'article'), controlled ? 'A' : 'rejected');
      assert.equal(fixture.count(hosts.A, assets('A', 'posts')), controlled ? 2 : 1);
      assert.equal(fixture.count(hosts.B, assets('B', 'posts')), 0);
      assert.equal(await page.locator('#draft').inputValue(), 'unfinished design');
      assert.equal(fixture.count(site, '/'), docCount);
      if (controlled) {
        const newPage = await page.context().newPage();
        await newPage.goto('https://' + site);
        await newPage.waitForFunction(() => typeof window.openRoute === 'function');
        assert.equal(await statusOf(newPage, 'article'), 'B');
      }
    });
  }

  // Chromium forwards extra request headers to the worker.
  if (process.env.ASSET_TEST_BROWSER !== 'webkit') {
    for (const release of ['A', 'B']) {
      const legacy = release === 'A';
      await t.test(`a persistent worker header ${legacy ? 'blocks origin-only' : 'loads preflight-enabled'} article scripts`, async t => {
        const page = await open(t, true, articlePath, release);
        // Context-wide headers also apply to the worker's clean retry,
        // unlike page-only headers in the existing regression below.
        await page.context().setExtraHTTPHeaders({ 'Cache-Control': 'no-cache' });
        assert.equal(await statusOf(page, 'BlogPostPage'), legacy ? 'rejected' : release);
        for (const name of legacy ? ['BlogPostPage'] : ['BlogPostPage', 'posts', 'index']) {
          const file = assets(release, name);
          assert.equal(fixture.count(hosts[release], file, 'OPTIONS'), legacy ? 2 : 1);
          assert.equal(fixture.count(hosts[release], file), legacy ? 0 : 1);
        }
        assert.equal(fixture.count(site, articlePath), 1);
      });
    }

    await t.test('a rejected CORS preflight recovers the article and dependency on the original deploy', async t => {
      const page = await open(t, true);
      fixture.publishB();
      await page.setExtraHTTPHeaders({ 'Cache-Control': 'no-cache' });
      assert.equal(await statusOf(page, 'article'), 'A');
      for (const name of ['article', 'posts']) {
        assert.equal(fixture.count(hosts.A, assets('A', name), 'OPTIONS'), 1);
        assert.equal(fixture.count(hosts.A, assets('A', name)), 1);
        assert.equal(fixture.count(hosts.B, assets('B', name)), 0);
      }
      assert.equal(fixture.count(site, '/'), 1);
    });
  }

  for (const [status, requests] of [[503, 2], [404, 1]]) {
    await t.test(`persistent ${status} rejects after ${requests} request(s)`, async t => {
      const page = await open(t, true);
      fixture.fail(hosts.A, assets('A', 'posts'), status);
      assert.equal(await statusOf(page, 'article'), 'rejected');
      assert.equal(fixture.count(hosts.A, assets('A', 'posts')), requests);
    });
  }

  for (const name of ['BlogPostPage', 'posts', 'index']) {
    await t.test(`a broken 200 body for ${name} recovers on the article's original deploy`, async t => {
      const page = await open(t, true, articlePath);
      fixture.publishB();
      fixture.fail(hosts.A, assets('A', name), 'truncated', 1);
      assert.equal(await statusOf(page, 'BlogPostPage'), 'A');
      assert.equal(fixture.count(hosts.A, assets('A', name)), 2);
      assert.equal(fixture.count(hosts.B, assets('B', name)), 0);
      assert.equal(fixture.count(site, articlePath), 1);
    });
  }

  await t.test('a repeatedly interrupted article body rejects after one retry', async t => {
    const page = await open(t, true, articlePath);
    fixture.fail(hosts.A, assets('A', 'posts'), 'truncated');
    assert.equal(await statusOf(page, 'BlogPostPage'), 'rejected');
    assert.equal(fixture.count(hosts.A, assets('A', 'posts')), 2);
    assert.equal(fixture.count(site, articlePath), 1);
  });

  await t.test('interrupted 200 responses for the banner and its dependency recover before import rejects', async t => {
    const page = await open(t, true, bannerPath + '?product=banner');
    await page.locator('#draft').fill('unfinished design');
    fixture.publishB();
    const modules = ['GoogleAdsBanner', 'AIWorkspace'];
    for (const name of modules) fixture.fail(hosts.A, assets('A', name), 'truncated', 1);
    assert.equal(await statusOf(page, 'GoogleAdsBanner'), 'A');
    for (const name of modules) {
      assert.equal(fixture.count(hosts.A, assets('A', name)), 2);
      assert.equal(fixture.count(hosts.B, assets('B', name)), 0);
    }
    assert.equal(fixture.count(site, bannerPath), 1);
    assert.equal(await page.locator('#draft').inputValue(), 'unfinished design');
  });

  await t.test('a repeatedly interrupted banner dependency rejects after one retry', async t => {
    const page = await open(t, true, bannerPath);
    fixture.fail(hosts.A, assets('A', 'AIWorkspace'), 'truncated');
    assert.equal(await statusOf(page, 'GoogleAdsBanner'), 'rejected');
    assert.equal(fixture.count(hosts.A, assets('A', 'AIWorkspace')), 2);
    assert.equal(fixture.count(site, bannerPath), 1);
  });

  await t.test('does not repeat external scripts, APIs, writes or document navigations', async t => {
    const page = await open(t, true);
    const api = '/.netlify/functions/example', write = assets('A', 'write');
    const thirdParty = assets('A', 'sdk'), documentPath = assets('A', 'navigation');
    fixture.fail(site, api, 503);
    fixture.fail(site, write, 503, Infinity, 'POST');
    fixture.fail(provider, thirdParty, 503);
    fixture.fail(site, documentPath, 503);
    const result = await page.evaluate(async ({ api, write, sdk }) => [
      (await fetch(api)).status, (await fetch(write, { method: 'POST' })).status,
      await import(sdk).then(() => 'loaded', () => 'rejected'),
    ], { api, write, sdk: 'https://' + provider + thirdParty });
    assert.deepEqual(result, [503, 503, 'rejected']);
    const response = await page.goto('https://' + site + documentPath);
    assert.equal(response.status(), 503);
    assert.equal(fixture.count(site, api), 1);
    assert.equal(fixture.count(site, write, 'POST'), 1);
    assert.equal(fixture.count(provider, thirdParty), 1);
    assert.equal(fixture.count(site, documentPath), 1);
  });
});
