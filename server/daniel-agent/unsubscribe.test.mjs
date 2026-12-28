import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unsubscribeToken, verifyUnsubscribeToken, unsubscribeUrl, listUnsubscribeHeaders } from './unsubscribe.mjs';

const env = { DANIEL_PROMO_SIGNING_SECRET: 'test-secret', DANIEL_ALLOWED_HOST: 'bannersonthefly.com' };

test('token round-trips and is address-bound and case-insensitive', () => {
  const t = unsubscribeToken('Owner@Example.com', env);
  assert.equal(verifyUnsubscribeToken('owner@example.com', t, env), true);
  assert.equal(verifyUnsubscribeToken('other@example.com', t, env), false);
  assert.equal(verifyUnsubscribeToken('owner@example.com', t.slice(0, -2) + 'xx', env), false);
  assert.equal(verifyUnsubscribeToken('owner@example.com', '', env), false);
});

test('url and one-click headers are well formed', () => {
  const url = unsubscribeUrl('Owner@Example.com', env);
  assert.ok(url.startsWith('https://bannersonthefly.com/api/daniel/unsubscribe?e=owner%40example.com&t='));
  const h = listUnsubscribeHeaders('owner@example.com', env);
  assert.ok(h['List-Unsubscribe'].startsWith('<https://'));
  assert.equal(h['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
});

test('the Netlify API wildcard delegates only the signed unsubscribe path, without a CRM session', async t => {
  const { default: route } = await import('../../netlify/functions/daniel-api.mjs');
  const { default: direct } = await import('../../netlify/functions/daniel-unsubscribe.mjs');
  const prior = globalThis.Netlify;
  const mock = { ...env, DANIEL_DATABASE_URL:'postgres://test:test@localhost.invalid/isolated' };
  globalThis.Netlify = {env:{get:key=>mock[key] ?? ''}};
  t.after(()=>{ if(prior===undefined) delete globalThis.Netlify; else globalThis.Netlify=prior; });
  const url = unsubscribeUrl('owner@example.com', env);
  const ctx = {deploy:{context:'production'}};
  for(const fn of [route,direct]) {
    const get = await fn(new Request(url+'&ignore=discard'),ctx);
    assert.equal(get.status,200);
    const html = await get.text();
    assert.match(html,/Unsubscribe me/);
    assert.doesNotMatch(html,/discard/);
    assert.equal(get.headers.get('referrer-policy'),'no-referrer');
    assert.equal((await fn(new Request(url.replace('owner%40','other%40'),{method:'POST'}),ctx)).status,400);
    assert.equal((await fn(new Request(url.replace('bannersonthefly.com','example.test')),ctx)).status,404);
    assert.equal((await fn(new Request(url,{method:'DELETE'}),ctx)).status,405);
  }
  for (const path of ['controls','data','unsubscribe/settings']) {
    const resp=await route(new Request(url.replace('/unsubscribe?', '/'+path+'?')),ctx);
    assert.equal(resp.status,401);
  }
});
