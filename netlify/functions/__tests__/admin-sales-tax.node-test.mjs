import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { neonConfig } from '@neondatabase/serverless';
import { SALES_TAX_QUERY, SALES_TAX_HISTORY_QUERY, buildSalesTaxHistory, buildSalesTaxReport, salesTaxCsv, parseTaxYear } from '../_shared/sales-tax-report.mjs';
import { createHandler } from '../admin-sales-tax.mjs';
import auth from '../_shared/server-auth.cjs';
import { fileURLToPath } from 'node:url';
import { listFunction } from '@netlify/zip-it-and-ship-it';

test('Netlify classifies the deployed entrypoint as modern API v2, not Lambda compatibility', async () => {
  const entry = fileURLToPath(new URL('../admin-sales-tax.mjs', import.meta.url));
  const result = await listFunction(entry, { parseISC: true });
  assert.equal(result.runtimeAPIVersion, 2);
});

const now = () => new Date('2027-03-15T16:00:00Z');
const grouped = (overrides = {}) => ({ month: 1, order_count: '1', gross_sales_cents: '10000', taxable_sales_cents: '8000', tax_collected_cents: '480', invalid_order_count: '0', ...overrides });

test('2027 is the default; validate years without coercing malformed parameters', () => {
  assert.equal(parseTaxYear(), 2027);
  assert.equal(parseTaxYear('2027'), 2027);
  assert.equal(parseTaxYear('2100'), 2100);
  for (const value of ['', '2027 OR 1=1', '2027.0', '-2027', '10000', ' 2027']) assert.throws(() => parseTaxYear(value));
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
    const handler = createHandler(() => async (sql, params) => { calls++; if (sql === SALES_TAX_HISTORY_QUERY) { assert.deepEqual(params, []); return [{ first_order_month: '2025-10', latest_order_month: '2026-12' }]; } assert.equal(sql, SALES_TAX_QUERY); assert.deepEqual(params, [2027]); return [grouped()]; }, now);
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
    const failed = await createHandler(() => async () => { throw new Error('private database details'); })(event);
    assert.equal(failed.statusCode, 500);
    assert.doesNotMatch(failed.body, /private database details/);
    assert.equal(JSON.parse(failed.body).months, undefined);
  } finally {
    if (saved.secret === undefined) delete process.env.AUTH_SESSION_SECRET; else process.env.AUTH_SESSION_SECRET = saved.secret;
    if (saved.url === undefined) delete process.env.NETLIFY_DATABASE_URL; else process.env.NETLIFY_DATABASE_URL = saved.url;
  }
});


test('discovers the launch year, fills intervening empty years, and extends beyond 2027/current year without a fixed end year', () => {
  const history = buildSalesTaxHistory({ first_order_month: '2025-10', latest_order_month: '2026-12' }, 2027, new Date('2026-12-14T17:00:00Z'));
  assert.equal(history.firstOrderMonth, '2025-10');
  assert.deepEqual(history.years, [2025, 2026, 2027, 2028]);
  assert.equal(buildSalesTaxHistory({ first_order_month: '2025-10', latest_order_month: '2030-02' }, 2027, now()).endYear, 2030);
  assert.equal(buildSalesTaxHistory({}, 2027, new Date('2031-01-01T05:00:00Z')).endYear, 2032);
  assert.equal(buildSalesTaxHistory({}, 2035, now()).endYear, 2035);
  assert.equal(buildSalesTaxHistory({}, 2027, now()).firstOrderMonth, null);
  for (const row of [{ first_order_month: 'invalid' }, { first_order_month: '2025-10', latest_order_month: null }, { first_order_month: '2026-12', latest_order_month: '2025-10' }]) assert.throws(() => buildSalesTaxHistory(row));
});

