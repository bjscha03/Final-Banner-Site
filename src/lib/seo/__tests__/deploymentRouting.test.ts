import { describe, expect, it } from 'vitest';
import redirects from '../../../../public/_redirects?raw';
import netlifyConfig from '../../../../netlify.toml?raw';
import staticHeaders from '../../../../public/_headers?raw';
import missingBuildAsset, { config } from '../../../../netlify/functions/missing-build-asset.mjs';

const clientSources = import.meta.glob([
  '../../../**/*.{ts,tsx,js,jsx}',
  '!../../../**/*.{test,spec}.{ts,tsx,js,jsx}',
], {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;
const functionSources = import.meta.glob('../../../../netlify/functions/*.{mjs,cjs,js,mts,cts,ts}', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

describe('production deployment routing', () => {
  it('routes missing assets to the function and lets the CDN serve existing files', () => {
    expect(config.path).toContain('/assets/*');
    expect(config.path).toContain('/.netlify/functions/missing-build-asset');
    expect(config.preferStatic).toBe(true);
    const rules = redirects.split('\n').map(line => line.trim().replace(/\s+/g, ' '));
    const assetRules = rules.filter(rule => rule.startsWith('/assets/* '));
    expect(assetRules).toEqual(['/assets/* /.netlify/functions/missing-build-asset 200']);
    expect(rules.indexOf(assetRules[0])).toBeLessThan(rules.indexOf('/* /index.html 200'));
    expect(netlifyConfig).not.toContain('from = "/assets/*"');
    for (const source of [staticHeaders, netlifyConfig]) {
      expect(source).not.toMatch(/\/assets\/\*\.(?:js|css)\b/);
    }
  });

  it.each(['GET', 'HEAD'])('returns an uncached plain-text 404 for a missing asset (%s)', async method => {
    const response = missingBuildAsset(new Request('https://example.test/assets/Absent-12345678.js', { method }));
    expect(response.status).toBe(404);
    expect(response.headers.get('Content-Type')).toMatch(/^text\/plain\b/);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Netlify-CDN-Cache-Control')).toBe('no-store');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(await response.text()).toBe(method === 'HEAD' ? '' : 'Build asset unavailable.\n');
  });

  it('ships an artifact for every statically referenced client function', () => {
    const referencedFunctions = new Set<string>();

    for (const source of Object.values(clientSources)) {
      for (const match of source.matchAll(/\.netlify\/functions\/([A-Za-z0-9_-]+)/g)) {
        referencedFunctions.add(match[1]);
      }
    }

    const functionArtifacts = new Set(Object.keys(functionSources).map((file) => (
      file.split('/').pop()!.replace(/\.(?:mjs|cjs|js|mts|cts|ts)$/, '')
    )));

    expect([...referencedFunctions].filter((name) => !functionArtifacts.has(name))).toEqual([]);
  });
});
