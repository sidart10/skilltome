# Skilltome Configuration & Secrets Inventory

Complete inventory of environment variables, bindings, and secrets across `apps/mcp-worker`, `apps/web`, and `.github/workflows/`. **Zero secret values belong in Git or chat.**

## 1. Cloudflare Worker (`apps/mcp-worker`)

### Public Vars & Bindings (`apps/mcp-worker/wrangler.jsonc`)

| Name | Used By | Scope | Source | Risk / Notes |
|---|---|---|---|---|
| `PUBLIC_BASE_URL` | `auth.js`, `worker.js` | Server (public) | `wrangler.jsonc` (`https://skilltome.xyz`) | Low; drives CORS, redirects, and `load_ability` `/s/<id>` base URL. |
| `MCP_BASE_URL` | `auth.js`, `worker.js` | Server (public) | `wrangler.jsonc` (`https://mcp.skilltome.xyz`) | Low; drives OAuth issuer & resource audience checks. |
| `BETTER_AUTH_URL` | `auth.js`, `worker.js` | Server (public) | `wrangler.jsonc` (`https://mcp.skilltome.xyz`) | Low; determines `isProductionBaseUrl` cookie domain/flags. |
| `CATALOG_URL` | `worker.js` | Server (public) | `wrangler.jsonc` (`https://skilltome.xyz/api/v1/catalog.json`) | Low; cached 120s in isolate memory. |
| `TELEMETRY_DB` | `auth.js`, `catalog-fts.js`, `scheduler.js`, `submissions.js`, `telemetry.js`, `worker.js` | Server binding | D1 `skilltome-db` | Critical; holds all 25 tables. |
| `BUNDLES_BUCKET` | `r2-bundles.js` | Server binding (optional, Phase B) | Unbound by default | Medium; only used when `ENABLE_R2_BUNDLES="true"`. |
| `ASSETS` / `CATALOG_JSON` | `worker.js` | Server binding / test injection | Optional test/override bindings | Not set in production `wrangler.jsonc`. |

### Optional Feature Flags (Unset / OFF in Production)

| Name | Used By | Default | Effect When Enabled |
|---|---|---|---|
| `ALLOW_DEV_ORIGINS` | `auth.js` | unset (`false`) | Permits `localhost`, `127.0.0.1`, and `*.skilltome.pages.dev` CORS/CSRF origins. Local dev only (`.dev.vars.example`). |
| `ALLOW_EMAIL_PASSWORD` | `auth.js` | unset (`false`) | Re-enables email/password signup/sign-in. Disabled in prod (OAuth only). |
| `ENABLE_D1_FTS_SEARCH` | `catalog-fts.js` | unset (`false`) | Phase B: switches search/catalog queries to D1 FTS5 (`abilities_fts`). Keep OFF until ~1,000 items + approval. |
| `ENABLE_R2_BUNDLES` | `r2-bundles.js` | unset (`false`) | Phase B: serves `.skill`/`.zip`/`.mcpb` from `BUNDLES_BUCKET`. Keep OFF until ~1,000 items + approval. |
| `GITHUB_DISPATCH_REPO` | `scheduler.js` | `sidart10/skilltome` | Target repo for Cron `workflow_dispatch` and alert issues. |
| `AGENTMAIL_ALERTS_ENABLED` | `scheduler.js` | unset (`false`) | Enables critical-only AgentMail email hook alongside GitHub alert issues. |

### Worker Secrets (`wrangler secret put`)

