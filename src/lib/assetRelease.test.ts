// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recoverChangedRelease } from './assetRelease';
import { attemptChunkRecovery } from './chunkRecovery';

vi.mock('./chunkRecovery', () => ({
  attemptChunkRecovery: vi.fn(),
  isChunkRecoveryPending: () => false,
}));
const oldRelease = 'a'.repeat(24);
const nextRelease = 'b'.repeat(24);
const marker = (release: string) => Response.json({ release });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('recovery when the active deploy changes', () => {
  it('uses the guard and preserves the current URL after a verified release change', async () => {
    window.history.replaceState(null, '', '/design?product=banner#proof');
    const request = vi.fn().mockResolvedValue(marker(nextRelease));
    vi.stubGlobal('fetch', request);
    await recoverChangedRelease(window.location.href, new AbortController().signal, oldRelease);
    expect(request).toHaveBeenCalledWith('/asset-release.json', expect.objectContaining({ cache: 'no-store', credentials: 'omit' }));
    expect(attemptChunkRecovery).toHaveBeenCalledExactlyOnceWith(window, { newerReleaseVerified: true });
  });

  it.each([
    ['same deploy', () => marker(oldRelease)],
    ['old deploy without a marker', () => new Response('<html>') ],
    ['invalid marker', () => marker('unrecognized')],
    ['offline', () => { throw new TypeError('offline'); }],
  ] as const)('preserves manual recovery for %s', async (_label, reply) => {
    vi.stubGlobal('fetch', vi.fn(reply));
    await recoverChangedRelease(window.location.href, new AbortController().signal, oldRelease);
    expect(attemptChunkRecovery).not.toHaveBeenCalled();
  });

  it.each(['navigate', 'abort'])('ignores a late release response after %s', async event => {
    let deliver!: (r: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { deliver = resolve; })));
    const controller = new AbortController();
    const pending = recoverChangedRelease(window.location.href, controller.signal, oldRelease);
    if (event === 'abort') controller.abort();
    else window.history.pushState(null, '', '/checkout');
    deliver(marker(nextRelease));
    await pending;
    expect(attemptChunkRecovery).not.toHaveBeenCalled();
  });
});
