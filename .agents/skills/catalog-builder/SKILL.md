---
name: catalog-builder
description: Compile Skilltome's catalog index, security reports, and everyday bundles, verify schema/CSP invariants, and build the Astro static storefront.
---

# Catalog Builder

Use this workflow after approved changes under `registry/` or `packages/schema/src/starter-kits.js`.

## Steps

1. **Compile catalog data:**
   - Full build (including gitignored everyday bundles in `apps/web/public/bundles/`):
     `npm run build:catalog`
   - Metadata-only check (skips writing `.skill`/`.zip` bundles):
     `node packages/catalog/src/cli.js --no-bundles --strict`
   - In CI / strict security verification, pass `--require-external-cli` when NVIDIA SkillSpector `v2.12.0` and SkillEvaluator `1.5.0` are installed.
2. **Verify compiled invariants:**
   - `npm test -w @skilltome/catalog`
   - Confirm `apps/web/public/bundles/` remains untracked by Git (`git status -sb`).
3. **Build storefront & verify CSP hashes:**
   - `npm run build -w @skilltome/web` (runs `astro build && node scripts/check-csp.mjs`).
4. **Run web contract tests:**
   - `npm test -w @skilltome/web` (validates `catalog.json`, `security-reports.json`, Starter Kits refs, OKLCH tokens, legal disclosures, and Open Codex assets).
5. **Report:** Note total abilities, category breakdown, any warnings/quarantined items, and CSP hash count.
