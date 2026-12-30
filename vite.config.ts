import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { readFileSync, writeFileSync } from "node:fs";
import { nodePolyfills } from 'vite-plugin-node-polyfills';

// NOTE: A deferCssPlugin (media="print" + onload="this.media='all'") was
// previously used here but has been removed. The deferred-CSS pattern caused
// Flash of Unstyled Content (FOUC) that made the site appear broken / "not
// loading" when the onload handler fired late or the CSS CDN was slow.
// Standard blocking CSS from Netlify's CDN loads in <100 ms, so the perf
// trade-off wasn't worth the reliability risk.

// A deploy ID distinguishes even two publishes of the same commit.
const assetRelease = process.env.DEPLOY_ID || process.env.COMMIT_REF || '';

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  // Keep lazy JS/CSS tied to the document's atomic deploy. The custom domain
  // switches releases immediately; the deploy permalink keeps the old files
  // available to customers already designing or checking out.
  base: mode === 'test' ? '/' : process.env.DEPLOY_URL || '/',
  define: {
    'import.meta.env.VITE_COMMIT_REF': JSON.stringify(process.env.COMMIT_REF || process.env.VITE_COMMIT_REF || 'unknown'),
    'import.meta.env.VITE_ASSET_RELEASE': JSON.stringify(assetRelease),
  },
  server: {
    host: "::",
    port: 8080,
  },
  plugins: [
    react(),
    {
      name: 'asset-release-marker',
      apply: 'build',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'asset-release.json', source: JSON.stringify({ release: assetRelease }) });
      },
    },
    {
      name: 'published-chunk-cache-headers',
      apply: 'build',
      // CSS is emitted late in generateBundle. Build the rules from the final output.
      writeBundle({ dir }, bundle) {
        if (!dir) throw new Error('Expected a directory for the published asset bundle.');
        // Include only the static dependencies of each recoverable route.
        // Resolve final hashed filenames from this build, excluding scripts
        // already required to start the app and all nested lazy imports.
        if (process.env.DEPLOY_URL && bundle['index.html']) {
          const chunks = Object.values(bundle).filter(item => item.type === 'chunk');
          const graph = (file: string, seen: Set<string>) => {
            const chunk = bundle[file];
            if (seen.has(file) || chunk?.type !== 'chunk') return;
            seen.add(file);
            for (const dependency of chunk.imports) graph(dependency, seen);
          };
          const startup = new Set<string>();
          for (const chunk of chunks) if (chunk.isEntry) graph(chunk.fileName, startup);
          const routes: Record<string, string[]> = {};
          for (const name of ['GoogleAdsBanner', 'BlogPostPage', 'Design', 'Index']) {
            const root = chunks.find(chunk => chunk.moduleIds.some(id => id.endsWith(`/src/pages/${name}.tsx`)));
            if (!root) throw new Error(`Missing route entry for ${name}`);
            const files = new Set<string>();
            graph(root.fileName, files);
            routes[name] = [...files].filter(file => !startup.has(file));
          }
          const html = path.join(dir, 'index.html');
          const data = JSON.stringify(routes).replace(/</g, '\\u003c');
          writeFileSync(html, readFileSync(html, 'utf8').replace('</head>',
            `<script type="application/json" id="bof-route-assets">${data}</script>\n  </head>`));
        }
        const baseHeaders = readFileSync(path.join(__dirname, 'public/_headers'), 'utf8');
        const chunks = Object.keys(bundle).filter(file => /^assets\/.+\.(js|css)$/.test(file)).sort();
        const rules = chunks.map(file => {
          // A browser can add request headers again after the worker clears
          // them on retry. Allow anonymous preflights only on these exact
          // public JS files. Authorization still requires an explicit opt-in.
          const preflight = file.endsWith('.js') ? '\n  Access-Control-Allow-Headers: *' : '';
          return `/${file}\n  Cache-Control: public, max-age=31536000, immutable${preflight}`;
        });
        writeFileSync(path.join(dir, '_headers'), [baseHeaders.trimEnd(), ...rules].join('\n\n') + '\n');
      },
    },
    mode !== 'test' && nodePolyfills({
      globals: {
        Buffer: true,
        global: true,
        process: true,
      },
      protocolImports: true,
    }),
  ].filter(Boolean),
  resolve: {
    alias: [
      // Keep the public checkout import stable while routing every live payment
      // through the fail-closed, single-flight implementation.
      {
        find: /^@\/components\/checkout\/PayPalCheckout$/,
        replacement: path.resolve(__dirname, "./src/components/checkout/PayPalCheckoutReliable.tsx"),
      },
      // One preview pipeline is used by Design, Google Ads landing pages,
      // cart, checkout, upsells, yard-sign rows, and enlarged lightboxes.
      // These exact aliases deliberately sit before the general @ alias so
      // legacy imports cannot bypass decoded-image buffering.
      {
        find: /^@\/components\/design\/ArtworkPreviewEditor$/,
        replacement: path.resolve(__dirname, "./src/components/design/SessionStableArtworkPreviewEditor.tsx"),
      },
      {
        find: /^@\/components\/design\/YardSignConfigurator$/,
        replacement: path.resolve(__dirname, "./src/components/design/StableYardSignConfigurator.tsx"),
      },
      {
        find: /^@\/components\/cart\/BannerPreview$/,
        replacement: path.resolve(__dirname, "./src/components/cart/StableBannerPreview.tsx"),
      },
      {
        find: /^\.\/cart\/BannerPreview$/,
        replacement: path.resolve(__dirname, "./src/components/cart/StableBannerPreview.tsx"),
      },
      {
        find: /^\.\/BannerPreview$/,
        replacement: path.resolve(__dirname, "./src/components/cart/StableBannerPreview.tsx"),
      },
      {
        find: /^@\/components\/preview\/ThumbnailPreviewWrapper$/,
        replacement: path.resolve(__dirname, "./src/components/preview/StableThumbnailPreviewWrapper.tsx"),
      },
      {
        find: /^\.\/preview\/ThumbnailPreviewWrapper$/,
        replacement: path.resolve(__dirname, "./src/components/preview/StableThumbnailPreviewWrapper.tsx"),
      },
      {
        find: "@",
        replacement: path.resolve(__dirname, "./src"),
      },
      {
        find: "util",
        replacement: "util/",
      },
    ],
  },
  build: {
    target: 'es2020',
    // Route CSS preload failures reject the JavaScript import and crash the
    // whole page. Load one blocking stylesheet in the document instead. Keep
    // JavaScript split and deploy-pinned; styles are ready before routes mount.
    cssCodeSplit: false,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        entryFileNames: `assets/[name]-[hash].js`,
        chunkFileNames: `assets/[name]-[hash].js`,
        assetFileNames: `assets/[name]-[hash].[ext]`,
        manualChunks: {
          // Keep icons in an already-required startup chunk. Per-icon shared
          // chunks (including a 312-byte loader-circle) made a transient icon
          // fetch failure reject the entire lazy landing-page import.
          'react-core': ['react', 'react-dom', 'lucide-react'],
          'react-router': ['react-router-dom'],
          'radix-ui': [
            '@radix-ui/react-dialog',
            '@radix-ui/react-dropdown-menu',
            '@radix-ui/react-select',
            '@radix-ui/react-tabs',
            '@radix-ui/react-toast',
            '@radix-ui/react-tooltip',
            '@radix-ui/react-popover',
            '@radix-ui/react-accordion',
            '@radix-ui/react-checkbox',
            '@radix-ui/react-label',
            '@radix-ui/react-radio-group',
            '@radix-ui/react-slider',
            '@radix-ui/react-switch',
            '@radix-ui/react-scroll-area',
            '@radix-ui/react-separator',
            '@radix-ui/react-slot',
            '@radix-ui/react-toggle',
            '@radix-ui/react-toggle-group',
          ],
          'canvas-editor': ['konva', 'react-konva', 'use-image'],
          'charts': ['recharts'],
          'forms': ['react-hook-form', '@hookform/resolvers', 'zod'],
          'utils': ['date-fns', 'clsx', 'tailwind-merge', 'class-variance-authority'],
          'state': ['zustand', '@tanstack/react-query'],
        },
      },
    },
  },
}));
