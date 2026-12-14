// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import SalesTax from './SalesTax';
import { buildSalesTaxReport } from '../../../netlify/functions/_shared/sales-tax-report.mjs';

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
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

it('shows all 2027 months, totals, calculation definitions and requests the server CSV with adminFetch', async () => {
  const report = buildSalesTaxReport([], 2027, new Date('2026-12-14T17:00:00Z'));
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
