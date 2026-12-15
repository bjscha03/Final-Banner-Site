import { neon } from '@neondatabase/serverless';
import { withLambda } from '@netlify/aws-lambda-compat';
import auth from './_shared/server-auth.cjs';
import { parseTaxYear, SALES_TAX_QUERY, SALES_TAX_HISTORY_QUERY, buildSalesTaxHistory, buildSalesTaxReport, salesTaxCsv } from './_shared/sales-tax-report.mjs';

const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store, max-age=0', 'X-Content-Type-Options': 'nosniff' };
const reply = (statusCode, body) => ({ statusCode, headers, body: JSON.stringify(body) });

export function createHandler(connect = neon, clock = () => new Date()) {
  return async event => {
    const session = auth.requireAdmin(event);
    if (!session.ok) return session.response;
    if (event.httpMethod !== 'GET') return { ...reply(405, { error: 'Method not allowed' }), headers: { ...headers, Allow: 'GET' } };
    const params = event.queryStringParameters || Object.fromEntries(new URLSearchParams(event.rawQuery || ''));
    let year;
    try { year = parseTaxYear(params.year); } catch (error) { return reply(400, { error: error.message }); }
    if (params.format && !['json', 'csv'].includes(params.format)) return reply(400, { error: 'Format must be json or csv.' });
    const url = process.env.NETLIFY_DATABASE_URL || process.env.DATABASE_URL;
    if (!url) return reply(503, { error: 'Order database is not configured. No report was generated.' });
    try {
      const sql = connect(url);
      const generatedAt = clock();
      const historyRows = await sql.query(SALES_TAX_HISTORY_QUERY, []);
      const history = buildSalesTaxHistory(historyRows[0], year, generatedAt);
      const rows = await sql.query(SALES_TAX_QUERY, [year]);
      const report = { ...buildSalesTaxReport(rows, year, generatedAt), history };
      if (params.format === 'csv') return { statusCode: 200,
        headers: { ...headers, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="bof-sales-tax-${year}.csv"` },
        body: salesTaxCsv(report) };
      return reply(200, report);
    } catch (error) {
      console.error('[admin-sales-tax] report failed', { code: error?.code || 'REPORT_ERROR' });
      return reply(500, { error: 'Unable to generate a complete sales tax report. Check order amounts and retry. No totals or export are available.' });
    }
  };
}
// A named `handler` export makes Netlify select Lambda compatibility mode,
// even alongside a modern default export, reintroducing the 4 KB env limit.
const handler = createHandler();
export default withLambda(handler);
