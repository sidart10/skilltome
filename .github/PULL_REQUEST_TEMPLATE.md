## Summary

<!-- Describe what this PR changes and why. -->

## Linked Issue

Closes #<!-- issue number -->

## Area Touched

- [ ] `apps/web`
- [ ] `apps/mcp-worker`
- [ ] `packages/cli`
- [ ] `registry/` *(cannot be mixed with `packages/{schema,inspector,catalog}/`)*
- [ ] `packages/schema` / `packages/inspector` / `packages/catalog` / `packages/crawler`
- [ ] `packages/design-kit`
- [ ] `docs/` / `.github/` / agent harness

## Verification

- [ ] `npm run build -w @skilltome/web` *(refreshes `dist/` and checks CSP hashes)*
- [ ] `npm test` *(all 8 workspaces pass)*
- [ ] `node packages/cli/scripts/stage-npm-package.mjs --out /tmp/skilltome-stage && (cd /tmp/skilltome-stage && npm pack --dry-run)` *(if `packages/cli/` changed)*
- [ ] `node packages/catalog/src/pr-inspect.js --files <changed-manifests>` *(if `registry/` changed)*

## Guardrails

- [ ] Commits are signed (SSH or GPG).
- [ ] No secrets, `.env*`, `.dev.vars`, private filesystem paths, personal emails, or employer info.
- [ ] Does not mix `registry/**` changes with `packages/{schema,inspector,catalog}/**` code changes.
- [ ] Does not commit `apps/web/public/bundles/` or unrelated generated catalog JSON files.
- [ ] No production deploy, live D1 mutation, or `npm publish` was run without explicit maintainer approval.
