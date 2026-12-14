import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { SALES_TAX_QUERY, buildSalesTaxReport, salesTaxCsv, parseTaxYear } from '../_shared/sales-tax-report.mjs';
import { createHandler } from '../admin-sales-tax.mjs';
import auth from '../_shared/server-auth.cjs';

const now = () => new Date('2027-03-15T16:00:00Z');
const grouped = (overrides = {}) => ({ month: 1, order_count: '1', gross_sales_cents: '10000', taxable_sales_cents: '8000', tax_collected_cents: '480', invalid_order_count: '0', ...overrides });

test('2027 is the default; validate years without coercing malformed parameters', () => {
  assert.equal(parseTaxYear(), 2027);
  assert.equal(parseTaxYear('2027'), 2027);
  for (const value of ['', '2027 OR 1=1', '2027.0', '-2027', '2100', ' 2027']) assert.throws(() => parseTaxYear(value));
});

test('fills all months, uses integer cents, and distinguishes running totals, current YTD, and grand total', () => {
  const report = buildSalesTaxReport([grouped(), grouped({ month: 3, tax_collected_cents: '121' }), grouped({ month: 12, tax_collected_cents: '1' })], 2027, now());
  assert.equal(report.months.length, 12);
  assert.equal(report.months[1].orderCount, 0);
  assert.equal(report.months[1].ytdTaxCollectedCents, 480);
  assert.equal(report.months[2].ytdTaxCollectedCents, 601);
  assert.equal(report.ytd.taxCollectedCents, 601);
  assert.equal(report.total.taxCollectedCents, 602);
  assert.equal(report.total.orderCount, 3);
  assert.equal(buildSalesTaxReport([], 2027, new Date('2026-12-14T17:00:00Z')).ytd.throughMonth, 0);
  assert.equal(buildSalesTaxReport([grouped()], 2027, new Date('2028-01-01T05:00:00Z')).ytd.taxCollectedCents, 480);
  assert.equal(buildSalesTaxReport([], 2027, new Date('2027-04-01T03:59:59Z')).ytd.throughMonth, 3);
});

test('CSV has twelve months, YTD and grand total, exact two-decimal USD amounts and no locale separators', () => {
  const report = buildSalesTaxReport([grouped({ gross_sales_cents: '123456789' })], 2027, now());
  const csv = salesTaxCsv(report);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 15);
  assert.match(lines[1], /^"January 2027","1","1234567.89","80.00","4.80","4.80"$/);
  assert.match(lines[13], /2027 YTD through March/);
  assert.match(lines[14], /2027 grand total/);
  assert.match(csv, /before partial refunds/);
});

test('invalid or missing amounts fail closed instead of producing plausible filing totals', () => {
  for (const row of [grouped({ invalid_order_count: '1' }), grouped({ tax_collected_cents: null }), grouped({ month: 13 }), grouped({ gross_sales_cents: '9007199254740992' })]) {
    assert.throws(() => buildSalesTaxReport([row], 2027, now()));
  }
  assert.throws(() => buildSalesTaxReport([grouped(), grouped()], 2027, now()));
});

