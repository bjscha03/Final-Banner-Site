// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://bannersonthefly.com/google-ads-banner"}
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('preserves the Dec 14 opaque report without inventing a source or recovery and reports a later recurrence', async () => {
  vi.resetModules();
  vi.useFakeTimers();
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 202 })));
  const { recordIssueAction, reportPageIssue } = await import('./siteIssueReporter');
  recordIssueAction('upload_picker_requested');
  recordIssueAction('upload_picker_cancelled');
  await vi.advanceTimersByTimeAsync(116286);
  reportPageIssue('page_error', 'Script error.', '', 0, 0);
  await vi.advanceTimersByTimeAsync(1);
  const first = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
  expect(first.page).toBe('/google-ads-banner');
  expect(first.details).toMatchObject({
    errorMessage: 'Script error.', errorName: 'Error',
    recovery: 'browser_details_withheld', line: 0, column: 0,
  });
  expect(first.details.source).toBeUndefined();
  expect(first.details.stack).toBeUndefined();
  expect(first.details.recoveryAttempted).not.toBe(true);
  await vi.advanceTimersByTimeAsync(6000);
  reportPageIssue('page_error', 'Script error.', '', 0, 0);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(2);
  const second = JSON.parse(vi.mocked(fetch).mock.calls[1][1]!.body as string);
  expect(second.id).not.toBe(first.id);
});
