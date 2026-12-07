import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { adminFetch } from '@/lib/serverAuth';

type Counts = { initial: number; followup: number; final: number };
type Summary = {
  runId: string; status: 'queued' | 'running' | 'completed'; dryRun: boolean;
  ordersScanned: number; sent: Counts; wouldSend: Counts; skipped: number;
  skippedReasons: Record<string, number>; failed: number; unconfirmed: number; error?: string;
};

export default function ReviewAutomation({ onCompleted }: { onCompleted: () => void }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const sending = useRef(false);
  const completed = useRef(onCompleted);
  completed.current = onCompleted;
  const watchedRun = useRef<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await adminFetch('/.netlify/functions/review-automation', { signal: controller.signal });
        const result = await response.json();
        if (!response.ok || !result.ok) throw new Error(result.error || 'Unable to load the review run.');
        if (controller.signal.aborted) return;
        const next: Summary | null = result.summary;
        setSummary(next);
        if (next && next.status !== 'completed') {
          // Refresh order rows only for a run started here. A scheduled run
          // finishing must not disrupt an admin's scroll/detail view.
          timer = setTimeout(poll, 2500);
        } else if (next && watchedRun.current === next.runId) {
          watchedRun.current = null;
          completed.current();
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Unable to load the review run.');
      }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [refresh]);

  const run = async () => {
    if (sending.current) return;
    sending.current = true; setBusy(true); setError('');
    try {
      const response = await adminFetch('/.netlify/functions/review-automation', { method: 'POST' });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || 'Unable to start review automation.');
      setSummary(result.summary);
      watchedRun.current = result.summary.runId;
      setRefresh(value => value + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to start review automation.');
    } finally { sending.current = false; setBusy(false); }
  };

  return <section aria-label="Review email automation" className="mb-6 rounded-xl border border-indigo-200 bg-indigo-50/70 p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="font-semibold text-indigo-950">Review email automation</h2>
        <p className="mt-1 text-sm text-slate-700">Daily at 9 a.m. Eastern: delivery + 1 day, then 7 days between reminders. Review verification stays manual.</p></div>
      <Button type="button" disabled={busy} onClick={() => void run()}>{busy ? 'Starting review automation…' : 'Run review automation now'}</Button>
    </div>
    {error && <p role="alert" className="mt-3 text-sm text-red-800">{error}</p>}
    {summary && <div role="status" className="mt-3 space-y-1 text-sm text-slate-800">
      <p className="font-medium">{summary.dryRun ? 'Preview only — no emails or coupons are sent.' : 'Review automation'} {summary.status === 'completed' ? 'Run completed.' : 'Run in progress; progress is saved if you leave this page.'}</p>
      <p>Orders scanned: {summary.ordersScanned}. Sent: initial {summary.sent.initial}, follow-up {summary.sent.followup}, final {summary.sent.final}. Skipped: {summary.skipped}. Failed: {summary.failed}.</p>
      {summary.dryRun && <p>Would send: initial {summary.wouldSend.initial}, follow-up {summary.wouldSend.followup}, final {summary.wouldSend.final}.</p>}
      {summary.unconfirmed > 0 && <p className="text-amber-900">{summary.unconfirmed} deliveries need verification. Automation will not resend them while the provider outcome is unconfirmed.</p>}
      {summary.error && <p role="alert">The saved run was interrupted. Run automation again to resume it.</p>}
      {Object.keys(summary.skippedReasons).length > 0 && <details><summary>Skipped reasons</summary><ul className="mt-1 list-inside list-disc">{Object.entries(summary.skippedReasons).map(([reason, count]) => <li key={reason}>{reason.replaceAll('_', ' ')}: {count}</li>)}</ul></details>}
    </div>}
  </section>;
}
