# Skilltome — Production Deployment & Release Runbook

Personal side project (~$0/mo fixed on Cloudflare Pages + Workers + D1 free tier).
Verify `wrangler whoami` and `npm whoami` point to the intended maintainer accounts before running any deploy or publish command.

On macOS with Homebrew, invoke `/opt/homebrew/bin/wrangler` (or `wrangler` if it is on `PATH`) rather than `npx wrangler`.

## 1. Provision Cloudflare D1 Database

```bash
cd apps/mcp-worker
wrangler d1 create skilltome-db
# Copy the returned database_id into apps/mcp-worker/wrangler.jsonc
wrangler d1 migrations apply skilltome-db --remote
```

## 2. Deploy Hosted MCP Worker (`mcp.skilltome.xyz`)

```bash
cd apps/mcp-worker
wrangler deploy
```

## 3. Compile Catalog + Everyday Bundles & Deploy Storefront to Cloudflare Pages

**Release catalog changes with `.github/workflows/release.yml`** (`workflow_dispatch`, `skip_deploy=false`), which needs the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets. A local build without Anthropic credentials scores code-backed abilities with the offline heuristic, which passes items the live judge withholds. Deploy by hand only for site-only changes, with the committed catalog data and the matching bundles already in `apps/web/public/bundles/` (gitignored); if those are missing or stale, use `release.yml`:

```bash
npm run build -w @skilltome/web
wrangler pages deploy apps/web/dist --project-name skilltome --branch main
```

## 4. Run Production Smoke Tests

```bash
node scripts/smoke-test.mjs \
  --web-url https://skilltome.xyz \
  --mcp-url https://mcp.skilltome.xyz
```

## 5. Stage & Publish Standalone `skilltome` CLI

```bash
npm run stage:npm -w @skilltome/cli
(cd .cache/npm-stage/skilltome && npm pack --dry-run)
# Only after explicit maintainer confirmation:
# (cd .cache/npm-stage/skilltome && npm publish --access public)
```

## 6. Automated Workflows & Cloud Orchestration

- `main` requires two checks on every PR: `Test, Build, CSP & CLI Stage` (`pr-gate.yml`) and `Registry Inspection` (`inspect-pr.yml`). Bot PRs start both by dispatch, and each reports back as a commit status.
- Push to `main` activates PR gates (`pr-gate.yml`, `inspect-pr.yml`, `generated-files-guard.yml`), daily production smoke checks (`prod-smoke-test.yml`), and weekly upstream SHA drift reporting (`upstream-outdated.yml`).
- **Cloudflare Cron Triggers (`apps/mcp-worker/wrangler.jsonc`):**
  - `0 3 * * *` — daily session/token/telemetry cleanup.
  - `17 4 * * *` — `remote-mcp` endpoint health probes + dispatches `discover-catalog.yml` (`mode=official-sync`).
  - `23 14 * * *` — `skillsmp.com` quota check (`<=50/day`) + dispatches `discover-catalog.yml` (`mode=viral-scout`, batched Tier B digest PR `<=15` items).
  - `37 5 * * SUN` — weekly deep audit + `remote-mcp` sweep + dispatches `discover-catalog.yml` (`mode=deep-audit`, `dry_run=true`).
