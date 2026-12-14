// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import SalesTax from './SalesTax';
import { buildSalesTaxReport, buildSalesTaxHistory } from '../../../netlify/functions/_shared/sales-tax-report.mjs';

const mocks = vi.hoisted(() => ({ adminFetch: vi.fn(), auth: { user: { id: 'admin', is_admin: true } as { id: string; is_admin: boolean } | null, loading: false }, navigate: vi.fn() }));
vi.mock('@/lib/serverAuth', () => ({ adminFetch: mocks.adminFetch }));
vi.mock('@/lib/auth', () => ({ useAuth: () => mocks.auth, isAdmin: (user: { is_admin: boolean }) => user.is_admin }));
vi.mock('@/components/Layout', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('react-router-dom', async importOriginal => ({ ...await importOriginal<typeof import('react-router-dom')>(), useNavigate: () => mocks.navigate }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove(); vi.restoreAllMocks(); mocks.adminFetch.mockReset(); mocks.navigate.mockReset();
  mocks.auth.user = { id: 'admin', is_admin: true };
});
async function render() {
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  await act(async () => root.render(<MemoryRouter><SalesTax /></MemoryRouter>));
}
const reportForYear = (year: number) => ({ ...buildSalesTaxReport([], year, new Date('2026-12-14T17:00:00Z')), history: buildSalesTaxHistory({ first_order_month: '2025-10', latest_order_month: '2026-12' }, year, new Date('2026-12-14T17:00:00Z')) });
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

it('shows all 2027 months, totals, calculation definitions and requests the server CSV with adminFetch', async () => {
  const report = reportForYear(2027);
  mocks.adminFetch.mockResolvedValueOnce(response(report)).mockResolvedValueOnce(new Response('Month,Order count\r\n', { headers: { 'Content-Type': 'text/csv' } }));
  const createUrl = vi.fn(() => 'blob:csv');
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await render();
  expect(mocks.adminFetch.mock.calls[0][0]).toBe('/.netlify/functions/admin-sales-tax?year=2027');
  expect(container.querySelectorAll('tbody tr')).toHaveLength(12);
  expect(container.querySelector('tfoot')?.textContent).toContain('2027 grand total');
  expect(container.textContent).toContain('No eligible orders for 2027');
  expect(container.textContent).toContain('before partial refunds');
  expect(container.textContent).toContain('2027 has not started');
  const button = Array.from(container.querySelectorAll('button')).find(button => button.textContent?.includes('Export CSV'))!;
  await act(async () => button.click());
  expect(mocks.adminFetch.mock.calls[1][0]).toBe('/.netlify/functions/admin-sales-tax?year=2027&format=csv');
  expect(createUrl).toHaveBeenCalledTimes(1);
  expect(click).toHaveBeenCalledTimes(1);
});

it('keeps failed requests visibly distinct from zero tax and disables export until retry succeeds', async () => {
  mocks.adminFetch.mockResolvedValueOnce(response({ error: 'Order amounts need review' }, 500))
    .mockResolvedValueOnce(response(buildSalesTaxReport([], 2027, new Date('2027-01-01T06:00:00Z'))));
  await render();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Order amounts need review');
  expect(container.querySelector('table')).toBeNull();
  const exportButton = Array.from(container.querySelectorAll('button')).find(button => button.textContent?.includes('Export CSV'))!;
  expect(exportButton.disabled).toBe(true);
  const retry = Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Retry report')!;
  await act(async () => retry.click());
  expect(container.querySelectorAll('tbody tr')).toHaveLength(12);
});

it('redirects non-admins without fetching or showing financial data', async () => {
  mocks.auth.user = { id: 'customer', is_admin: false };
  await render();
  expect(mocks.navigate).toHaveBeenCalledWith('/admin/setup', { replace: true });
  expect(mocks.adminFetch).not.toHaveBeenCalled();
  expect(container.querySelector('table')).toBeNull();
});


it('discovers every historical year, defaults to 2027 and switches the table and CSV to the selected year', async () => {
  mocks.adminFetch.mockResolvedValueOnce(response(reportForYear(2027)))
    .mockResolvedValueOnce(response(reportForYear(2025)))
    .mockResolvedValueOnce(new Response('Month,Order count\r\nOctober 2025,1\r\n', { headers: { 'Content-Type': 'text/csv' } }));
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:history-csv') });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
  const downloads: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { downloads.push(this.download); });
  await render();
  const select = container.querySelector('select')!;
  expect(Array.from(select.options).map(option => option.value)).toEqual(['2025', '2026', '2027', '2028']);
  expect(select.value).toBe('2027');
  expect(container.textContent).toContain('Order history begins October 2025');
  await act(async () => { select.value = '2025'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(mocks.adminFetch.mock.calls[1][0]).toBe('/.netlify/functions/admin-sales-tax?year=2025');
  expect(container.querySelectorAll('tbody tr')).toHaveLength(12);
  expect(container.querySelector('tbody')?.textContent).toContain('October 2025');
  expect(container.querySelector('tfoot')?.textContent).toContain('2025 grand total');
  const button = Array.from(container.querySelectorAll('button')).find(button => button.textContent?.includes('Export CSV'))!;
  await act(async () => button.click());
  expect(mocks.adminFetch.mock.calls[2][0]).toBe('/.netlify/functions/admin-sales-tax?year=2025&format=csv');
  expect(downloads).toEqual(['bof-sales-tax-2025.csv']);
});

it('can move forward beyond the initially advertised years without changing code', async () => {
  mocks.adminFetch.mockImplementation(async (url: string) => response(reportForYear(Number(new URL(url, 'https://example.test').searchParams.get('year')))));
  await render();
  const next = Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Next year')!;
  await act(async () => next.click());
  await act(async () => next.click());
  expect(container.querySelector('select')?.value).toBe('2029');
  expect(container.querySelector('tfoot')?.textContent).toContain('2029 grand total');
  expect(mocks.adminFetch.mock.calls.at(-1)?.[0]).toBe('/.netlify/functions/admin-sales-tax?year=2029');
});

it('discards an older year response after switching years and disables export until the current year finishes', async () => {
  let finish2025: (response: Response) => void = () => {};
  let finish2026: (response: Response) => void = () => {};
  mocks.adminFetch.mockResolvedValueOnce(response(reportForYear(2027)))
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finish2025 = resolve; }))
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finish2026 = resolve; }));
  await render();
  const select = container.querySelector('select')!;
  const change = (year: string) => act(async () => { select.value = year; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await change('2025'); await change('2026');
  const exportButton = Array.from(container.querySelectorAll('button')).find(button => button.textContent?.includes('Export CSV'))!;
  expect(exportButton.disabled).toBe(true);
  expect(container.querySelector('table')).toBeNull();
  await act(async () => finish2026(response(reportForYear(2026))));
  await act(async () => finish2025(response(reportForYear(2025))));
  expect(container.querySelector('tfoot')?.textContent).toContain('2026 grand total');
  expect(container.querySelector('tfoot')?.textContent).not.toContain('2025');
  expect(exportButton.disabled).toBe(false);
});
