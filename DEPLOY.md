# Skilltome — Production Deployment & Release Runbook

Personal side project (~$0/mo fixed on Cloudflare Pages + Workers + D1 free tier).
**Never run deploy/publish commands against Samba work accounts.** Verify `wrangler whoami` and `npm whoami` point to your personal accounts first.

## 1. Provision Cloudflare D1 Telemetry Database

```bash
cd apps/mcp-worker
npx wrangler d1 create skilltome-telemetry
# Copy the returned database_id into apps/mcp-worker/wrangler.jsonc
npx wrangler d1 migrations apply skilltome-telemetry --remote
```

## 2. Deploy Hosted MCP Worker (`mcp.<domain>`)

```bash
cd apps/mcp-worker
npx wrangler deploy
```

## 3. Compile Catalog + Everyday Bundles & Deploy Storefront to Cloudflare Pages

```bash
npm run build:catalog
npm run build -w @skilltome/web
npx wrangler pages deploy apps/web/dist --project-name skilltome
```

## 4. Run Production Smoke Tests

```bash
node scripts/smoke-test.mjs \
  --web-url https://<your-pages-domain> \
  --mcp-url https://<your-worker-domain>
```

## 5. Publish `@skilltome/cli` (after confirming final brand/package name)

```bash
cd packages/cli
npm pack --dry-run
npm publish --access public
```

## 6. Activate Scheduled Discovery Crawler

- Push `app/` to your personal GitHub repo (`sidart10/skilltome`).
- Optional: add `ANTHROPIC_API_KEY` as a repo secret to enable live Haiku Stage 2 grading (cached by content hash).
- Trigger `.github/workflows/discover-catalog.yml` once with `dry_run=true` to verify before letting the Monday 06:00 UTC cron open staged PRs.
