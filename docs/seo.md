# Skilltome SEO, Static Previews & Agent Feeds

How `apps/web` serves static HTML, social preview cards, security headers, and machine-readable AI feeds.

## 1. Preview Strategy

- **Output mode:** Pure static prerendering (`output: 'static'`, `site: 'https://skilltome.xyz'` in `apps/web/astro.config.mjs`). No SSR runtime or bot-vs-human branching exists — crawlers and browsers receive identical static HTML.
- **Social metadata:** `apps/web/src/layouts/Layout.astro` renders `og:type`, `og:site_name`, `og:title`, `og:description`, `og:image` (`https://skilltome.xyz/og-default.png`, `1200×630`), `twitter:card` (`summary_large_image`), `apple-touch-icon.png`, and `favicon.svg`.
- **Theme flash prevention:** Inline `public/theme.js` sets `data-theme` before paint; CSP script hashes are verified at build time by `apps/web/scripts/check-csp.mjs`.

## 2. Route Matrix

| Route (`apps/web/src/pages/`) | Needs SEO | Public-Data-Only | `Cache-Control` (`public/_headers`) | Notes |
|---|---|---|---|---|
| `/` (`index.astro`) | Yes | Yes | `public, max-age=0, must-revalidate` | 18 SSR gallery cards; hydrates against `/api/v1/catalog-index.json`. |
| `/ability/[id]` | Yes | Yes | `public, max-age=0, must-revalidate` | One static page per published ability; zero raw risk scores or terminal commands in headline copy. |
| `/kits` (`kits.astro`) | Yes | Yes | `public, max-age=0, must-revalidate` | Curated Starter Kits (`@skilltome/schema`). |
| `/setup` (`setup.astro`) | Yes | Yes | `public, max-age=0, must-revalidate` | Hosted MCP & in-app setup guides. |
| `/trust` (`trust.astro`) | Yes | Yes | `public, max-age=0, must-revalidate` | Aggregate scan summary (`security-summary.json`). |
| `/links` (`links.astro`) | Yes | Yes | `public, max-age=0, must-revalidate` | Official channel hub; zero payout links. |
| `/submit` (`submit.astro`) | Minimal | Yes | `public, max-age=0, must-revalidate` | Repo pointer submission form. |
| `/privacy`, `/terms` | Yes | Yes | `public, max-age=0, must-revalidate` | Static legal documents pinned to code by `storefront.test.js`. |
| `/grokbot` (`grokbot.astro`) | Redirect | Yes | `public, max-age=0, must-revalidate` | Redirects/links to Grokbot view on `/`. |
| `/account`, `/kit`, `/oauth/authorize` | No | Static shell only (zero PII in HTML) | `public, max-age=0, must-revalidate` | Hydrate private state strictly client-side from `mcp.skilltome.xyz` with `Cache-Control: no-store`. |
| `/404` (`404.astro`) | No | Yes | Default | Static not-found page. |
| `/s/[id]` (`s/[id].ts`) | Bot/AI | Yes | `public, max-age=0, must-revalidate` | `Content-Type: text/plain; charset=utf-8`; consumed by MCP `load_ability`. |
| `/api/v1/*` (static JSON builds) | API | Yes | `public, max-age=0, must-revalidate` | `catalog.json`, `catalog-index.json`, `kits.json`, `abilities/[id].json`. |
| `/llms.txt`, `/llms-*.txt`, `/llms-full.txt` | AI/Bot | Yes | `public, max-age=0, must-revalidate` | Compact index switches on above `400` items (`LLMS_COMPACT_THRESHOLD` in `apps/web/src/lib/llms-feeds.ts:3`), linking 6 shards (`skills`, `plugins`, `mcps`, `agents`, `teams`, `routines`). |
| `/robots.txt`, `/sitemap.xml` | Yes | Yes | Default | Generated statically at build time. |
| `/_astro/*` | No | Yes | `public, max-age=31536000, immutable` | Content-hashed client bundles & styles. |

## 3. Metadata Sanitization & Security Headers

- Static HTML and feeds escape/render catalog metadata via Astro JSX and `apps/web/src/lib/{short-doc,llms-feeds}.ts`. `storefront.test.js` guards against `License: undefined`, dead `.zip` links on hosted pointers, and terminal commands on public pages/feeds.
- Global headers in `apps/web/public/_headers`:
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Content-Security-Policy` with exact SHA-256 hashes for inline scripts (`default-src 'self'`, `frame-ancestors 'none'`, `connect-src 'self' https://mcp.skilltome.xyz`).
