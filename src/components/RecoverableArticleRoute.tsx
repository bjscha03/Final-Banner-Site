import React, { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import Layout from '@/components/Layout';
import { reloadLatestVersion } from '@/lib/chunkRecovery';
import { isRecoverableRouteFailure, loadRouteWithRecovery } from '@/lib/routeImportRecovery';
import { recordIssueAction, reportPageIssue } from '@/lib/siteIssueReporter';

function ArticleConnection({ failed = false }: { failed?: boolean }) {
  return <Layout>
    <main className="flex min-h-[60vh] items-center justify-center bg-slate-50 px-4">
      <section aria-label="Article connection" className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        {failed ? <>
          <h1 className="text-2xl font-bold text-slate-950">We couldn’t load the article</h1>
          <p className="mt-3 text-sm leading-6 text-slate-600">Check your connection, then reload this page to try again. You can also return home while the article is unavailable.</p>
          <button type="button" className="mt-6 rounded-lg bg-orange-600 px-5 py-3 font-bold text-white" onClick={() => reloadLatestVersion()}>Reload page and try again</button>
        </> : <p role="status" className="text-lg text-slate-700">Loading the article…</p>}
        <Link to="/" className="mt-5 block text-sm underline">Back to home</Link>
      </section>
    </main>
  </Layout>;
}

class ArticleImportBoundary extends React.Component<{ children: ReactNode }, { error?: unknown }> {
  state: { error?: unknown } = {};
  static getDerivedStateFromError(error: unknown) { return { error }; }
  componentDidCatch(error: Error) {
    if (isRecoverableRouteFailure(error)) {
      recordIssueAction('route_import_unavailable');
      reportPageIssue('page_error', error);
    }
  }
  render() {
    if (this.state.error) {
      if (!isRecoverableRouteFailure(this.state.error)) throw this.state.error;
      return <ArticleConnection failed />;
    }
    return this.props.children;
  }
}

/** Keep Suspense on both server and client so prerendered article HTML can
 * hydrate unchanged. An effect-only loader would replace it with a spinner.
 * The lazy promise shares at most three attempts per document. A rejected
 * native module graph may be cached; only the explicit reload creates a fresh
 * document after those attempts, never navigation or an automatic reload loop.
 */
export function recoverableArticleRoute(load: () => Promise<{ default: ComponentType }>) {
  const Page = lazy(() => import.meta.env.SSR ? load() : loadRouteWithRecovery(
    load, new AbortController().signal,
    attempt => { if (attempt) recordIssueAction('route_import_retry'); },
  ).then(module => { recordIssueAction('route_import_ready'); return module; }));
  return function RecoverableArticleRoute() {
    return <ArticleImportBoundary><Suspense fallback={<ArticleConnection />}><Page /></Suspense></ArticleImportBoundary>;
  };
}
