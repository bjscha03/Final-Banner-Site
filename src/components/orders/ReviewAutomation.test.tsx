// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import ReviewAutomation from './ReviewAutomation';
import { adminFetch } from '@/lib/serverAuth';
vi.mock('@/lib/serverAuth', () => ({ adminFetch: vi.fn() }));
afterEach(() => { vi.clearAllMocks(); vi.useRealTimers(); });

const summary = { runId: 'run-1', status: 'completed', dryRun: false, ordersScanned: 25,
  sent: { initial: 3, followup: 2, final: 1 }, wouldSend: { initial: 0, followup: 0, final: 0 },
  skipped: 19, skippedReasons: { not_due: 19 }, failed: 0, unconfirmed: 0 };
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

it('observing a scheduled run finish does not reload the orders being viewed', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers();
  vi.mocked(adminFetch).mockResolvedValueOnce(response({ ok: true, summary: { ...summary, status: 'running' } }))
    .mockResolvedValueOnce(response({ ok: true, summary }));
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const onCompleted = vi.fn();
  try {
    await act(async () => root.render(<ReviewAutomation onCompleted={onCompleted} />));
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(host.textContent).toContain('Run completed.'); expect(onCompleted).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('starts an authenticated run once, polls the summary, and refreshes order history on completion', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(adminFetch).mockResolvedValueOnce(response({ ok: true, summary: null }));
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const onCompleted = vi.fn();
  try {
    await act(async () => root.render(<ReviewAutomation onCompleted={onCompleted} />));
    let resolvePost!: (value: Response) => void;
    vi.mocked(adminFetch).mockImplementationOnce(async (_url, init) => {
      expect(init?.method).toBe('POST'); return new Promise(resolve => { resolvePost = resolve; });
    });
    vi.mocked(adminFetch).mockResolvedValueOnce(response({ ok: true, summary }));
    const button = host.querySelector('button')!;
    await act(async () => { button.click(); button.click(); });
    expect(button.disabled).toBe(true);
    expect(adminFetch).toHaveBeenCalledTimes(2);
    await act(async () => resolvePost(response({ ok: true, summary: { ...summary, status: 'queued' } }, 202)));
    expect(host.textContent).toContain('Orders scanned: 25. Sent: initial 3, follow-up 2, final 1. Skipped: 19. Failed: 0.');
    expect(host.textContent).toContain('Run completed.'); expect(onCompleted).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('labels preview results as unsent and preserves a useful error when starting fails', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(adminFetch).mockResolvedValueOnce(response({ ok: true, summary: { ...summary, dryRun: true, sent: { initial: 0, followup: 0, final: 0 }, wouldSend: { initial: 3, followup: 2, final: 1 } } }));
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<ReviewAutomation onCompleted={() => {}} />));
    expect(host.textContent).toContain('Preview only — no emails or coupons are sent.');
    expect(host.textContent).toContain('Would send: initial 3, follow-up 2, final 1.');
    vi.mocked(adminFetch).mockResolvedValueOnce(response({ ok: false, error: 'Saved run can be resumed.' }, 503));
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Saved run can be resumed.');
    expect(host.querySelector('button')!.disabled).toBe(false);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
