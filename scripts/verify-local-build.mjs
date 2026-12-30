import { access, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const distDir = path.join(process.cwd(), 'dist');
const catalog = JSON.parse(await readFile('shared/specialty-catalog.json','utf8'));
const release = JSON.parse(await readFile('shared/specialty-release.json','utf8'));
const available = catalog.filter(p=>release.categories[p.category]!==false&&release.products[p.slug]!==false);
const manifest = JSON.parse(await readFile(path.join(distDir, 'local-page-manifest.json'), 'utf8'));
const sitemap = await readFile(path.join(distDir, 'sitemap.xml'), 'utf8');
const sitemapUrls = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1].replace(/\/$/, '')));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function tags(html, tagName) {
  return [...html.matchAll(new RegExp(`<${tagName}\\b[^>]*>`, 'gi'))].map((match) => match[0]);
}

function attribute(tag, name) {
  return tag.match(new RegExp(`\\b${name}=["']([^"']*)["']`, 'i'))?.[1] || null;
}

function metaTags(html, attributeName, value) {
  return tags(html, 'meta').filter((tag) => attribute(tag, attributeName)?.toLowerCase() === value.toLowerCase());
}

function linkTags(html, relation) {
  return tags(html, 'link').filter((tag) => attribute(tag, 'rel')?.toLowerCase() === relation.toLowerCase());
}

