'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { PGlite } = require('@electric-sql/pglite');

let db; let handler;
const checkoutKey = 'reserved-checkout-attempt-12345';
const cartId = '11111111-1111-4111-8111-111111111111';
before(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE orders (id text, checkout_idempotency_key text);
    CREATE TABLE abandoned_carts (id uuid, recovery_status text);
    CREATE TABLE discount_codes (
      id text, code text, discount_percentage numeric, discount_amount_cents integer,
      used boolean, expires_at timestamptz, single_use boolean, used_by_user_id text[],
      used_by_email text[], max_uses_per_customer integer, max_total_uses integer,
      email text, cart_id uuid, order_id text, campaign text
    );
  `);
  await db.query('INSERT INTO orders VALUES ($1, $2)', ['reserved-order', checkoutKey]);
  await db.query('INSERT INTO abandoned_carts VALUES ($1, $2)', [cartId, 'recovered']);
  for (const [code, cart] of [['RESERVED50', null], ['RECOVERY25', cartId]]) {
    await db.query(`INSERT INTO discount_codes
      (id, code, discount_percentage, used, single_use, email, cart_id, order_id)
      VALUES ($1, $2, 25, true, true, 'buyer@example.com', $3, 'reserved-order')`, [code, code, cart]);
  }
  const sql = async (strings, ...values) => (await db.query(
    strings.reduce((text, part, index) => text + (index ? `$${index}` : '') + part, ''), values,
  )).rows;
  const filename = require.resolve('../_shared/legacy/validate-discount-code.cjs');
  const realRequire = createRequire(filename);
  const module = { exports: {} };
  // Exercise the actual endpoint and shared validator against PostgreSQL;
  // only replace the external database connection and anonymous session.
  vm.runInNewContext(`(function(require,module,exports,process){${fs.readFileSync(filename, 'utf8')}\n})`,
    { console }, { filename })(name => {
    if (name === '@neondatabase/serverless') return { neon: () => sql };
    if (name === '../server-auth.cjs') return { getSession: () => null };
    return realRequire(name);
  }, module, module.exports, { env: { DATABASE_URL: 'postgresql://isolated.invalid/test' } });
  handler = module.exports.handler;
});
after(async () => { await db.close(); });
async function preflight(code, overrides = {}) {
  const result = await handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({
    code, checkoutKey, email: 'buyer@example.com', cartId, items: [], ...overrides,
  }) });
  assert.equal(result.statusCode, 200, result.body);
  return JSON.parse(result.body);
}
for (const code of ['RESERVED50', 'RECOVERY25']) {
  test(`${code}: the owning checkout can preflight its reservation repeatedly`, async () => {
    assert.equal((await preflight(code)).valid, true);
    assert.equal((await preflight(code)).valid, true);
    const stored = (await db.query('SELECT used, order_id FROM discount_codes WHERE code = $1', [code])).rows[0];
    assert.deepEqual(stored, { used: true, order_id: 'reserved-order' });
  });
  test(`${code}: missing or different checkout keys do not inherit the reservation`, async () => {
    assert.equal((await preflight(code, { checkoutKey: undefined })).valid, false);
    assert.equal((await preflight(code, { checkoutKey: 'different-checkout-attempt' })).valid, false);
  });
  test(`${code}: ownership does not bypass the recipient restriction`, async () => {
    assert.equal((await preflight(code, { email: 'other@example.com' })).valid, false);
  });
}
test('a recovery reservation still requires the matching cart', async () => {
  assert.equal((await preflight('RECOVERY25', { cartId: null })).valid, false);
  assert.equal((await preflight('RECOVERY25', { cartId: '22222222-2222-4222-8222-222222222222' })).valid, false);
});
