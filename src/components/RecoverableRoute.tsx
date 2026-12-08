import React, { useEffect, useState, type ComponentType } from 'react';
import { Link } from 'react-router-dom';
import Layout from '@/components/Layout';
import { reloadLatestVersion } from '@/lib/chunkRecovery';
import { isRecoverableRouteFailure, loadRouteWithRecovery } from '@/lib/routeImportRecovery';
import { recordIssueAction, reportPageIssue } from '@/lib/siteIssueReporter';

type RouteModule = { default: ComponentType };
type RouteState = { page?: ComponentType; error?: unknown; attempt: number };

/** Keep the import failure inside this route. Other routes, cart state and the
 * document remain usable even if all automatic attempts fail. */
export function recoverableRoute(load: () => Promise<RouteModule>) {
  return function RecoverableRoute() {
    const [state, setState] = useState<RouteState>({ attempt: 0 });

    useEffect(() => {
      const controller = new AbortController();
      let ready = false;
      setState({ attempt: 0 });
      // A deadline stops our wait, not the browser's native import. Observe
      // each original promise so a slow successful download can still open
      // the designer, even after the timeout/retry UI has appeared.
      const trackedLoad = async () => {
        const module = await load();
        if (!controller.signal.aborted && !ready) {
          ready = true;
          recordIssueAction('route_import_ready');
          setState({ page: module.default, attempt: 0 });
          // Cancel remaining retry timers/refreshes, not the loaded module.
          controller.abort();
        }
        return module;
      };
      void loadRouteWithRecovery(trackedLoad, controller.signal, attempt => {
        if (!controller.signal.aborted) setState({ attempt });
        if (attempt) recordIssueAction('route_import_retry');
      }).catch(error => {
        if (controller.signal.aborted) return;
        recordIssueAction('route_import_unavailable');
        // A load failure is recoverable UI, not an uncaught page crash. Keep
        // the evidence in the issue log rather than silently swallowing it.
        if (isRecoverableRouteFailure(error)) reportPageIssue('page_error', error);
        setState(previous => ({ ...previous, error }));
      });
      return () => controller.abort();
    }, []);

    if (state.page) { const Page = state.page; return <Page />; }
    if (state.error && !isRecoverableRouteFailure(state.error)) throw state.error;

    return (
      <Layout>
        <main className="flex min-h-[60vh] items-center justify-center bg-slate-50 px-4">
          <section className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm" aria-label="Banner designer connection">
            {state.error ? (
              <>
                <h1 className="text-2xl font-bold text-slate-950">We couldn’t load the banner designer</h1>
                <p className="mt-3 text-sm leading-6 text-slate-600">Your saved design and cart are still here. Check your connection, then reload this page to try again.</p>
                {/* Some browsers retain a rejected native module graph even
                    after a successful cache refresh. An explicit retry needs
                    a new document, not another copy of the cached rejection. */}
                <button type="button" className="mt-6 rounded-lg bg-orange-600 px-5 py-3 font-bold text-white" onClick={() => reloadLatestVersion()}>Reload page and try again</button>
              </>
            ) : (
              <p role="status" className="text-lg text-slate-700">{state.attempt ? 'Reconnecting to the banner designer…' : 'Loading the banner designer…'}</p>
            )}
            <Link to="/" className="mt-5 block text-sm underline">Back to home</Link>
          </section>
        </main>
      </Layout>
    );
  };
}
