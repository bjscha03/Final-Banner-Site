// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { processBlogPost, markdownToHtml } from './mdx-processor';

describe('Safari-compatible blog parsing', () => {
  it('ships an autolink parser without Safari 15-unsupported lookbehind', () => {
    const require = createRequire(import.meta.url);
    const gfmRequire = createRequire(require.resolve('mdast-util-gfm'));
    const source = readFileSync(new URL('./lib/index.js', `file://${gfmRequire.resolve('mdast-util-gfm-autolink-literal')}`), 'utf8');
    expect(source).not.toMatch(/\(\?<([=!])/);
  });
  it('retains tables, automatic links, email links and formatting', async () => {
    const html = await markdownToHtml('| Material | Use |\n| --- | --- |\n| **Vinyl** | Outdoor |\n\nVisit https://bannersonthefly.com or email support@bannersonthefly.com.\n\n~~old~~');
    expect(html).toContain('<table>');
    expect(html).toContain('<strong>Vinyl</strong>');
    expect(html).toContain('href="https://bannersonthefly.com"');
    expect(html).toContain('href="mailto:support@bannersonthefly.com"');
    expect(html).toContain('<del>old</del>');
  });
  it.each(['how-to-repair-vinyl-banner', 'print-ready-banner-artwork-guide'])('renders the reported article %s', async slug => {
    const post = await processBlogPost(readFileSync(`content/blog/${slug}.mdx`, 'utf8'));
    expect(post.slug).toBe(slug);
    expect(post.html).toContain('<h2>');
    expect(post.html.length).toBeGreaterThan(1000);
  });
});
