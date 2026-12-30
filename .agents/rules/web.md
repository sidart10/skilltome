---
trigger: model_decision
description: Apply when changing files under apps/web/ or packages/design-kit/
paths:
  - "apps/web/**"
  - "packages/design-kit/**"
---

# Web Storefront & Design Kit Rules

- **Stack:** Astro 5 static output + React 19 islands + `@skilltome/design-kit` (Cloudflare Pages project `skilltome`).
- **OKLCH tokens only:** Never write raw hex, `rgb()`, `rgba()`, `hsl()`, or `hsla()` color literals anywhere in `apps/web` (stylesheets, React components, `src/lib`, hooks, layouts, or pages). Compose exclusively from `--fm-*` tokens defined in `packages/design-kit/tokens.css`, `packages/design-kit/kit.css`, or `apps/web/src/styles/app.css`. Enforced for the files listed in `apps/web/test/storefront.test.js`.
- **Dark mode parity:** Keep `:root[data-theme="dark"]` and `@media (prefers-color-scheme: dark) :root:not([data-theme])` in `packages/design-kit/tokens.css` 1:1 identical (pinned by `packages/design-kit/test/design-kit.test.js`).
- **Positioning v2 (everyday-first):** Keep primary cards calm and human-readable. Do not place raw risk scores, commit SHAs, JSON blobs, or terminal commands on gallery cards. NVIDIA SkillSpector verification stays quiet (subtle badge + tooltip, detail tabs, and `/trust`).
- **Minimal progressive-disclosure controls (Platform v2 UI rule):** Use compact, light-weight **`~28px` frosted glass pills** on cards (inverting gently on hover; reserve solid dark fills for active tabs and the single focal sheet CTA). Label buttons with outcome-oriented verbs (`Open`, `Use Bot`, `Add`, `Connect`, `Install`, `Save` / `Saved`) — avoid `"Copy"`, `"Copy URL"`, or `"Copy CLI"` wording on cards or primary buttons, placing quiet icon-only clipboard glyphs inside progressive-disclosure drawers/sheets.
- **CSP & headers:** `npm run build -w @skilltome/web` runs `astro build && node scripts/check-csp.mjs`. Any change affecting inline scripts must update SHA-256 hashes in `apps/web/public/_headers`. Preserve `X-Frame-Options: DENY`, `CSP frame-ancestors 'none'`, `Strict-Transport-Security`, and `must-revalidate` rules.
- **Generated files:** Never commit `apps/web/public/bundles/`. Do not include generated `apps/web/src/data/{catalog,security-reports}.json` in unrelated PRs.
- **Verification:** Run `npm test -w @skilltome/design-kit`, `npm test -w @skilltome/web`, and `npm run build -w @skilltome/web`. For UI, layout, or CSS changes, run `npm run test:browser -w @skilltome/web` after the build. If `storefront.test.js` reports a `dist/` catalog count mismatch, run `npm run build -w @skilltome/web` to refresh stale build output.
