# @skilltome/web

Astro 5 static storefront with React 19 islands and Tailwind v4, deployed to Cloudflare Pages (`skilltome.xyz`). Built on top of `@skilltome/design-kit` (OKLCH `--fm-*` tokens only) and `@skilltome/schema`.

## Commands

```bash
npm run dev -w @skilltome/web     # local dev server at http://127.0.0.1:4321
npm run build -w @skilltome/web   # astro build + CSP hash verification (check-csp.mjs)
npm test -w @skilltome/web        # storefront, legal, token, and bundle contract tests
```

> If `npm test -w @skilltome/web` reports a `dist/` count mismatch against `catalog.json`, run `npm run build -w @skilltome/web` to refresh stale build output.

## Rules & Design Reference

- Scoped rules: [`.agents/rules/web.md`](../../.agents/rules/web.md)
- Design tokens & dark-mode parity: [`packages/design-kit/README.md`](../../packages/design-kit/README.md)