| Name | Used By | Rotation / Expiry | Risk |
|---|---|---|---|
| `BETTER_AUTH_SECRET` | `auth.js`, `worker.js` | Rotate on suspected leak (invalidates active sessions & OAuth state; also keys HMAC rate-limit buckets) | **High** — session forgery & OAuth token encryption key derivation. |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | `auth.js` | GitHub OAuth app settings | **High** — social sign-in hijack. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | `auth.js` | GCP OAuth Web Client | **High** — social sign-in hijack. |
| `ADMIN_API_TOKEN` | `worker.js` (`>=24` chars required) | Must match GitHub secret `SKILLTOME_ADMIN_TOKEN`; rotate on leak | **Critical** — controls quarantine, `auto_merge_enabled`, budgets, quotas, and FTS5 sync. |
| `GITHUB_SUBMISSIONS_TOKEN` | `submissions.js` | Fine-grained PAT (`issues: write` on `sidart10/skilltome` only); track expiry in maintainer reminders | **Medium** — issue spam if leaked. |
| `GITHUB_DISPATCH_TOKEN` | `scheduler.js` | Fine-grained PAT (`actions: write`, `issues: write` on `sidart10/skilltome` only); track expiry in maintainer reminders | **High** — can dispatch workflows / consume CI budget. |
| `GITHUB_ISSUES_TOKEN` | `scheduler.js` | Optional separate `issues: write` PAT (falls back to `GITHUB_DISPATCH_TOKEN`) | **Medium** — rolling alert issues. |
| `AGENTMAIL_API_KEY`, `AGENTMAIL_INBOX_ID`, `ALERT_EMAIL_TO` | `scheduler.js` | Optional; unused while `AGENTMAIL_ALERTS_ENABLED` is unset | **Medium** — outbound alert email only. |

## 2. GitHub Actions Secrets & Repository Variables

| Name | Type | Workflows | Rotation / Risk |
|---|---|---|---|
| `CLOUDFLARE_API_TOKEN` | Secret | `release.yml` | Scoped Cloudflare Pages/Workers token; rotate yearly (reminder set 7 days prior). **Critical**. |
| `CLOUDFLARE_ACCOUNT_ID` | Secret | `release.yml` | Deployment target account ID. **Low-Medium**. |
| `SKILLTOME_ADMIN_TOKEN` | Secret | `discover-catalog.yml` | Matches Worker `ADMIN_API_TOKEN`; reads `auto_merge_enabled`. **High**. |
| `GITHUB_TOKEN` | Built-in Secret | `discover-catalog.yml`, `ingest-submission.yml`, `inspect-pr.yml`, `release.yml`, `upstream-outdated.yml` | Ephemeral per-job token scoped by explicit job `permissions:`. |
| `ANTHROPIC_API_KEY` | Secret (optional fallback) | `discover-catalog.yml`, `ingest-submission.yml`, `inspect-pr.yml`, `release.yml` | **Not stored on `sidart10/skilltome`** (keyless OIDC used on `main`); fork fallback only. |
| `ANTHROPIC_ORGANIZATION_ID`, `ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_SERVICE_ACCOUNT_ID`, `ANTHROPIC_WORKSPACE_ID` | Repo vars | `discover-catalog.yml`, `ingest-submission.yml`, `release.yml` | Non-secret WIF OIDC config (`id-token: write`, `refs/heads/main` only; `inspect-pr.yml` excluded). |
| `AUTO_MERGE_ENABLED` | Repo var | `discover-catalog.yml` | Dual kill switch (must ALSO match D1 `runtime_config.auto_merge_enabled = '1'`). |

## 3. Storefront (`apps/web`) — Zero Client Secrets

Confirmed by code scan (`import.meta.env` / `process.env` search across `apps/web/src/`): **zero secrets or server tokens are read or bundled into `apps/web/dist/`**. Public endpoints (`https://skilltome.xyz`, `https://mcp.skilltome.xyz`) are constants matching `apps/web/public/_headers` `connect-src`.

## 4. Pre-Go-Live & Local Dev Checklist

- Local Worker dev uses gitignored `apps/mcp-worker/.dev.vars` copied from [`apps/mcp-worker/.dev.vars.example`](../apps/mcp-worker/.dev.vars.example).
- Confirm `ALLOW_DEV_ORIGINS` and `ALLOW_EMAIL_PASSWORD` remain unset in production.
- Confirm `ENABLE_D1_FTS_SEARCH` and `ENABLE_R2_BUNDLES` remain unset until ~1,000 items and maintainer approval.
- Never print secrets, PATs, or `.dev.vars` values in logs, PRs, or issues.
- Track expiring fine-grained PATs and Cloudflare API tokens ahead of expiration (see [DEPLOY.md](../DEPLOY.md)).
