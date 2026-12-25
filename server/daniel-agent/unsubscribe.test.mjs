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