function schemaNodes(html) {
  const scripts = [...html.matchAll(/<script\b(?=[^>]*\btype=["']application\/ld\+json["'])[^>]*>([\s\S]*?)<\/script>/gi)];
  return scripts.flatMap((match) => {
    const parsed = JSON.parse(match[1]);
    const documents = Array.isArray(parsed) ? parsed : [parsed];
    return documents.flatMap((document) => document?.['@graph'] || [document]);
  });
}

const localEntries = manifest.filter((entry) => /^\/(vinyl-banners|yard-signs|car-magnets)(?:\/[^/]+)?$/.test(entry.route));
const tradeShowEntries = manifest.filter((entry) => entry.route === '/trade-shows' || /^\/trade-shows\/[^/]+$/.test(entry.route));
const specialtyEntries = manifest.filter((entry) => /^\/products(?:\/[^/]+)?$/.test(entry.route));
assert(localEntries.length === 0, `Expected no product detail routes; found ${localEntries.length}.`);
assert(!manifest.some((entry) => /^\/(vinyl-banners|yard-signs|car-magnets)\/[^/]+/.test(entry.route)), 'Retired city routes must not be prerendered.');
assert(![...sitemapUrls].some((url) => /^https:\/\/bannersonthefly\.com\/(vinyl-banners|yard-signs|car-magnets)\/[^/]+/.test(url)), 'Retired city URLs must not be in the sitemap.');
for (const route of ['/vinyl-banners', '/mesh-banners', '/yard-signs', '/car-magnets', '/trade-show-banners', '/food-truck-banners', '/outdoor-banners', '/indoor-banners', '/event-banners', '/custom-banners', '/construction-banners']) {
  assert(!manifest.some((entry) => entry.route === route), `${route}: retired product detail page must not be prerendered.`);
  assert(!sitemapUrls.has(`https://bannersonthefly.com${route}`), `${route}: retired product detail page must not be in the sitemap.`);
}
assert(tradeShowEntries.length === 0, 'Retired trade-show routes must not be prerendered.');
assert(![...sitemapUrls].some((url) => url.includes('/trade-shows')), 'Retired trade-show URLs must not be in the sitemap.');
assert(specialtyEntries.length === (available.length ? available.length + 1 : 0), `Expected enabled specialty routes; found ${specialtyEntries.length}.`);
assert(manifest.length === specialtyEntries.length, `Unexpected generated route count: ${manifest.length}.`);
assert(new Set(manifest.map((entry) => entry.route)).size === manifest.length, 'Generated route manifest contains duplicates.');

for (const entry of manifest) {
  const filePath = path.join(distDir, entry.output);
  const html = await readFile(filePath, 'utf8');
  const canonicalUrl = `https://bannersonthefly.com${entry.route}`;
  const isLocal = /^\/(vinyl-banners|yard-signs|car-magnets)\/[^/]+$/.test(entry.route);
  const isTradeShowDirectory = entry.route === '/trade-shows';
  const isTradeShowDetail = /^\/trade-shows\/[^/]+$/.test(entry.route);
  const isSpecialty = specialtyEntries.includes(entry);

  // The account-installed Cloudinary plugin embeds image URLs in CSS selectors.
  // A newline in a captured supplier URL crashes its post-build HTML pass.
  for (const image of tags(html, 'img')) {
    const src = attribute(image, 'src');
    assert(!src || (src === src.trim() && !/[\r\n\f]/.test(src)), `${entry.route}: image URL contains whitespace that breaks deployment.`);
  }

  assert(!/href=["']\/trade-shows(?:[\/"'])/.test(html), `${entry.route}: retired trade-show link remains.`);
  assert(html.includes('data-prerendered="true"'), `${entry.route}: missing prerender marker.`);
  assert(html.includes('<h1'), `${entry.route}: missing crawlable H1.`);
  assert(html.length > 15_000, `${entry.route}: initial HTML appears to be an empty or thin shell.`);
  assert(!/<button\b[^>]*>(?:(?!<\/button>)[\s\S])*<a\b/i.test(html), `${entry.route}: nested link inside button found.`);
  assert(!/<a\b[^>]*>(?:(?!<\/a>)[\s\S])*<button\b/i.test(html), `${entry.route}: nested button inside link found.`);
  assert((html.match(/<title\b/gi) || []).length === 1, `${entry.route}: expected exactly one title.`);
  assert(metaTags(html, 'name', 'description').length === 1, `${entry.route}: expected exactly one meta description.`);
  assert(metaTags(html, 'name', 'robots').length === 1, `${entry.route}: expected exactly one robots directive.`);
  assert(metaTags(html, 'name', 'keywords').length === 0, `${entry.route}: obsolete meta keywords tag found.`);
  assert(metaTags(html, 'property', 'og:image').length === 1, `${entry.route}: expected exactly one OG image.`);
  assert(linkTags(html, 'canonical').length === 1, `${entry.route}: expected exactly one canonical.`);
  assert(attribute(linkTags(html, 'canonical')[0], 'href') === canonicalUrl, `${entry.route}: canonical URL mismatch.`);

  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
  const description = attribute(metaTags(html, 'name', 'description')[0], 'content') || '';
  const robots = attribute(metaTags(html, 'name', 'robots')[0], 'content') || '';
  assert(title.length <= 60, `${entry.route}: title exceeds 60 characters (${title.length}).`);
  assert(description.length <= 160, `${entry.route}: description exceeds 160 characters (${description.length}).`);
  assert(entry.indexable ? /\bindex\b/i.test(robots) && !/noindex/i.test(robots) : /noindex/i.test(robots), `${entry.route}: robots directive disagrees with publish gate.`);
  assert(sitemapUrls.has(canonicalUrl) === entry.indexable, `${entry.route}: sitemap inclusion disagrees with publish gate.`);
  const localPageAnchors = [...html.matchAll(/<a\b[^>]*href=["']\/(?:vinyl-banners|yard-signs|car-magnets)\/[^"']+["']/gi)];
  assert(localPageAnchors.length === 0, `${entry.route}: retired city-page links remain.`);

  const nodes = schemaNodes(html);
  const types = nodes.map((node) => node?.['@type']);
  assert(nodes.length > 0, `${entry.route}: missing parseable JSON-LD.`);
  assert(!JSON.stringify(nodes).includes('LocalBusiness'), `${entry.route}: unsupported LocalBusiness schema found.`);
  assert(types.includes('WebPage'), `${entry.route}: WebPage schema missing.`);

  if (isLocal) {
    const productSlug = entry.route.split('/')[1];
    const expectedQuery = {
      'vinyl-banners': 'banner',
      'yard-signs': 'yard-signs',
      'car-magnets': 'car-magnets',
    }[productSlug];
    const expectedPrice = {
      'vinyl-banners': '20.00',
      'yard-signs': '120.00',
      'car-magnets': '29.00',
    }[productSlug];
    const offer = nodes.find((node) => node?.['@type'] === 'Offer');
    assert(types.includes('Organization') && types.includes('WebSite'), `${entry.route}: organization graph is incomplete.`);
    assert(types.includes('Service') && types.includes('Product') && types.includes('Offer'), `${entry.route}: commercial schema is incomplete.`);
    assert(types.includes('ImageObject') && types.includes('BreadcrumbList') && types.includes('FAQPage'), `${entry.route}: supporting schema is incomplete.`);
    assert(offer?.price === expectedPrice, `${entry.route}: Offer price is not commerce-aligned.`);
    assert(html.includes(`/design?product=${expectedQuery}`), `${entry.route}: product-aware primary CTA missing.`);
    assert(html.includes(`source_page=%2F${productSlug}%2F`), `${entry.route}: source-page attribution missing.`);
    assert(html.includes('does not represent a storefront or pickup location'), `${entry.route}: shipping-only disclosure missing.`);
  }

  if (isSpecialty) {
    assert(types.includes(entry.route === '/products' ? 'CollectionPage' : 'Product'), `${entry.route}: specialty page schema missing.`);
    assert(!types.includes('Offer'), `${entry.route}: a draft awaiting verified delivery must not claim a final purchasable offer.`);
    assert(/shipping|delivery/i.test(html), `${entry.route}: address-based delivery disclosure missing.`);
  }

  if (isTradeShowDirectory) {
    assert(entry.indexable, `${entry.route}: the calendar must be indexable.`);
    assert(types.includes('CollectionPage') && JSON.stringify(nodes).includes('"@type":"ItemList"'), `${entry.route}: collection schema is incomplete.`);
    assert(html.includes('data-trade-show-results'), `${entry.route}: server-rendered event results missing.`);
    assert((html.match(/data-trade-show-card/g) || []).length === 75, `${entry.route}: expected 75 crawlable event cards.`);
  }

  if (isTradeShowDirectory || isTradeShowDetail) {
    assert(html.includes('data-trade-show-cta'), `${entry.route}: commercial CTA missing.`);
    assert(html.includes('/design?product=banner'), `${entry.route}: banner configurator URL missing.`);
    assert(html.includes('source=trade-show'), `${entry.route}: trade-show source attribution missing.`);
    assert(html.includes('source_page=%2Ftrade-shows'), `${entry.route}: trade-show source page attribution missing.`);
  }

  if (isTradeShowDetail) {
    assert(types.includes('BreadcrumbList'), `${entry.route}: breadcrumb schema missing.`);
    assert(types.includes('FAQPage'), `${entry.route}: FAQ schema missing.`);
    assert(types.includes('Event') === entry.indexable, `${entry.route}: Event schema disagrees with editorial publish gate.`);
    assert(html.includes('Check current organizer details') && html.includes('Open official event site'), `${entry.route}: official organizer links missing.`);
    assert(html.includes('These are planning examples, not event specifications.'), `${entry.route}: size guidance disclaimer missing.`);
    assert(html.includes('Banners On The Fly is not affiliated with, endorsed by, or an official supplier'), `${entry.route}: independent-resource disclosure missing.`);
    assert((html.match(/Related 2026 exhibitor guides/g) || []).length === 1, `${entry.route}: related-guide section missing or duplicated.`);
  }
}

const assetFiles = [
  'og-default.png',
  'og-vinyl-banners.png',
  'og-yard-signs.png',
  'og-car-magnets.png',
];
for (const asset of assetFiles) {
  const filePath = path.join(distDir, 'images', asset);
  await access(filePath);
  const metadata = await sharp(filePath).metadata();
  assert(metadata.format === 'png', `${asset}: expected a real PNG.`);
  assert(metadata.width === 1200 && metadata.height === 630, `${asset}: expected 1200x630 dimensions.`);
}

const notFoundHtml = await readFile(path.join(distDir, '404.html'), 'utf8');
assert(notFoundHtml.includes('>404<'), '404.html is missing its visible 404 heading.');
assert(/<meta\b(?=[^>]*name=["']robots["'])(?=[^>]*content=["'][^"']*noindex)/i.test(notFoundHtml), '404.html must be noindex.');

const shell = await readFile(path.join(distDir, 'index.html'), 'utf8');
assert(!/modulepreload[^>]+(?:pdf|pdfjs|pdfkit)/i.test(shell), 'PDF code must not be preloaded on landing pages.');
// A route must never depend on a second CSS request before its JS can run.
// Check the emitted artifact, not just the Vite configuration flag.
const builtAssets = await readdir(path.join(distDir, 'assets'));
const headers = await readFile(path.join(distDir, '_headers'), 'utf8');
const chunkPaths = builtAssets.filter(name => /\.(js|css)$/.test(name)).map(name => `/assets/${name}`).sort();
const immutableChunks = [...headers.matchAll(/^(\/assets\/[^\n]+\.(?:js|css))\n  Cache-Control: public, max-age=31536000, immutable$/gm)]
  .map(match => match[1]).sort();
assert(chunkPaths.length > 0 && JSON.stringify(immutableChunks) === JSON.stringify(chunkPaths),
  'Immutable JS/CSS header rules must match the exact files in dist/assets.');
const preflightPaths = headers.split(/\n(?=\/)/)
  .filter(rule => /^  Access-Control-Allow-Headers: \*$/im.test(rule))
  .map(rule => rule.split('\n')[0]).sort();
assert(JSON.stringify(preflightPaths) === JSON.stringify(chunkPaths.filter(file => file.endsWith('.js'))),
  'Anonymous CORS preflight rules must match only the exact published JavaScript files.');
const stylesheets = builtAssets.filter(name => name.endsWith('.css'));
assert(stylesheets.length === 1, 'Expected one document stylesheet; route CSS must not be loaded asynchronously.');
const stylePath = `/assets/${stylesheets[0]}`;
assert(linkTags(shell, 'stylesheet').some(tag => attribute(tag, 'href')?.endsWith(stylePath)), 'The document must load the bundled stylesheet before the app starts.');
for (const entry of manifest) {
  const html = await readFile(path.join(distDir, entry.output), 'utf8');
  assert(linkTags(html, 'stylesheet').some(tag => attribute(tag, 'href')?.endsWith(stylePath)), `${entry.route}: bundled stylesheet missing.`);
}

const redirects = await readFile(path.join(distDir, '_redirects'), 'utf8');
const fallbackPosition = redirects.indexOf('/*    /index.html   200');
for (const namespace of ['/vinyl-banners/*', '/yard-signs/*', '/car-magnets/*', '/products/*', '/trade-shows/*']) {
  const rulePosition = redirects.indexOf(`${namespace}`);
  assert(rulePosition >= 0 && rulePosition < fallbackPosition, `${namespace}: true-404 rule must precede the SPA fallback.`);
}

console.log(`Verified ${manifest.length} generated routes, with metadata, CTAs, sitemap parity, 404 output, and social assets.`);
