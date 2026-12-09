// Existing files shadow this rewrite. Supply the error's own headers because
// Netlify's static /assets/*.js rules also match an HTML 404 at that URL.
export default () => new Response('Build asset unavailable.\n', {
  status: 404,
  headers: {
    'Cache-Control': 'no-store',
    'Netlify-CDN-Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Content-Type': 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  },
});
