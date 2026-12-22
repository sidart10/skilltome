---
name: release-checker
description: Run Skilltome's pre-release checklist (tests, CSP, CLI npm staging, public-repo hygiene, workflow security) and post-deploy smoke test before shipping.
---

# Release Checker

Use this workflow before committing a release, triggering `.github/workflows/release.yml`, deploying via `wrangler`, or publishing `skilltome` to npm.

## Pre-Release Gates (Local, Read-Only)

1. **Git state & signing:**
   - Verify clean branch and SSH commit signing (`git status -sb`, `git config --get gpg.format`).
2. **Full workspace test suite:**
   - `npm test` — all 8 workspaces must pass (including workflow security checks and OKLCH CSS token checks).
3. **Web build & CSP verification:**
   - `npm run build -w @skilltome/web` — verify `check-csp.mjs` prints zero missing inline script hashes.
4. **CLI standalone staging check:**
   - `node packages/cli/scripts/stage-npm-package.mjs --out /tmp/skilltome-stage-check`
   - `(cd /tmp/skilltome-stage-check && npm pack --dry-run)`
   - Clean up `/tmp/skilltome-stage-check` afterward. Compare staged version with `npm view skilltome version`.
5. **Public MIT hygiene scan:**
   - Confirm no secrets, `.env*`, `.codex/`, `.claude/settings.local.json`, private paths, or personal emails are staged or tracked.
6. **External gates (require explicit maintainer confirmation):**
   - Never run `npm publish`, `wrangler deploy`, `wrangler pages deploy`, or `wrangler d1 migrations apply --remote` without explicit confirmation.

## Post-Deploy Verification

- `npm run smoke-test -- --web-url https://skilltome.xyz --mcp-url https://mcp.skilltome.xyz`
- Confirm `/api/v1/auth/providers` and key routes (`/`, `/kits`, `/setup`, `/trust`, `/privacy`, `/terms`) return expected status codes and security headers.