test('actual PostgreSQL aggregation: tax recorded at checkout, discounts, fees, partial/full refunds, payment states, test orders, and ET boundaries', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE orders (id serial primary key, created_at timestamptz, status text,
      subtotal_cents integer, total_cents integer, tax_cents integer, applied_discount_cents integer default 0,
      partial_refund_cents integer default 0, partial_refund_tax_cents integer default 0,
      is_test_order boolean default false, payment_method text default 'stripe', paypal_capture_id text,
      payment_reconciliation_status text);`);
    const insert = async (values = {}) => {
      const row = { created_at: '2027-01-15T12:00:00Z', status: 'paid', subtotal_cents: 10000, total_cents: 10601, tax_cents: 601, ...values };
      const keys = Object.keys(row);
      await db.query(`INSERT INTO orders (${keys.join(',')}) VALUES (${keys.map((_, index) => `$${index + 1}`).join(',')})`, Object.values(row));
    };
    await insert(); // deliberately not a 6% recomputation: 601 cents
    await insert({ status: 'shipped', applied_discount_cents: 2000, total_cents: 10487, tax_cents: 487, partial_refund_cents: 106, partial_refund_tax_cents: 6 }); // $20 post-tax fee
    await insert({ created_at: '2027-02-01T04:59:59Z', status: 'delivered', tax_cents: 1, subtotal_cents: 10, total_cents: 11 }); // January ET
    await insert({ created_at: '2027-02-01T05:00:00Z', status: 'fulfilled', subtotal_cents: 100, total_cents: 100, tax_cents: 0 });
    await insert({ created_at: '2028-01-01T04:59:59Z', status: 'in_production', tax_cents: 99, total_cents: 10099 }); // December ET
    await insert({ created_at: '2027-01-01T04:59:59Z' }); // outside year
    await insert({ created_at: '2028-01-01T05:00:00Z' }); // outside year
    for (const status of ['refunded', 'cancelled', 'canceled', 'failed', 'pending']) await insert({ status });
    await insert({ status: 'refunded', partial_refund_cents: 106, partial_refund_tax_cents: 6, paypal_capture_id: 'old-capture' }); // don't subtract twice or resurrect refunded
    await insert({ status: 'cancelled', paypal_capture_id: 'old-capture' });
    await insert({ is_test_order: true });
    await insert({ payment_method: 'admin_deploy_preview_test' });
    await insert({ status: 'pending', payment_method: 'paypal', paypal_capture_id: 'completed' });
    const result = await db.query(SALES_TAX_QUERY, [2027]);
    const report = buildSalesTaxReport(result.rows, 2027, now());
    assert.equal(report.total.orderCount, 6);
    assert.equal(report.months[0].orderCount, 4);
    assert.equal(report.months[0].grossSalesCents, 32010);
    assert.equal(report.months[0].taxableSalesCents, 28010);
    assert.equal(report.months[0].taxCollectedCents, 1684); // 601 + (487 - 6) + 1 + 601
    assert.equal(report.months[1].taxCollectedCents, 0);
    assert.equal(report.total.taxCollectedCents, 1783);
    // Query keeps missing tax distinguishable from a legitimate zero.
    await insert({ tax_cents: null });
    const invalid = await db.query(SALES_TAX_QUERY, [2027]);
    assert.throws(() => buildSalesTaxReport(invalid.rows, 2027, now()), /need review/);
    await db.exec('DELETE FROM orders; ALTER TABLE orders DROP COLUMN partial_refund_cents; ALTER TABLE orders DROP COLUMN partial_refund_tax_cents;');
    await insert();
    assert.equal(buildSalesTaxReport((await db.query(SALES_TAX_QUERY, [2027])).rows, 2027, now()).total.taxCollectedCents, 601);
    // Drizzle's original schema used UTC timestamps without a zone. Results
    // must stay stable even when the database session uses another time zone.
    await db.exec("DELETE FROM orders; ALTER TABLE orders ALTER COLUMN created_at TYPE timestamp USING created_at AT TIME ZONE 'UTC'; SET TIME ZONE 'America/Los_Angeles';");
    await insert({ created_at: '2027-02-01 04:59:59' });
    const utcStored = buildSalesTaxReport((await db.query(SALES_TAX_QUERY, [2027])).rows, 2027, now());
    assert.equal(utcStored.months[0].taxCollectedCents, 601);
    assert.equal(utcStored.months[1].taxCollectedCents, 0);
  } finally { await db.close(); }
});

test('endpoint requires verified admin for JSON and CSV; validates before DB; fails closed and disables caching', async () => {
  const saved = { secret: process.env.AUTH_SESSION_SECRET, url: process.env.NETLIFY_DATABASE_URL };
  process.env.AUTH_SESSION_SECRET = 'sales-tax-test-only';
  process.env.NETLIFY_DATABASE_URL = 'postgres://fixture.invalid/test';
  try {
    let calls = 0;
    const handler = createHandler(() => ({ query: async (sql, params) => { calls++; assert.equal(sql, SALES_TAX_QUERY); assert.deepEqual(params, [2027]); return [grouped()]; } }), now);
    const event = { httpMethod: 'GET', headers: {}, queryStringParameters: {} };
    for (const query of [{}, { format: 'csv' }]) assert.equal((await handler({ ...event, queryStringParameters: query })).statusCode, 401);
    const customer = auth.createSessionToken({ id: 'customer', is_admin: false });
    assert.equal((await handler({ ...event, headers: { authorization: `Bearer ${customer}` } })).statusCode, 401);
    assert.equal(calls, 0);
    event.headers.authorization = `Bearer ${auth.createSessionToken({ id: 'admin', is_admin: true })}`;
    assert.equal((await handler({ ...event, httpMethod: 'POST' })).statusCode, 405);
    assert.equal((await handler({ ...event, queryStringParameters: { year: '2027; DROP TABLE orders' } })).statusCode, 400);
    assert.equal((await handler({ ...event, queryStringParameters: { format: 'html' } })).statusCode, 400);
    assert.equal(calls, 0);
    const json = await handler(event);
    assert.equal(json.statusCode, 200);
    assert.match(json.headers['Cache-Control'], /no-store/);
    assert.equal(JSON.parse(json.body).months.length, 12);
    const csv = await handler({ ...event, queryStringParameters: { format: 'csv' } });
    assert.equal(csv.statusCode, 200);
    assert.match(csv.headers['Content-Type'], /text\/csv/);
    assert.match(csv.headers['Content-Disposition'], /bof-sales-tax-2027.csv/);
    const failed = await createHandler(() => ({ query: async () => { throw new Error('private database details'); } }))(event);
    assert.equal(failed.statusCode, 500);
    assert.doesNotMatch(failed.body, /private database details/);
    assert.equal(JSON.parse(failed.body).months, undefined);
  } finally {
    if (saved.secret === undefined) delete process.env.AUTH_SESSION_SECRET; else process.env.AUTH_SESSION_SECRET = saved.secret;
    if (saved.url === undefined) delete process.env.NETLIFY_DATABASE_URL; else process.env.NETLIFY_DATABASE_URL = saved.url;
  }
});
