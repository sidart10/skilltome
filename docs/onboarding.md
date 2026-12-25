# Day-1 Onboarding Guide

Welcome to Skilltome. This guide gets you from a fresh clone to a green test suite, running local services, and your first merged PR.

## 1. Prerequisites

| Tool | Requirement | Notes |
|---|---|---|
| **Node.js** | `>= 20` (**22** recommended) | CI runs on Node 22. |
| **Git + Commit Signing** | SSH or GPG signing enabled | `main` expects signed commits; never use `--no-gpg-sign`. |
| **GitHub CLI (`gh`)** | Authenticated (`gh auth status`) | Needed to browse/create GitHub Issues, open PRs, and inspect CI. |
| **Wrangler** *(optional)* | Installed globally (e.g. Homebrew or `npm i -g wrangler`) | Needed only for local Worker/D1 dev (`apps/mcp-worker`). Use installed `wrangler`, never `npx wrangler`. |
| **Python 3.12** *(optional)* | `skillspector==2.12.0` + `skillevaluator==1.5.0` | Needed only for local strict Stage 1 manifest scans; CI (`inspect-pr.yml`) runs these automatically on PRs. |

Verify SSH/GPG signing is configured:

```bash
git config --get gpg.format
git config --get commit.gpgsign
```

## 2. Clone & First-Run Verification

```bash
git clone https://github.com/sidart10/skilltome.git
cd skilltome
npm install
npm run build -w @skilltome/web
npm test
```

> **Tip:** Always run `npm run build -w @skilltome/web` before `npm test` if `apps/web/dist/` already exists from an earlier commit — `storefront.test.js` checks built `dist/` artifacts against the committed `catalog.json`.

Optional standalone CLI packaging dry-run:

```bash
node packages/cli/scripts/stage-npm-package.mjs --out /tmp/skilltome-stage-check \
  && (cd /tmp/skilltome-stage-check && npm pack --dry-run) \
  && rm -rf /tmp/skilltome-stage-check
```

## 3. Running Services Locally

### Storefront (`apps/web`)

```bash
npm run dev -w @skilltome/web
```

Opens at `http://127.0.0.1:4321`.

### Hosted MCP Worker + Local D1 (`apps/mcp-worker`)

```bash
cp apps/mcp-worker/.dev.vars.example apps/mcp-worker/.dev.vars
# Edit apps/mcp-worker/.dev.vars with a local random BETTER_AUTH_SECRET
npm run db:migrate:local -w @skilltome/mcp-worker
npm run dev -w @skilltome/mcp-worker
```

Starts at `http://127.0.0.1:8787`. Never commit `.dev.vars` (gitignored).

### Catalog Metadata Check (`packages/catalog`)

```bash
node packages/catalog/src/cli.js --no-bundles --strict
```

Validates manifests and metadata without writing gitignored `.skill`/`.zip` bundles.

## 4. Using the Built-In AI Agent Harness

Skilltome ships its rules and workflows directly in the repo so **Claude Code**, **Codex**, **Antigravity**, and **Cursor / Grok Build** load them automatically on clone:

- **`AGENTS.md`** — Single instruction entry point and task-to-rule router.
- **`.agents/rules/`** — Path-scoped rules (`cli.md`, `mcp-worker.md`, `registry.md`, `web.md`, `workflows.md`). `.claude/rules` symlinks here.
- **`.agents/skills/`** — Step-by-step reusable workflows. `.claude/skills` symlinks here.

| Skill | When to invoke |
|---|---|
| `repo-onboarding` | Verify local environment, tools, signing, tests, and open tickets. |
| `ticket-and-pr-workflow` | File or triage GitHub Issues, check area rules, and ship PRs cleanly. |
| `ability-importer` | Add a new SHA-pinned pointer manifest under `registry/`. |
| `ability-reviewer` | Review a manifest PR for schema, SPDX, SkillSpector findings, and copy. |
| `catalog-builder` | Recompile catalog JSON/security reports, verify CSP, and build `apps/web`. |
| `mcp-doctor` | Diagnose `/mcp`, `/mcp/personal`, OAuth 2.1, and D1 migrations. |
| `release-checker` | Run pre-release checks and post-deploy smoke tests. |
| `upstream-drift-check` | Compare pinned 40-char SHAs against upstream GitHub HEADs. |

Local observability configs (`.claude/langfuse.json`, `.codex/`, `.pi/`, `.antigravity/langfuse.json`) are gitignored and optional.

## 5. Common Pitfalls

1. **Stale `apps/web/dist/` failing `storefront.test.js`:** You'll see a count mismatch (e.g., `244 !== 243`). Fix by running `npm run build -w @skilltome/web`.
2. **Mixing `registry/` and code in one PR:** `inspect-pr.yml` fails immediately if a PR changes both `registry/**` and `packages/{schema,inspector,catalog}/**`. Always open separate PRs.
3. **Raw color literals in `apps/web/`:** Hex, `rgb()`, `rgba()`, `hsl()`, and `hsla()` literals fail `storefront.test.js`. Use `--fm-*` OKLCH tokens from `@skilltome/design-kit`.
4. **CSP inline script hash mismatch:** If you touch inline scripts in `apps/web/`, update the SHA-256 hashes in `apps/web/public/_headers` until `npm run build -w @skilltome/web` passes `check-csp.mjs`.
5. **Public-repo hygiene:** Never commit secrets, `.env*`, `.dev.vars`, private filesystem paths, personal emails, or employer info.
6. **Generated artifacts:** Never commit `apps/web/public/bundles/` or unrelated updates to `apps/web/src/data/{catalog,security-reports,security-summary}.json`.

## 6. Day-1 Checklist

- [ ] Clone repo and run `npm install && npm run build -w @skilltome/web && npm test` (all 8 workspaces pass).
- [ ] Confirm Git commit signing is active (`git config --get commit.gpgsign`).
- [ ] Start the storefront locally (`npm run dev -w @skilltome/web`) and open `http://127.0.0.1:4321`.
- [ ] Read [CONTRIBUTING.md](../CONTRIBUTING.md), [docs/architecture.md](architecture.md), and [CONTEXT.md](../CONTEXT.md).
- [ ] Run `gh issue list --state open` and pick a `status:ready` ticket (or file a new one with `.github/ISSUE_TEMPLATE/`).
- [ ] Open a small signed PR and confirm both `Test, Build, CSP & CLI Stage` and `Registry Inspection` pass.
