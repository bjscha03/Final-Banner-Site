# Route loading inventory

Inspected main commit `f0fe1e116b4f2dbf8805549aa00191e0f647ce1c`. Source: [src/App.tsx](https://github.com/bjscha03/Final-Banner-Site/blob/f0fe1e116b4f2dbf8805549aa00191e0f647ce1c/src/App.tsx). Counts use unique client-side path patterns, including the 404 catch-all. The app has 64 patterns that render code-split pages, backed by 60 distinct imported route modules. The `/admin/sales` index imports both the sales shell and its index dashboard. Its children also use that shell. Several aliases reuse one module.

Every module below, and every transitive dependency Vite splits from it, requires the matching deploy’s assets the first time it is loaded. A pre-rendered article can already display HTML while the client side still needs its route and dependencies for hydration. A missing or interrupted import can affect any listed route. The table documents exposure, not an incident on each route.

| Path pattern(s) | Imported route module relative to src/pages | Loader on audited main |
| --- | --- | --- |
| `/` | `Index` | `lazy` |
| `/design` | `Design` | `recoverableRoute` |
| `/design/complete` | `DesignComplete` | `lazy` |
| `/design/canva-editor` | `CanvaEditor` | `lazy` |
| `/canva-test` | `CanvaTest` | `lazy` |
| `/bof-cash`, `/refer/:code` | `BOFCash` | `lazy` |
| `/bof-cash-test` | `BOFCashTest` | `lazy` |
| `/admin/referrals` | `admin/Referrals` | `lazy` |
| `/checkout` | `Checkout` | `lazy` |
| `/order-confirmation` | `OrderConfirmation` | `lazy` |
| `/payment-success` | `PaymentSuccess` | `lazy` |
| `/orders/:id` | `OrderDetail` | `lazy` |
| `/my-orders` | `MyOrders` | `lazy` |
| `/my-ai-images` | `MyAIImages` | `lazy` |
| `/sign-in` | `SignIn` | `lazy` |
| `/sign-up` | `SignUp` | `lazy` |
| `/forgot-password` | `ForgotPassword` | `lazy` |
| `/reset-password` | `ResetPassword` | `lazy` |
| `/verify-email` | `VerifyEmail` | `lazy` |
| `/check-email` | `CheckEmail` | `lazy` |
| `/about` | `About` | `lazy` |
| `/faq` | `FAQ` | `lazy` |
| `/contact` | `Contact` | `lazy` |
| `/terms` | `Terms` | `lazy` |
| `/privacy` | `Privacy` | `lazy` |
| `/shipping` | `Shipping` | `lazy` |
| `/custom-quote` | `CustomQuote` | `lazy` |
| `/products` | `SpecialtyCatalog` | `lazy` |
| `/products/:slug` | `SpecialtyProductPage` | `lazy` |
| `/blog` | `Blog` | `lazy` |
| `/blog/:slug` | `BlogPostPage` | `recoverableArticleRoute` |
| `/blog/tags/:tag` | `BlogTagPage` | `lazy` |
| `*` | `NotFound` | `lazy` |
| `/halloween-banner`, `/google-ads-banner`, `/large-banners-fast`, `/fall-festival-banners` | `GoogleAdsBanner` | `recoverableRoute` |
| `/political-signs` | `PoliticalSigns` | `lazy` |
| `/admin/orders` | `admin/Orders` | `lazy` |
| `/admin/customers` | `admin/Customers` | `lazy` |
| `/admin/blog-leads` | `admin/BlogLeads` | `lazy` |
| `/admin/louisville-outreach` | `admin/LouisvilleOutreach` | `lazy` |
| `/louisville-offer` | `LouisvilleOffer` | `lazy` |
| `/admin/site-issues` | `admin/SiteIssues` | `lazy` |
| `/admin/abandoned-carts` | `admin/AbandonedCarts` | `lazy` |
| `/admin/custom-quotes` | `admin/CustomQuotes` | `lazy` |
| `/admin/email-templates`, `/admin/email-templates/:slug` | `admin/EmailTemplates` | `lazy` |
| `/admin/paypal-reconciliation` | `admin/PayPalReconciliation` | `lazy` |
| `/admin/setup` | `AdminSetup` | `lazy` |
| `/admin/ai-designer` | `admin/AIDesignerPage` | `lazy` |
| `/admin/sales` (layout for all sales children) | `admin/sales/SalesShell` | `lazy` |
| `/admin/sales` (index child) | `admin/sales/SalesDashboard` | `lazy` |
| `/admin/sales/settings` | `admin/sales/SalesSettings` | `lazy` |
| `/admin/sales/prospects` | `admin/sales/SalesProspects` | `lazy` |
| `/admin/sales/lead-review` | `admin/sales/SalesLeadReview` | `lazy` |
| `/admin/sales/activity` | `admin/sales/SalesActivity` | `lazy` |
| `/admin/sales/costs` | `admin/sales/SalesCosts` | `lazy` |
| `/admin/sales/replies` | `admin/sales/SalesReplies` | `lazy` |
| `/admin/sales/orders` | `admin/sales/SalesOrders` | `lazy` |
| `/admin/sales/performance` | `admin/sales/SalesPerformance` | `lazy` |
| `/admin/sales/errors` | `admin/sales/SalesErrors` | `lazy` |
| `/logo-showcase` | `LogoShowcase` | `lazy` |
| `/pdf-diagnostic` | `PdfDiagnostic` | `lazy` |

On audited main, 57 modules (58 address patterns) use standard React.lazy under the application’s shared Suspense/ErrorBoundary. Two modules (five paths) use recoverableRoute with bounded retry and late-success handling. One module (/blog/:slug) uses recoverableArticleRoute to retain SSR hydration and present an article-specific failure UI. The 17 redirect declarations below import no separate page module; their destinations carry the exposure.

`/design-editor`, `/cart`, `/admin`, `/admin/sales/dashboard`, `/admin/seed`, `/vinyl-banners`, `/yard-signs`, `/car-magnets`, `/mesh-banners`, `/trade-show-banners`, `/food-truck-banners`, `/outdoor-banners`, `/indoor-banners`, `/event-banners`, `/custom-banners`, `/construction-banners`, `/double-sided-banners`.

## Other dynamic imports on the client

- `src/routePreload.ts` can start the same designer or Google Ads module early on /design, /google-ads-banner, /fall-festival-banners or /halloween-banner. index.html includes this entry as well as main.tsx. On audited main its catch handler calls attemptChunkRecovery directly. This is a separate recovery decision from the mounted route. /large-banners-fast reuses the landing module but has no speculative preload in this file.
- `src/components/Layout.tsx` lazy-loads the SiteIssueAlert module on admin paths except setup and site-issues when Layout is rendered.
- `src/pages/{Design,GoogleAdsBanner}.tsx`, `src/components/specialty/SpecialtyDesigner.tsx`, `src/components/design/ai/imageImport.ts` and `src/utils/uploadLargeArtworkFile.ts` dynamically import PDF rendering; `src/utils/pdf/{loadPdfToBitmap,diagnosticPdfTest}.ts` import the PDF runtime. `imageImport.ts` also imports the HEIC converter on demand.
- `src/components/specialty/SpecialtyDesigner.tsx`, `src/utils/yardSignPdfPages.ts` and `src/lib/specialtyArtwork.ts` import pdf-lib. `src/components/specialty/SpecialtyProductResources.tsx` imports the specialty template guide, and `src/utils/uploadArtworkFile.ts` imports its large-file upload helper. These imports run on the relevant interaction; some may coalesce with other modules in a particular build.
- The blog MDX glob in `src/lib/blog/posts.ts` is eager: the shared posts chunk can still be a route dependency, but each article is not a separate browser import. Type-only imports and backup files are excluded. The PDF worker is a document-processing worker. No storefront service-worker registration, cache handler, or Workbox integration appeared in app/bootstrap/build sources or public worker filenames.
