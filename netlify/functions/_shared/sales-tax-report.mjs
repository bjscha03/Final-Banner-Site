export const REPORT_TIME_ZONE = 'America/New_York';
export const DEFAULT_TAX_YEAR = 2027;
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function parseTaxYear(value) {
  if (value === undefined || value === null) return DEFAULT_TAX_YEAR;
  if (!/^[2-9]\d{3}$/.test(String(value))) throw new Error('Year must be between 2000 and 9999.');
  return Number(value);
}

// One row per order, no item joins, no list pagination, no rate calculation.
// JSON access tolerates optional columns on older schemas without migrations.
const ORDER_TIMES_CTE = `
WITH order_times AS (
  SELECT o.*, CASE WHEN pg_typeof(o.created_at) = 'timestamp without time zone'::regtype
    THEN (o.created_at::text || 'Z')::timestamptz
    ELSE o.created_at::timestamptz END AS report_created_at
  FROM orders o
 )`;

// Discover the complete non-test order history, including refunded/cancelled
// months. Those orders still define coverage even though their tax is excluded.
export const SALES_TAX_HISTORY_QUERY = `${ORDER_TIMES_CTE}
SELECT TO_CHAR(MIN(report_created_at AT TIME ZONE 'America/New_York'), 'YYYY-MM') AS first_order_month,
  TO_CHAR(MAX(report_created_at AT TIME ZONE 'America/New_York'), 'YYYY-MM') AS latest_order_month
FROM order_times o
WHERE LOWER(COALESCE(to_jsonb(o)->>'is_test_order', 'false')) <> 'true'
  AND LOWER(BTRIM(COALESCE(to_jsonb(o)->>'payment_method', ''))) <> 'admin_deploy_preview_test'`;

export const SALES_TAX_QUERY = `${ORDER_TIMES_CTE}, source AS (
  SELECT o.report_created_at AT TIME ZONE 'America/New_York' AS local_created_at,
    LOWER(BTRIM(COALESCE(o.status, ''))) AS status,
    o.subtotal_cents, o.total_cents, o.tax_cents,
    COALESCE((to_jsonb(o)->>'applied_discount_cents')::bigint, 0) AS discount_cents,
    COALESCE((to_jsonb(o)->>'partial_refund_cents')::bigint, 0) AS refund_cents,
    COALESCE((to_jsonb(o)->>'partial_refund_tax_cents')::bigint, 0) AS refund_tax_cents,
    LOWER(COALESCE(to_jsonb(o)->>'is_test_order', 'false')) = 'true' AS is_test,
    LOWER(BTRIM(COALESCE(to_jsonb(o)->>'payment_method', ''))) AS payment_method,
    NULLIF(BTRIM(to_jsonb(o)->>'paypal_capture_id'), '') IS NOT NULL
      OR (LOWER(to_jsonb(o)->>'payment_method') = 'paypal'
        AND LOWER(to_jsonb(o)->>'payment_reconciliation_status') = 'complete') AS paypal_paid
  FROM order_times o
  WHERE o.report_created_at >= ($1::text || '-01-01 00:00:00 America/New_York')::timestamptz
    AND o.report_created_at < (($1::integer + 1)::text || '-01-01 00:00:00 America/New_York')::timestamptz
), eligible AS (
  SELECT * FROM source
  WHERE NOT is_test AND payment_method <> 'admin_deploy_preview_test'
    AND (status IN ('paid','in_production','shipped','delivered','fulfilled')
      OR (status = 'pending' AND paypal_paid))
)
SELECT EXTRACT(MONTH FROM local_created_at)::integer AS month,
  COUNT(*) AS order_count,
  SUM(total_cents::bigint - tax_cents + discount_cents) AS gross_sales_cents,
  SUM(GREATEST(subtotal_cents::bigint - discount_cents, 0)) AS taxable_sales_cents,
  SUM(tax_cents::bigint - refund_tax_cents) AS tax_collected_cents,
  COUNT(*) FILTER (WHERE subtotal_cents IS NULL OR total_cents IS NULL OR tax_cents IS NULL
    OR subtotal_cents < 0 OR tax_cents < 0 OR total_cents < tax_cents
    OR discount_cents < 0 OR discount_cents > subtotal_cents
    OR refund_cents < 0 OR refund_cents > total_cents
    OR refund_tax_cents < 0 OR refund_tax_cents > tax_cents OR refund_tax_cents > refund_cents
  ) AS invalid_order_count
FROM eligible GROUP BY 1 ORDER BY 1`;

