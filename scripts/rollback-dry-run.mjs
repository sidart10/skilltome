#!/usr/bin/env node
/**
 * Dry-run verifier for Skilltome's <60s incident rollback & emergency override plan.
 * Prints exact Pages rollback, Worker rollback, D1 quarantine override, and dual
 * AUTO_MERGE_ENABLED kill-switch commands without executing any mutating calls.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..');
const asJson = process.argv.includes('--json');

const requiredFiles = [
  'apps/mcp-worker/wrangler.jsonc',
  'apps/mcp-worker/migrations/0007_lifecycle_and_discovery.sql',
  'apps/mcp-worker/migrations/0008_orchestration_and_budgets.sql',
  '.github/workflows/release.yml',
  'scripts/smoke-test.mjs',
  'DEPLOY.md',
];

const missing = requiredFiles.filter((rel) => !fs.existsSync(path.join(appRoot, rel)));
const wrangler = JSON.parse(
  fs.readFileSync(path.join(appRoot, 'apps/mcp-worker/wrangler.jsonc'), 'utf8')
    .replace(/^\s*\/\/.*$/gm, '')
);
const dbName = wrangler?.d1_databases?.[0]?.database_name || 'skilltome-db';

const plan = {
  ok: missing.length === 0,
  mode: 'dry-run',
  targetRtoSeconds: 60,
  missingFiles: missing,
  steps: [
    {
      id: 'disable-auto-merge-repo-var',
      description: 'Disable GitHub Actions AUTO_MERGE_ENABLED repository variable',
      command: 'gh variable set AUTO_MERGE_ENABLED --body false',
    },
    {
      id: 'disable-auto-merge-d1',
      description: 'Disable D1 runtime_config auto_merge_enabled flag',
      command: `wrangler d1 execute ${dbName} --remote --command "UPDATE runtime_config SET value='0', updated_at=$(date +%s000) WHERE key='auto_merge_enabled';"`,
    },
    {
      id: 'rollback-pages',
      description: 'Roll back Cloudflare Pages production storefront to previous deployment ID',
      command: 'wrangler pages deployment rollback <PREVIOUS_DEPLOYMENT_ID> --project-name skilltome',
    },
    {
      id: 'rollback-worker',
      description: 'Roll back hosted MCP Worker to previous version ID',
      command: 'cd apps/mcp-worker && wrangler rollback <PREVIOUS_VERSION_ID> --yes',
    },
    {
      id: 'quarantine-ability',
      description: 'Immediately suppress an ability across MCP, REST, bundles, and storefront (<1 min)',
      command: `wrangler d1 execute ${dbName} --remote --command "INSERT INTO ability_lifecycle (ability_id, state, reason, effective_at, updated_at) VALUES ('<ABILITY_ID>', 'quarantined', 'Incident hold', $(date +%s000), $(date +%s000)) ON CONFLICT(ability_id) DO UPDATE SET state='quarantined', reason=excluded.reason, effective_at=excluded.effective_at, updated_at=excluded.updated_at;"`,
    },
    {
      id: 'verify-smoke',
      description: 'Verify live storefront and MCP endpoints after rollback',
      command: 'node scripts/smoke-test.mjs --web-url https://skilltome.xyz --mcp-url https://mcp.skilltome.xyz',
    },
  ],
};

if (asJson) {
  console.log(JSON.stringify(plan, null, 2));
} else {
  console.log(`Skilltome Rollback Dry-Run (target RTO <= ${plan.targetRtoSeconds}s)`);
  if (missing.length > 0) {
    console.error(`Missing required files: ${missing.join(', ')}`);
  }
  for (const step of plan.steps) {
    console.log(`\n- ${step.description}\n  $ ${step.command}`);
  }
}

process.exit(plan.ok ? 0 : 1);
