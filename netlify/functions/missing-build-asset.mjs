// Route misses before static redirects. Existing files stay on the CDN's static path.
export const config = {
  path: ['/assets/*', '/.netlify/functions/missing-build-asset'],
  preferStatic: true,
};

export default (request) => new Response(request.method === 'HEAD' ? null : 'Build asset unavailable.\n', {
  status: 404,
  headers: {
    'Cache-Control': 'no-store',
    'Netlify-CDN-Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Content-Type': 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  },
});
