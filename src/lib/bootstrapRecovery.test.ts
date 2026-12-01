import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const source = html.match(/<script id="botf-bootstrap-recovery">([\s\S]*?)<\/script>/)![1];
function bootstrap(href = 'https://bannersonthefly.com/design?product=banner#artwork', storage = new Map<string, string>(), blocked = false, fetch?: typeof window.fetch) {
  const listeners = new Map<string, (event: any) => void>();
  const replace = vi.fn();
  const window = { fetch, setTimeout, clearTimeout, location: { href, origin: new URL(href).origin, replace }, addEventListener: (name: string, callback: any) => listeners.set(name, callback) };
  const sessionStorage = {
    getItem: (key: string) => { if (blocked) throw new Error('Blocked'); return storage.get(key) ?? null; },
    setItem: (key: string, value: string) => { if (blocked) throw new Error('Blocked'); storage.set(key, value); },
  };
  runInNewContext(source, { window, sessionStorage, URL, Date, AbortController });
  const fail = (src = '/assets/index-stale.js', type = 'module') => listeners.get('error')!({ target: { tagName: 'SCRIPT', src, type } });
  return { fail, replace, storage };
}
describe('bootstrap recovery before application code', () => {
  it('installs ahead of module entries and preserves route/query/hash on one reload', () => {
    expect(html.indexOf('id="botf-bootstrap-recovery"')).toBeLessThan(html.indexOf('type="module"'));
    const first = bootstrap(); first.fail(); first.fail();
    expect(first.replace).toHaveBeenCalledOnce();
    const url = new URL(first.replace.mock.calls[0][0]);
    expect(url.pathname).toBe('/design'); expect(url.searchParams.get('product')).toBe('banner');
    expect(url.hash).toBe('#artwork'); expect(url.searchParams.has('_botf_refresh')).toBe(true);
    const next = bootstrap(url.toString(), first.storage); next.fail();
    expect(next.replace).not.toHaveBeenCalled();
    // A later clean SPA route does not reset the session guard.
    const later = bootstrap('https://bannersonthefly.com/', first.storage); later.fail();
    expect(later.replace).not.toHaveBeenCalled();
  });
  it('uses the URL guard when browser storage is blocked', () => {
    const first = bootstrap(undefined, undefined, true); first.fail(); first.fail();
    expect(first.replace).toHaveBeenCalledOnce();
    const next = bootstrap(first.replace.mock.calls[0][0], undefined, true); next.fail();
    expect(next.replace).not.toHaveBeenCalled();
  });
  it('ignores third-party scripts, API resources and classic analytics scripts', () => {
    const test = bootstrap();
    test.fail('https://example.com/assets/evil.js'); test.fail('/.netlify/functions/endpoint'); test.fail('/assets/index.js', '');
    expect(test.replace).not.toHaveBeenCalled();
    test.fail('https://deploy-id--bannersonthefly.netlify.app/assets/index-old.js');
    expect(test.replace).toHaveBeenCalledOnce();
  });
});

it('refreshes a failed entry module before the single navigation without executing it', async () => {
  let finish!: (value: unknown) => void;
  const bytes = vi.fn(async () => new ArrayBuffer(2));
  const fetch = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const test = bootstrap(undefined, undefined, false, fetch as any);
  test.fail(); test.fail();
  expect(fetch).toHaveBeenCalledExactlyOnceWith('https://bannersonthefly.com/assets/index-stale.js', expect.objectContaining({ cache: 'reload' }));
  expect(test.replace).not.toHaveBeenCalled();
  finish({ arrayBuffer: bytes });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(bytes).toHaveBeenCalledOnce();
  expect(test.replace).toHaveBeenCalledOnce();
});