test('PostgreSQL history spans refunded-only months and multiple years, ignores fixtures, and exports each selected year', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE orders (created_at timestamp, status text, subtotal_cents integer, total_cents integer, tax_cents integer, is_test_order boolean default false, payment_method text default 'stripe');
      INSERT INTO orders VALUES
      ('2001-01-01','paid',100,106,6,true,'stripe'),
      ('2002-01-01','paid',100,106,6,false,'admin_deploy_preview_test'),
      ('2025-09-30 16:00:00','refunded',100,106,6,false,'stripe'),
      ('2025-10-01 04:00:00','paid',10000,10601,601,false,'stripe'),
      ('2027-01-01 05:00:00','paid',100,107,7,false,'stripe');
      SET TIME ZONE 'Asia/Tokyo';`);
    const history = buildSalesTaxHistory((await db.query(SALES_TAX_HISTORY_QUERY)).rows[0], 2027, now());
    assert.equal(history.firstOrderMonth, '2025-09');
    assert.deepEqual(history.years, [2025, 2026, 2027, 2028]);
    for (const [year, tax, count] of [[2025, 601, 1], [2026, 0, 0], [2027, 7, 1], [2028, 0, 0]]) {
      const report = buildSalesTaxReport((await db.query(SALES_TAX_QUERY, [year])).rows, year, now());
      assert.equal(report.months.length, 12);
      assert.equal(report.total.taxCollectedCents, tax);
      assert.equal(report.total.orderCount, count);
      const csv = salesTaxCsv(report);
      assert.match(csv, new RegExp(`January ${year}`));
      assert.match(csv, new RegExp(`${year} grand total`));
      if (year === 2025) assert.equal(report.months[9].taxCollectedCents, 601);
    }
    await db.exec('DELETE FROM orders;');
    assert.equal(buildSalesTaxHistory((await db.query(SALES_TAX_HISTORY_QUERY)).rows[0], 2027, now()).firstOrderMonth, null);
  } finally { await db.close(); }
});

test('authenticated endpoint applies the selected year to JSON, query parameters and CSV filename/content', async () => {
  const saved = { secret: process.env.AUTH_SESSION_SECRET, url: process.env.NETLIFY_DATABASE_URL };
  process.env.AUTH_SESSION_SECRET = 'sales-tax-selected-year-test';
  process.env.NETLIFY_DATABASE_URL = 'postgres://fixture.invalid/test';
  try {
    const token = auth.createSessionToken({ id: 'admin', is_admin: true });
    for (const year of [2025, 2026, 2027, 2028, 2030]) {
      const handler = createHandler(() => async (sql, params) => {
        if (sql === SALES_TAX_HISTORY_QUERY) return [{ first_order_month: '2025-10', latest_order_month: '2026-12' }];
        assert.deepEqual(params, [year]); return [grouped({ month: 10, tax_collected_cents: 123 })];
      }, now);
      const event = { httpMethod: 'GET', headers: { authorization: `Bearer ${token}` }, queryStringParameters: { year: String(year) } };
      const json = JSON.parse((await handler(event)).body);
      assert.equal(json.year, year);
      assert.equal(json.history.firstOrderMonth, '2025-10');
      assert.equal(json.months[9].label, `October ${year}`);
      const csv = await handler({ ...event, queryStringParameters: { ...event.queryStringParameters, format: 'csv' } });
      assert.equal(csv.statusCode, 200);
      assert.match(csv.headers['Content-Disposition'], new RegExp(`bof-sales-tax-${year}.csv`));
      assert.match(csv.body, new RegExp(`October ${year}`));
      assert.match(csv.body, new RegExp(`${year} grand total`));
    }
  } finally {
    if (saved.secret === undefined) delete process.env.AUTH_SESSION_SECRET; else process.env.AUTH_SESSION_SECRET = saved.secret;
    if (saved.url === undefined) delete process.env.NETLIFY_DATABASE_URL; else process.env.NETLIFY_DATABASE_URL = saved.url;
  }
});


test('installed Neon HTTP driver returns complete history, monthly reports and CSV from production-shaped rows', async () => {
  const saved = { secret: process.env.AUTH_SESSION_SECRET, url: process.env.NETLIFY_DATABASE_URL, fetch: neonConfig.fetchFunction };
  const db = new PGlite();
  process.env.AUTH_SESSION_SECRET = 'sales-tax-real-driver-test';
  process.env.NETLIFY_DATABASE_URL = 'postgresql://fixture:fixture@fixture.invalid/test';
  const queries = [];
  try {
    // Production uses timestamptz and has nullable status/payment/test/discount
    // fields. These are synthetic amounts, not copies of customer records.
    await db.exec(`CREATE TABLE orders (id uuid PRIMARY KEY, created_at timestamptz, status varchar,
      subtotal_cents integer NOT NULL, total_cents integer NOT NULL, tax_cents integer NOT NULL,
      applied_discount_cents integer, partial_refund_cents integer NOT NULL DEFAULT 0,
      partial_refund_tax_cents integer NOT NULL DEFAULT 0, is_test_order boolean, payment_method text,
      paypal_capture_id text, payment_reconciliation_status text);
      INSERT INTO orders (id, created_at, status, subtotal_cents, total_cents, tax_cents) VALUES
        ('00000000-0000-4000-8000-000000000001', '2025-10-01T04:00:00Z', 'paid', 10, 11, 1),
        ('00000000-0000-4000-8000-000000000002', '2026-12-14T16:00:00Z', 'shipped', 10000, 10601, 601),
        ('00000000-0000-4000-8000-000000000003', NULL, 'paid', 10000, 10601, 601);
      UPDATE orders SET partial_refund_cents = 106, partial_refund_tax_cents = 6
        WHERE id = '00000000-0000-4000-8000-000000000002';`);
    // Keep the actual installed Neon factory/query implementation. Only its
    // HTTP transport is local: execute the exact SQL against real PostgreSQL
    // semantics, then serialize the Neon wire response (text cells + OIDs).
    neonConfig.fetchFunction = async (_url, options) => {
      const { query, params } = JSON.parse(options.body);
      queries.push({ query, params });
      assert.ok([SALES_TAX_HISTORY_QUERY, SALES_TAX_QUERY].includes(query));
      const result = await db.query(query, params);
      return new Response(JSON.stringify({ command: 'SELECT', fields: result.fields,
        rowCount: result.rows.length,
        rows: result.rows.map(row => result.fields.map(field => row[field.name] == null ? null : String(row[field.name]))),
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const handler = createHandler(undefined, () => new Date('2026-12-15T01:30:00Z'));
    const headers = { authorization: `Bearer ${auth.createSessionToken({ id: 'admin', is_admin: true })}` };
    for (const [year, count, tax] of [[2025, 1, 1], [2026, 1, 595], [2027, 0, 0], [2028, 0, 0]]) {
      const event = { httpMethod: 'GET', headers, queryStringParameters: { year: String(year) } };
      const response = await handler(event);
      assert.equal(response.statusCode, 200, response.body);
      const report = JSON.parse(response.body);
      assert.deepEqual(report.history.years, [2025, 2026, 2027, 2028]);
      assert.equal(report.history.firstOrderMonth, '2025-10');
      assert.equal(report.history.latestOrderMonth, '2026-12');
      assert.equal(report.months.length, 12);
      assert.equal(report.total.orderCount, count);
      assert.equal(report.total.taxCollectedCents, tax);
      const csv = await handler({ ...event, queryStringParameters: { ...event.queryStringParameters, format: 'csv' } });
      assert.equal(csv.statusCode, 200, csv.body);
      assert.equal(csv.body, salesTaxCsv(report));
      assert.match(csv.headers['Content-Disposition'], new RegExp(`bof-sales-tax-${year}.csv`));
    }
    assert.equal(queries.length, 16); // history + report, JSON + CSV, four years
    assert.deepEqual(queries.filter(({ query }) => query === SALES_TAX_QUERY).map(({ params }) => params),
      [['2025'], ['2025'], ['2026'], ['2026'], ['2027'], ['2027'], ['2028'], ['2028']]);
  } finally {
    neonConfig.fetchFunction = saved.fetch;
    if (saved.secret === undefined) delete process.env.AUTH_SESSION_SECRET; else process.env.AUTH_SESSION_SECRET = saved.secret;
    if (saved.url === undefined) delete process.env.NETLIFY_DATABASE_URL; else process.env.NETLIFY_DATABASE_URL = saved.url;
    await db.close();
  }
});