- **Secrets & variables (opt-in; disabled by default):**
  - Worker secret `GITHUB_DISPATCH_TOKEN`: fine-grained PAT scoped strictly to `actions: write` for `workflow_dispatch`.
  - Worker secret `GITHUB_ISSUES_TOKEN`: separate fine-grained PAT scoped to `issues: write` for GitHub-first rolling `drift-hold` / `priority:critical` alerts (falls back to `GITHUB_DISPATCH_TOKEN` only if both scopes were granted).
  - GitHub Actions secret `SKILLTOME_ADMIN_TOKEN`: optional bearer token matching Worker `ADMIN_API_TOKEN` so `discover-catalog.yml` can read D1 `auto_merge_enabled` (fails closed to `false` when unset).
  - GitHub Actions Workload Identity Federation (OIDC, keyless default for `main`-branch workflows): set non-secret repository variables `ANTHROPIC_ORGANIZATION_ID`, `ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_SERVICE_ACCOUNT_ID`, and `ANTHROPIC_WORKSPACE_ID` (`workspace:inference`, `refs/heads/main`). `discover-catalog.yml` (`discover`), `release.yml` (`scan_shards`), and `ingest-submission.yml` (`inspect`) declare job-level `id-token: write`, exchange the GitHub OIDC JWT via `scripts/exchange-anthropic-oidc.mjs` (`Authorization: Bearer`, step-scoped via `0600` temp file, never written to `GITHUB_ENV`), auto-refresh mid-run in `packages/inspector/src/stage2.js` (`90s` proactive leeway + single `401` retry, handling GitHub's `~597s` JWT TTL cap), and `unset ANTHROPIC_API_KEY` on success. `inspect-pr.yml` intentionally stays excluded from `id-token: write` (runs real SkillSpector + deterministic Stage 2 on PRs).
  - GitHub Actions secret `ANTHROPIC_API_KEY`: optional fallback for third-party forks without WIF configured (not stored on `sidart10/skilltome`; `$15/mo` soft alert issue, `$25/mo` hard stop, `100` calls/day cap; mirror the `$25/mo` cap inside the Anthropic Console).
  - Dual auto-merge kill switch: requires **both** GitHub repo variable `AUTO_MERGE_ENABLED=true` **and** D1 `runtime_config` `auto_merge_enabled='1'`.
  - Optional AgentMail alerts remain **disabled by default** (`AGENTMAIL_ALERTS_ENABLED` unset) and only fire for `severity: 'critical'` quarantine/rollback/spend-cap events when explicitly enabled.
- Trigger `.github/workflows/discover-catalog.yml` once with `dry_run=true` before enabling scheduled dispatches.

## 7. `<60 s` Incident Rollback & Emergency Overrides

Run `node scripts/rollback-dry-run.mjs` anytime to print and verify the complete non-destructive recovery checklist:

1. **Flip the dual auto-merge kill switch OFF:**
   ```bash
   gh variable set AUTO_MERGE_ENABLED --body false
   wrangler d1 execute skilltome-db --remote --command "UPDATE runtime_config SET value='0', updated_at=$(date +%s000) WHERE key='auto_merge_enabled';"
   ```
2. **Roll back Cloudflare Pages (`skilltome.xyz`) via REST API & Worker (`mcp.skilltome.xyz`) via Wrangler:**
   ```bash
   curl -sfS -X POST "https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/pages/projects/skilltome/deployments/<PREVIOUS_DEPLOYMENT_ID>/rollback" \
     -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
     -H "Content-Type: application/json"
   cd apps/mcp-worker && wrangler rollback <PREVIOUS_VERSION_ID> --yes
   ```
   *(Wrangler's `rollback` command is Workers-only; Pages rollback uses the Cloudflare REST API.)* `.github/workflows/release.yml` also snapshots both IDs before deploy and executes these rollbacks loudly if Worker deploy or `scripts/smoke-test.mjs` fails.
3. **Quarantine a single ability immediately (<1 min suppression across MCP, REST, bundles, and storefront):**
   ```bash
   wrangler d1 execute skilltome-db --remote --command "INSERT INTO ability_lifecycle (ability_id, state, reason, effective_at, updated_at) VALUES ('<ABILITY_ID>', 'quarantined', 'Incident hold', $(date +%s000), $(date +%s000)) ON CONFLICT(ability_id) DO UPDATE SET state='quarantined', reason=excluded.reason, effective_at=excluded.effective_at, updated_at=excluded.updated_at;"
   ```
4. **Re-verify live health:**
   ```bash
   node scripts/smoke-test.mjs --web-url https://skilltome.xyz --mcp-url https://mcp.skilltome.xyz
   ```

## 8. Phase B Scaling Activation (`~1,000+` Items — Owner Approval Required)

**Do NOT enable Phase B prior to reaching `~1,000` abilities and obtaining explicit owner approval for Cloudflare Workers Paid (`$5/mo`).** Both flags remain OFF by default in `apps/mcp-worker/wrangler.jsonc`.

1. **Upgrade Worker plan (`$5/mo` Workers Paid) in Cloudflare Dashboard** to lift the `10 ms` Free CPU limit and raise D1 / subrequest ceilings.
2. **Apply migration `0009_catalog_fts5.sql` remotely & seed D1 FTS5 mirror:**
   ```bash
   cd apps/mcp-worker
   /opt/homebrew/bin/wrangler d1 migrations apply skilltome-db --remote
   curl -sfS -X POST "https://mcp.skilltome.xyz/api/v1/admin/catalog/sync" \
     -H "Authorization: Bearer ${ADMIN_API_TOKEN}" \
     -H "Content-Type: application/json" \
     --data-binary @../web/src/data/catalog.json
   ```
   Then set `"ENABLE_D1_FTS_SEARCH": "true"` in `apps/mcp-worker/wrangler.jsonc` and deploy the Worker.
3. **Provision Cloudflare R2 Free Tier (`10 GB`, `$0` egress) & plan canonical uploads:**
   ```bash
   /opt/homebrew/bin/wrangler r2 bucket create skilltome-bundles
   node packages/catalog/src/r2-sync.js --json   # dry-run plan (one .zip per .skill/.zip)
   ```
   Upload planned objects with `/opt/homebrew/bin/wrangler r2 object put skilltome-bundles/<r2Key> --file <localPath>`, bind `BUNDLES_BUCKET` (`r2_buckets`) in `wrangler.jsonc`, and set `"ENABLE_R2_BUNDLES": "true"`.
4. **Rollback Phase B anytime in `<60 s`:** Set `"ENABLE_D1_FTS_SEARCH": "false"` and `"ENABLE_R2_BUNDLES": "false"` and redeploy — Pages static bundles and `catalog.json` remain active fallbacks.
