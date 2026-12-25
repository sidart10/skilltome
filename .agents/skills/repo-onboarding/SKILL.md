---
name: repo-onboarding
description: Verify Day-1 readiness for the Skilltome monorepo — Node/signing setup, web build + CSP check, full test suite, optional Worker/scanner tools, hygiene check, and open GitHub Issues.
---

# Repo Onboarding

Use this workflow when setting up Skilltome for the first time or checking that a local environment is ready to contribute.

## Steps

1. **Check toolchain prerequisites:**
   - `node -v` (requires `>=20`; CI uses `22`).
   - `gh auth status` (required for reading/filing GitHub Issues and PRs).
   - `git config --get gpg.format && git config --get commit.gpgsign` (commits must be signed).
   - Optional: `which wrangler` (use installed `wrangler`, never `npx wrangler`).
   - Optional: `which skillspector skillevaluator` (only needed for strict local Stage 1 scans; CI runs them on PRs).
2. **Install dependencies & run baseline verification:**
   - `npm install`
   - `npm run build -w @skilltome/web` (refreshes `apps/web/dist/` and verifies CSP hashes).
   - `npm test` (all 8 workspaces must pass).
3. **Verify standalone CLI staging (read-only temp dir):**
   - `node packages/cli/scripts/stage-npm-package.mjs --out /tmp/skilltome-stage-check && (cd /tmp/skilltome-stage-check && npm pack --dry-run) && rm -rf /tmp/skilltome-stage-check`
4. **Optional local Worker check (only if working on `apps/mcp-worker/`):**
   - Copy `apps/mcp-worker/.dev.vars.example` to `apps/mcp-worker/.dev.vars` (gitignored).
   - Run `npm run db:migrate:local -w @skilltome/mcp-worker` and `npm run dev -w @skilltome/mcp-worker`.
5. **Check repo rules & open work:**
   - Read `AGENTS.md`, `CONTRIBUTING.md`, and `docs/README.md`.
   - Run `gh issue list --state open` and `gh pr list --state open` to pick up an unblocked ticket.
6. **Report:** Summarize which checks passed, which optional tools are missing, and a recommended first issue.
