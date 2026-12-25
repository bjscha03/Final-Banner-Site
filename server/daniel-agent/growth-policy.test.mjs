import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expansionDecision } from './growth-policy.mjs';

test('thin samples hold regardless of rates', () => {
  assert.equal(expansionDecision({ sends: 10, replies: 5, positive: 2 }).decision, 'hold');
});

test('metrics at or above floors scale, naming the justifying metric', () => {
  const d = expansionDecision({ sends: 100, replies: 5, positive: 2, escalations: 0 });
  assert.equal(d.decision, 'scale');
  assert.equal(d.metric, 'positiveRate');
});

test('dead segments rest instead of being defended', () => {
  const d = expansionDecision({ sends: 100, replies: 1, positive: 0, escalations: 0 });
  assert.equal(d.decision, 'rest');
  assert.equal(d.metric, 'replyRate');
});
