#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SpendCapExceededError,
  SpendCircuitBreaker,
  resolveStage2Judge,
} from '@skilltome/inspector';
import { compileCatalog } from './compile.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '../../..');

const argv = process.argv.slice(2);
const args = new Set(argv);
const budgetIdx = argv.indexOf('--budget-file');
const budgetFile = budgetIdx !== -1 ? argv[budgetIdx + 1] : null;
if (budgetIdx !== -1 && (!budgetFile || budgetFile.startsWith('-'))) {
  console.error('Missing path argument for --budget-file');
  process.exit(1);
}

const offline = args.has('--offline');
const writeAudits = args.has('--write-audits');
const skipBundles = args.has('--no-bundles');
const requireExternalCli = args.has('--require-external-cli');
const requireLlm = args.has('--require-llm');
const verifyMcpRegistry = args.has('--verify-mcp-registry');
const strict = args.has('--strict');
const useLlm = args.has('--no-llm') ? false : args.has('--llm') ? true : 'auto';

const budgetBreaker = budgetFile
  ? new SpendCircuitBreaker({ ledgerPath: budgetFile })
  : null;

const { judge, rubricVersion, mode } = resolveStage2Judge({
  useLlm,
  requireLlm,
  budgetBreaker,
});

let result;
try {
  result = await compileCatalog({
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
} catch (err) {
  if (err instanceof SpendCapExceededError) {
    console.error(`STOP: Spend circuit breaker halted catalog compile (${err.code}): ${err.message}`);
    process.exit(1);
  }
  throw err;
}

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
