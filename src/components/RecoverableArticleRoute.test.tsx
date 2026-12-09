// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { recoverableArticleRoute } from './RecoverableArticleRoute';
import { loadRouteWithRecovery } from '@/lib/routeImportRecovery';
import { reloadLatestVersion } from '@/lib/chunkRecovery';
import { reportPageIssue } from '@/lib/siteIssueReporter';

vi.mock('@/components/Layout', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/lib/routeImportRecovery', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/routeImportRecovery')>(), loadRouteWithRecovery: vi.fn(),
}));
vi.mock('@/lib/chunkRecovery', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/chunkRecovery')>(), reloadLatestVersion: vi.fn(),
}));
vi.mock('@/lib/siteIssueReporter', () => ({ recordIssueAction: vi.fn(), reportPageIssue: vi.fn() }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement;
async function render(children: React.ReactNode) {
  container = document.createElement('div');
  root = createRoot(container);
  await act(async () => { root!.render(children); });
}
afterEach(() => { if (root) act(() => root!.unmount()); root = undefined; vi.clearAllMocks(); vi.restoreAllMocks(); });

it('contains an exhausted module failure, reports a handled error and reloads only on a click', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const error = new TypeError('Failed to fetch dynamically imported module: /assets/BlogPostPage-test.js');
  vi.mocked(loadRouteWithRecovery).mockRejectedValue(error);
  const Article = recoverableArticleRoute(vi.fn());
  await render(<MemoryRouter><Article /></MemoryRouter>);
  expect(container.querySelector('h1')?.textContent).toBe('We couldn’t load the article');
  expect(reportPageIssue).toHaveBeenCalledWith('page_error', error);
  expect(reloadLatestVersion).not.toHaveBeenCalled();
  expect(container.querySelector('a')?.getAttribute('href')).toBe('/');
  act(() => container.querySelector('button')!.click());
  expect(reloadLatestVersion).toHaveBeenCalledOnce();
});

it('renders a recovered article without displaying the error state', async () => {
  vi.mocked(loadRouteWithRecovery).mockResolvedValue({ default: () => <h1>Recovered article</h1> });
  const Article = recoverableArticleRoute(vi.fn());
  await render(<MemoryRouter><Article /></MemoryRouter>);
  expect(container.querySelector('h1')?.textContent).toBe('Recovered article');
  expect(container.querySelector('button')).toBeNull();
  expect(reportPageIssue).not.toHaveBeenCalled();
});

it('does not disguise an application error as a connection failure', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const error = new SyntaxError('Invalid article code');
  vi.mocked(loadRouteWithRecovery).mockRejectedValue(error);
  class OuterBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    render() { return this.state.failed ? <h1>Application error</h1> : this.props.children; }
  }
  const Article = recoverableArticleRoute(vi.fn());
  await render(<MemoryRouter><OuterBoundary><Article /></OuterBoundary></MemoryRouter>);
  expect(container.querySelector('h1')?.textContent).toBe('Application error');
  expect(container.textContent).not.toContain('We couldn’t load the article');
  expect(reportPageIssue).not.toHaveBeenCalled();
});
