// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { recoverableRoute } from './RecoverableRoute';
import { ROUTE_IMPORT_TIMEOUT_MS } from '@/lib/routeImportRecovery';
import { recordIssueAction, reportPageIssue } from '@/lib/siteIssueReporter';
vi.mock('@/components/Layout', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/lib/siteIssueReporter', () => ({ recordIssueAction: vi.fn(), reportPageIssue: vi.fn() }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement; let root: Root;
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); host = document.createElement('div'); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); });

it('renders a route that finishes after all wait deadlines instead of stranding the retry screen', async () => {
  let finish!: (module: { default: React.ComponentType }) => void;
  const pending = new Promise<{ default: React.ComponentType }>(resolve => { finish = resolve; });
  const Route = recoverableRoute(() => pending);
  await act(async () => { root.render(<MemoryRouter><Route /></MemoryRouter>); });
  await act(async () => { await vi.advanceTimersByTimeAsync(3 * ROUTE_IMPORT_TIMEOUT_MS + 1000); });
  expect(host.textContent).toContain('We couldn’t load the banner designer');
  expect(reportPageIssue).toHaveBeenCalledOnce();
  await act(async () => { finish({ default: () => <h1>Designer ready</h1> }); });
  expect(host.querySelector('h1')?.textContent).toBe('Designer ready');
  expect(host.querySelector('button')).toBeNull();
  expect(vi.mocked(recordIssueAction).mock.calls.filter(([event]) => event === 'route_import_ready')).toHaveLength(1);
});

it('accepts an earlier pending attempt and cancels newer retry work', async () => {
  let finish!: (module: { default: React.ComponentType }) => void;
  const first = new Promise<{ default: React.ComponentType }>(resolve => { finish = resolve; });
  const load = vi.fn().mockReturnValueOnce(first).mockImplementation(() => new Promise(() => {}));
  const Route = recoverableRoute(load);
  await act(async () => { root.render(<MemoryRouter><Route /></MemoryRouter>); });
  await act(async () => { await vi.advanceTimersByTimeAsync(ROUTE_IMPORT_TIMEOUT_MS + 500); });
  expect(load).toHaveBeenCalledTimes(2);
  await act(async () => { finish({ default: () => <h1>Designer ready</h1> }); });
  await act(async () => { await vi.advanceTimersByTimeAsync(100_000); });
  expect(host.querySelector('h1')?.textContent).toBe('Designer ready');
  expect(load).toHaveBeenCalledTimes(2);
  expect(reportPageIssue).not.toHaveBeenCalled();
});

it('ignores a late success after the customer leaves the route', async () => {
  let finish!: (module: { default: React.ComponentType }) => void;
  const pending = new Promise<{ default: React.ComponentType }>(resolve => { finish = resolve; });
  const load = vi.fn(() => pending); const Route = recoverableRoute(load);
  await act(async () => { root.render(<MemoryRouter><Route /></MemoryRouter>); });
  await act(async () => { root.render(<h1>Another page</h1>); });
  await act(async () => { finish({ default: () => <h1>Stale designer</h1> }); await vi.advanceTimersByTimeAsync(100_000); });
  expect(host.querySelector('h1')?.textContent).toBe('Another page');
  expect(load).toHaveBeenCalledOnce();
  expect(recordIssueAction).not.toHaveBeenCalledWith('route_import_ready');
  expect(reportPageIssue).not.toHaveBeenCalled();
});

it('loads normally without a timeout report or remaining retry work', async () => {
  const load = vi.fn().mockResolvedValue({ default: () => <h1>Designer ready</h1> });
  const Route = recoverableRoute(load);
  await act(async () => { root.render(<MemoryRouter><Route /></MemoryRouter>); await vi.advanceTimersByTimeAsync(100_000); });
  expect(host.querySelector('h1')?.textContent).toBe('Designer ready');
  expect(load).toHaveBeenCalledOnce();
  expect(reportPageIssue).not.toHaveBeenCalled();
});
