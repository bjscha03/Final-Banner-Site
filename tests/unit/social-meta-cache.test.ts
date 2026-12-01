import { describe, expect, it } from 'vitest';
import handler from '../../netlify/edge-functions/social-meta-injector';

describe('blog document cache policy', () => {
  it('revalidates clean blog HTML for ordinary Chrome visitors as well as Apple/bot visitors', async () => {
    for (const ua of ['Chrome Windows', 'iPhone Safari']) {
      const response = await handler(new Request('https://bannersonthefly.com/blog/banner-resolution-dpi-pixel-size-guide', { headers: { 'user-agent': ua } }), {
        next: async () => new Response('<html><head></head><body>Article</body></html>', { headers: { 'content-type': 'text/html', 'cache-control': 'public, max-age=3600' } }),
      } as any);
      expect(response.headers.get('cache-control')).toBe('no-cache, no-store, must-revalidate');
      expect(await response.text()).toContain('Article');
    }
  });
  it('leaves non-HTML cache headers alone', async () => {
    const response = await handler(new Request('https://bannersonthefly.com/blog/resource.js'), {
      next: async () => new Response('export {}', { headers: { 'content-type': 'text/javascript', 'cache-control': 'public, max-age=31536000, immutable' } }),
    } as any);
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
  });
});
