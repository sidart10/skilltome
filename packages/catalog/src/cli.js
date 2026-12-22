#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveStage2Judge } from '@skilltome/inspector';
import { compileCatalog } from './compile.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '../../..');

const args = new Set(process.argv.slice(2));
const offline = args.has('--offline');
const writeAudits = args.has('--write-audits');
const skipBundles = args.has('--no-bundles');
const requireExternalCli = args.has('--require-external-cli');
const requireLlm = args.has('--require-llm');
const verifyMcpRegistry = args.has('--verify-mcp-registry');
const strict = args.has('--strict');
const useLlm = args.has('--no-llm') ? false : args.has('--llm') ? true : 'auto';
const { judge, rubricVersion, mode } = resolveStage2Judge({ useLlm, requireLlm });

const result = await compileCatalog({
  registryDir: path.join(appRoot, 'registry'),
  catalogOutPath: path.join(appRoot, 'apps/web/src/data/catalog.json'),
  securityReportsOutPath: path.join(appRoot, 'apps/web/src/data/security-reports.json'),
  bundlesDir: skipBundles ? null : path.join(appRoot, 'apps/web/public/bundles'),
  shortDocsDir: skipBundles ? null : path.join(appRoot, 'apps/web/src/data/short-docs'),
  cacheRoot: path.join(appRoot, '.cache/upstream'),
  inspectionCachePath: path.join(appRoot, '.cache/inspection-cache.json'),
  offline,
  writeAudits,
  judge,
  rubricVersion,
  requireExternalCli,
  verifyMcpRegistry,
});

console.log(
  `Skilltome Catalog compiled (stage2=${mode}, rubric=${rubricVersion}): ${result.counts.published} published, ${result.counts.withheld} withheld, ${result.counts.rejected} rejected (total ${result.counts.total})`
);

if (result.withheld.length > 0) {
  console.log('\nWithheld (<70 craft):');
  for (const w of result.withheld) {
    console.log(`  - ${w.id}: ${w.reason}`);
  }
}
if (result.rejected.length > 0) {
  console.log('\nRejected:');
  for (const r of result.rejected) {
    console.log(`  - ${r.id}: ${r.reason}`);
  }
  if (strict) {
    process.exitCode = 1;
  }
}
