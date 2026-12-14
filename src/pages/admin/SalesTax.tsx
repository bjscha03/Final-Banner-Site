import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Download, RefreshCw } from 'lucide-react';
import Layout from '@/components/Layout';
import { Button } from '@/components/ui/button';
import { useAuth, isAdmin } from '@/lib/auth';
import { adminFetch } from '@/lib/serverAuth';

type Amounts = { orderCount: number; grossSalesCents: number; taxableSalesCents: number; taxCollectedCents: number };
type Month = Amounts & { month: number; label: string; ytdTaxCollectedCents: number };
type Report = { year: number; generatedAt: string; timeZone: string; months: Month[]; total: Amounts; ytd: Amounts & { throughMonth: number } };
const YEAR = 2027;
const usd = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);

export default function SalesTax() {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exportError, setExportError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [revision, setRevision] = useState(0);
  const allowed = Boolean(user && isAdmin(user));
  useEffect(() => {
    if (!authLoading && !allowed) navigate('/admin/setup', { replace: true });
  }, [authLoading, allowed, navigate]);
  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    setLoading(true); setError(''); setReport(null); setExportError('');
    adminFetch(`/.netlify/functions/admin-sales-tax?year=${YEAR}`, { signal: controller.signal })
      .then(async response => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || 'Unable to load the report.');
        if (!controller.signal.aborted) setReport(body);
      }).catch(error => { if (!controller.signal.aborted) setError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [allowed, revision]);
  const download = useCallback(async () => {
    setExporting(true); setExportError('');
    try {
      const response = await adminFetch(`/.netlify/functions/admin-sales-tax?year=${YEAR}&format=csv`);
      if (!response.ok) { const body = await response.json(); throw new Error(body.error || 'Export failed.'); }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url; link.download = `bof-sales-tax-${YEAR}.csv`;
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { setExportError(error instanceof Error ? error.message : 'Export failed. Please retry.'); }
    finally { setExporting(false); }
  }, []);
  if (authLoading || !allowed) return <Layout><main className="container mx-auto p-8" role="status">Checking admin access…</main></Layout>;
  const cells = (amounts: Amounts) => <><td className="p-4 text-right tabular-nums">{amounts.orderCount.toLocaleString()}</td><td className="p-4 text-right tabular-nums">{usd(amounts.grossSalesCents)}</td><td className="p-4 text-right tabular-nums">{usd(amounts.taxableSalesCents)}</td><td className="p-4 text-right font-semibold tabular-nums">{usd(amounts.taxCollectedCents)}</td></>;
  return <Layout><main className="container mx-auto max-w-7xl px-4 py-8">
    <Link to="/admin/orders" className="mb-6 inline-flex items-center gap-2 text-sm text-blue-800"><ArrowLeft className="h-4 w-4" />Back to orders</Link>
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div><p className="text-sm font-semibold uppercase tracking-wide text-slate-500">Admin · Tax year {YEAR}</p><h1 className="mt-1 text-3xl font-bold text-slate-900">Sales Tax</h1><p className="mt-2 text-slate-600">Monthly totals from recorded checkout amounts. All amounts in USD.</p></div>
      <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={loading || exporting} onClick={() => setRevision(value => value + 1)}><RefreshCw className="mr-2 h-4 w-4" />Refresh</Button><Button disabled={!report || loading || exporting} onClick={download}><Download className="mr-2 h-4 w-4" />{exporting ? 'Exporting…' : 'Export CSV'}</Button></div>
    </div>
    {typeof window !== 'undefined' && window.location.hostname.startsWith('deploy-preview-') && <p role="status" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-950">Deploy Preview — isolated test database. These totals are not production tax records.</p>}
    <section aria-label="Report calculation details" className="mb-6 rounded-xl border border-slate-200 bg-slate-50 p-5 text-sm leading-6 text-slate-700">
      <p><strong>Sales tax collected</strong> sums each order’s saved tax, less its recorded partial-refund tax. Rates are never recalculated. Fully refunded and cancelled orders, test orders, and unpaid orders are excluded.</p>
      <p className="mt-2"><strong>Gross sales</strong> are before discounts and partial refunds, excluding tax and including service fees. <strong>Taxable sales</strong> are the saved checkout subtotal less the saved discount, before partial refunds; post-tax service fees are excluded. Partial-refund records do not identify the taxable merchandise returned, so no taxable refund base is estimated.</p>
      <p className="mt-2">Months use the order’s creation date in Eastern Time (America/New_York). Refunds adjust the original order month using the current saved refund record; a later refund can change an earlier month. This report reflects refunds recorded in the order system.</p>
    </section>
    {loading && <p role="status" className="py-12 text-center text-slate-600">Loading {YEAR} sales tax…</p>}
    {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-5 text-red-800"><p>{error}</p><Button className="mt-3" variant="outline" onClick={() => setRevision(value => value + 1)}>Retry report</Button></div>}
    {exportError && <p role="alert" className="mb-4 text-red-800">{exportError}</p>}
    {report && <>
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border bg-white p-5"><p className="text-sm text-slate-500">{YEAR} YTD tax collected</p><p className="mt-2 text-2xl font-bold text-slate-900">{usd(report.ytd.taxCollectedCents)}</p><p className="mt-1 text-xs text-slate-500">{report.ytd.throughMonth === 0 ? `${YEAR} has not started` : `Through ${report.months[report.ytd.throughMonth - 1].label}`}</p></div>
        <div className="rounded-xl border bg-white p-5"><p className="text-sm text-slate-500">{YEAR} grand total tax collected</p><p className="mt-2 text-2xl font-bold text-slate-900">{usd(report.total.taxCollectedCents)}</p></div>
        <div className="rounded-xl border bg-white p-5"><p className="text-sm text-slate-500">Included orders · {YEAR}</p><p className="mt-2 text-2xl font-bold text-slate-900">{report.total.orderCount.toLocaleString()}</p></div>
      </div>
      {report.total.orderCount === 0 && <p role="status" className="mb-4 text-sm text-slate-600">No eligible orders for {YEAR}. All twelve months are shown below.</p>}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white" role="region" aria-label="Monthly sales tax report" tabIndex={0}>
        <table className="w-full min-w-[880px] text-sm"><caption className="sr-only">{YEAR} monthly sales tax, with a running YTD tax total. See report calculation details above for refund and sales definitions.</caption><thead className="bg-slate-100 text-slate-600"><tr><th scope="col" className="p-4 text-left">Month</th>{['Order count', 'Gross sales', 'Taxable sales', 'Sales tax collected', 'YTD tax collected'].map(label => <th scope="col" key={label} className="p-4 text-right">{label}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">{report.months.map(row => <tr key={row.month} className="hover:bg-slate-50"><th scope="row" className="p-4 text-left font-medium text-slate-800">{row.label}</th>{cells(row)}<td className="p-4 text-right tabular-nums text-slate-600">{usd(row.ytdTaxCollectedCents)}</td></tr>)}</tbody>
          <tfoot className="border-t-2 border-slate-300 bg-slate-50 font-bold"><tr><th scope="row" className="p-4 text-left">{YEAR} YTD</th>{cells(report.ytd)}<td className="p-4 text-right tabular-nums">{usd(report.ytd.taxCollectedCents)}</td></tr><tr className="bg-slate-900 text-white"><th scope="row" className="p-4 text-left">{YEAR} grand total</th>{cells(report.total)}<td className="p-4 text-right tabular-nums">{usd(report.total.taxCollectedCents)}</td></tr></tfoot>
        </table>
      </div><p className="mt-4 text-xs text-slate-500">Generated {new Date(report.generatedAt).toLocaleString('en-US', { timeZone: report.timeZone })} ET. CSV export generates a fresh report from the same calculation.</p>
    </>}
  </main></Layout>;
}
