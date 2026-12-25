# Contributing to Skilltome

Thanks for helping build Skilltome. This is a **public MIT monorepo**, so keep commits free of secrets, `.env*`, `.dev.vars`, private filesystem paths, personal emails, or unrelated employer details.

## Where Tickets Live & How to Add Them

Active tickets live in **GitHub Issues**: <https://github.com/sidart10/skilltome/issues>

Use the structured forms in `.github/ISSUE_TEMPLATE/` (blank issues are disabled):

| Form | When to use | Default labels |
|---|---|---|
| `task.yml` (`[Task]: ...`) | Engineering work, enhancements, or docs | `enhancement`, `status:triage` |
| `bug.yml` (`[Bug]: ...`) | Defects in web, Worker, CLI, inspector, or CI | `bug`, `status:triage` |
| `ability-submission.yml` (`[Submission]: ...`) | New pointer manifests (also pre-filled by [skilltome.xyz/submit](https://skilltome.xyz/submit)) | `ability-submission`, `stage-1-gate` |

Specs and architecture decisions live in `docs/plans/` and `docs/adr/` rather than inside issues.

### Label Taxonomy

- **Status (lifecycle):** `status:triage` → `status:ready` → `status:in-progress` → `status:blocked` / `status:ready-for-human`
- **Priority:** `priority:p0` (urgent/outage), `priority:p1` (important/next), `priority:p2` (nice to have)
- **Area:** `area:web`, `area:mcp-worker`, `area:cli`, `area:registry`, `area:inspector`, `area:catalog`, `area:crawler`, `area:design-kit`, `area:docs`, `area:ci`
- **Submission pipeline:** `ability-submission`, `stage-1-gate`, `ready-for-pr`, `auto-pr`, `pr-opened`, `needs-changes`, `rejected`

To browse or file tickets from the terminal:

```bash
gh issue list --state open
gh issue create --template task.yml
```

## Branching & Pull Request Workflow

1. **Pick or file a ticket** and check open PRs (`gh pr list`) so work does not collide.
2. **Read the scoped rules** for the area you touch (`.agents/rules/` — linked from [AGENTS.md](AGENTS.md)).
3. **Create a branch** from `main`:
   - `feat/<short-name>` for new features
   - `fix/<short-name>` for bug fixes
   - `chore/<short-name>` for maintenance, tooling, or registry updates
   - `docs/<short-name>` for documentation
4. **Sign every commit** (SSH or GPG). Never bypass commit signing (`--no-gpg-sign`):
   ```bash
   git config --get gpg.format
   git config --get commit.gpgsign
   ```
5. **Respect hard PR boundaries:**
   - **Never mix `registry/**` manifest changes with `packages/{schema,inspector,catalog}/**` code changes** in the same PR (`inspect-pr.yml` blocks this by design).
   - **Never commit `apps/web/public/bundles/`** (gitignored) or unrelated generated `apps/web/src/data/{catalog,security-reports,security-summary}.json` files.
   - **Never vendor third-party code** into `registry/`. Only lightweight pointer manifests are allowed.
   - **Keep everyday storefront copy terminal-free** — end-user setup steps on `skilltome.xyz` and `README.md` use in-app actions, never `npx` or terminal installs.
6. **Verify locally before pushing:**
   ```bash
   npm run build -w @skilltome/web   # refreshes dist/ and validates CSP hashes
   npm test                           # all 8 workspaces must pass
   ```
   - If you touched `packages/cli/`, also run the standalone staging dry-run:
     ```bash
     node packages/cli/scripts/stage-npm-package.mjs --out /tmp/skilltome-stage && (cd /tmp/skilltome-stage && npm pack --dry-run) && rm -rf /tmp/skilltome-stage
     ```
   - If you touched `registry/`, also run:
     ```bash
     node packages/catalog/src/pr-inspect.js --files <changed-manifest-paths>
     ```
7. **Open a PR** using `.github/PULL_REQUEST_TEMPLATE.md` and link the ticket (`Closes #<number>`).

## Required Checks & Merge Policy on `main`

`main` enforces:
- **Required CI checks:** `Test, Build, CSP & CLI Stage` (`pr-gate.yml`) and `Registry Inspection` (`inspect-pr.yml`).
- **Required reviews:** `1` approving review (code owners in `.github/CODEOWNERS` are auto-requested on sensitive paths and default changes).
- **`enforce_admins: true`**, no force pushes, no branch deletions.

## Maintainer-Gated Actions

The following actions affect production or billed accounts and require **explicit maintainer (`@sidart10`) approval** before running:
- Production deploys (`.github/workflows/release.yml`, `wrangler deploy`, `wrangler pages deploy`)
- Remote Cloudflare D1 migrations or row mutations (`wrangler d1 ... --remote`)
- Publishing `skilltome` to npm or updating the Official MCP Registry listing
- Enabling paid Cloudflare plans, R2/FTS5 Phase B scaling flags, or new API spend
