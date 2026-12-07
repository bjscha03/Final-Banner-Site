import { preview } from 'vite';

// Local QA only. Serve either the unchanged main build or this PR's build,
// with the same unavailable spinner asset that rejects Safari's route import.
await preview({
  build: { outDir: process.env.ASSET_QA_DIST || 'dist' },
  preview: { host: '127.0.0.1', port: 4178, strictPort: true },
  plugins: [{
    name: 'landing-icon-failure-fixture',
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (/^\/assets\/loader-circle-[A-Za-z0-9_-]+\.js(?:\?|$)/.test(req.url || '')) {
          res.writeHead(503, { 'content-type': 'application/javascript', 'cache-control': 'no-store' });
          res.end('Temporary icon asset failure for regression testing');
          return;
        }
        next();
      });
    },
  }],
});