const totalKeys = ['orderCount', 'grossSalesCents', 'taxableSalesCents', 'taxCollectedCents'];
const zero = () => Object.fromEntries(totalKeys.map(key => [key, 0]));
const integer = value => {
  if (value === null || value === undefined || value === '') throw new Error('Missing report amount.');
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new Error('Invalid report amount.');
  return number;
};
const add = (a, b) => Object.fromEntries(totalKeys.map(key => [key, integer(a[key] + b[key])]));

export function buildSalesTaxHistory(row = {}, year = DEFAULT_TAX_YEAR, now = new Date()) {
  const firstOrderMonth = row.first_order_month ?? null;
  const latestOrderMonth = row.latest_order_month ?? null;
  for (const month of [firstOrderMonth, latestOrderMonth]) {
    if (month !== null && !/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Invalid order history month.');
  }
  if (Boolean(firstOrderMonth) !== Boolean(latestOrderMonth) || (firstOrderMonth && firstOrderMonth > latestOrderMonth)) throw new Error('Invalid order history range.');
  const currentYear = Number(new Intl.DateTimeFormat('en-US', { timeZone: REPORT_TIME_ZONE, year: 'numeric' }).format(now));
  const firstYear = firstOrderMonth ? Number(firstOrderMonth.slice(0, 4)) : DEFAULT_TAX_YEAR;
  // Include intervening empty years and at least one year beyond 2027/current
  // year. The next-year control can extend this range without a code change.
  const startYear = Math.min(firstYear, DEFAULT_TAX_YEAR, year);
  const endYear = Math.min(9999, Math.max(DEFAULT_TAX_YEAR + 1, currentYear + 1, Number(latestOrderMonth?.slice(0, 4)) || 0, year));
  return { firstOrderMonth, latestOrderMonth, startYear, endYear,
    years: Array.from({ length: endYear - startYear + 1 }, (_, index) => startYear + index) };
}

export function buildSalesTaxReport(rows, year = DEFAULT_TAX_YEAR, now = new Date()) {
  year = parseTaxYear(year);
  const byMonth = new Map();
  for (const row of rows) {
    const month = integer(row.month);
    if (month < 1 || month > 12 || byMonth.has(month)) throw new Error('Invalid report month.');
    if (integer(row.invalid_order_count) > 0) throw new Error('Order amounts need review before this report can be exported.');
    byMonth.set(month, {
      orderCount: integer(row.order_count), grossSalesCents: integer(row.gross_sales_cents),
      taxableSalesCents: integer(row.taxable_sales_cents), taxCollectedCents: integer(row.tax_collected_cents),
    });
  }
  let running = zero();
  const months = MONTHS.map((month, index) => {
    const amounts = byMonth.get(index + 1) || zero();
    running = add(running, amounts);
    return { month: index + 1, label: `${month} ${year}`, ...amounts, ytdTaxCollectedCents: running.taxCollectedCents };
  });
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: REPORT_TIME_ZONE, year: 'numeric', month: 'numeric' }).formatToParts(now);
  const currentYear = Number(parts.find(part => part.type === 'year').value);
  const currentMonth = Number(parts.find(part => part.type === 'month').value);
  const throughMonth = year < currentYear ? 12 : year > currentYear ? 0 : currentMonth;
  const ytd = months.filter(row => row.month <= throughMonth).reduce(add, zero());
  return { year, timeZone: REPORT_TIME_ZONE, generatedAt: now.toISOString(), months,
    ytd: { ...ytd, throughMonth }, total: running };
}

export function salesTaxCsv(report) {
  const money = cents => (cents / 100).toFixed(2);
  const values = row => [row.orderCount, money(row.grossSalesCents), money(row.taxableSalesCents), money(row.taxCollectedCents)];
  // Fixed labels and numeric fields only; no customer data or spreadsheet formulas.
  return [
    ['Month', 'Order count', 'Gross sales USD (before discounts and partial refunds; excluding tax)', 'Taxable sales USD (checkout base before partial refunds)', 'Sales tax collected USD (net recorded refunds)', 'YTD sales tax collected USD'],
    ...report.months.map(row => [row.label, ...values(row), money(row.ytdTaxCollectedCents)]),
    [`${report.year} YTD through ${report.ytd.throughMonth ? MONTHS[report.ytd.throughMonth - 1] : 'no months yet'}`, ...values(report.ytd), money(report.ytd.taxCollectedCents)],
    [`${report.year} grand total`, ...values(report.total), money(report.total.taxCollectedCents)],
  ].map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\r\n') + '\r\n';
}
