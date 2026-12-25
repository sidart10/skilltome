---
name: ticket-and-pr-workflow
description: End-to-end workflow for filing or picking up GitHub Issues, loading scoped area rules, verifying changes locally, and opening compliant signed PRs in Skilltome.
---

# Ticket & PR Workflow

Use this workflow when creating tickets, starting a task, or preparing a pull request in `sidart10/skilltome`.

## Steps

1. **Check active work first:**
   - `gh issue list --state open`
   - `gh pr list --state open`
2. **File a new ticket (when work has no issue yet):**
   - Active tickets live in **GitHub Issues** (not local Markdown folders).
   - Use `.github/ISSUE_TEMPLATE/task.yml` (`[Task]: ...`), `bug.yml` (`[Bug]: ...`), or `ability-submission.yml` (`[Submission]: ...`).
   - Tag with one `area:*`, one `priority:p0..p2`, and one `status:*` label (`status:triage` → `status:ready` → `status:in-progress`).
3. **Branch & load area rules:**
   - Create a branch from `main` (`feat/`, `fix/`, `chore/`, or `docs/`).
   - Read the matching rule file in `.agents/rules/` (`cli.md`, `mcp-worker.md`, `registry.md`, `web.md`, or `workflows.md`) before editing.
   - Never mix `registry/**` manifest changes with `packages/{schema,inspector,catalog}/**` code changes in the same PR.
   - Never commit `apps/web/public/bundles/`, `.env*`, `.dev.vars`, or unrelated generated catalog JSON files.
4. **Verify locally before pushing:**
   - Run `npm run build -w @skilltome/web` (prevents stale `dist/` failures and checks CSP hashes).
   - Run `npm test` (all 8 workspaces must pass).
   - Run `node packages/cli/scripts/stage-npm-package.mjs --out /tmp/skilltome-stage && (cd /tmp/skilltome-stage && npm pack --dry-run) && rm -rf /tmp/skilltome-stage` if `packages/cli/` changed.
   - Run `node packages/catalog/src/pr-inspect.js --files <changed-manifests>` if `registry/` changed.
   - Check `git status -sb` and confirm zero secrets, private paths, personal emails, or employer info are staged.
5. **Commit (signed) & open PR:**
   - Commit normally with SSH/GPG signing (never `--no-gpg-sign`) and verify via `git log -1 --show-signature`.
   - Open the PR with `.github/PULL_REQUEST_TEMPLATE.md` filled out and `Closes #<issue-number>`.
   - Wait for both required checks (`Test, Build, CSP & CLI Stage` and `Registry Inspection`) and `1` approving review before merging.
6. **Maintainer-gated actions:** Never deploy to Cloudflare, mutate remote D1, publish to npm, or update the Official MCP Registry without explicit maintainer (`@sidart10`) confirmation.
