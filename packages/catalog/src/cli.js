#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_DAILY_STAGE2_CALL_CAP,
  SpendCapExceededError,
  SpendCircuitBreaker,
  resolveStage2Judge,
} from '@skilltome/inspector';
import { compileCatalog } from './compile.js';
import { compileCatalogShard, mergeCatalogShards } from './shard.js';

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

const capIdx = argv.indexOf('--daily-call-cap');
let dailyCallCap = DEFAULT_DAILY_STAGE2_CALL_CAP;
if (capIdx !== -1) {
  const rawCap = argv[capIdx + 1];
  const parsedCap = Number(rawCap);
  if (!rawCap || rawCap.startsWith('-') || !Number.isInteger(parsedCap) || parsedCap < 1 || parsedCap > 1000) {
    console.error('Invalid --daily-call-cap value; expected integer between 1 and 1000.');
    process.exit(1);
  }
  dailyCallCap = parsedCap;
}

const offline = args.has('--offline');
const writeAudits = args.has('--write-audits');
const skipBundles = args.has('--no-bundles');
const splitReportsOnly = args.has('--split-reports-only');
const requireExternalCli = args.has('--require-external-cli');
const requireLlm = args.has('--require-llm');
const verifyMcpRegistry = args.has('--verify-mcp-registry');
const reuseCommittedAudits = args.has('--reuse-committed-audits');
const strict = args.has('--strict');
const useLlm = args.has('--no-llm') ? false : args.has('--llm') ? true : 'auto';

function readOptArg(flag) {
  const idx = argv.indexOf(flag);
  if (idx === -1) return null;
  const val = argv[idx + 1];
  if (!val || val.startsWith('-')) {
    console.error(`Missing path argument for ${flag}`);
    process.exit(1);
  }
  return val;
}

const shardSpec = readOptArg('--shard');
const shardOut = readOptArg('--shard-out');
const mergeShardsDir = readOptArg('--merge-shards');
const generatedAtArg = readOptArg('--generated-at');

if (shardSpec && mergeShardsDir) {
  console.error('Cannot combine --shard and --merge-shards.');
  process.exit(1);
}

const catalogOutPath = path.join(appRoot, 'apps/web/src/data/catalog.json');
const securityReportsOutPath = splitReportsOnly
  ? null
  : path.join(appRoot, 'apps/web/src/data/security-reports.json');
const securitySummaryOutPath = path.join(appRoot, 'apps/web/src/data/security-summary.json');
const securityReportsDir = path.join(appRoot, 'apps/web/src/data/security-reports');
const bundlesDir = skipBundles ? null : path.join(appRoot, 'apps/web/public/bundles');
const shortDocsDir = skipBundles ? null : path.join(appRoot, 'apps/web/src/data/short-docs');

if (mergeShardsDir) {
  const absDir = path.resolve(mergeShardsDir);
  const shardFiles = fs
    .readdirSync(absDir)
    .filter((f) => /^shard-\d+\.json$/.test(f))
    .sort((a, b) => a.localeCompare(b))
    .map((f) => path.join(absDir, f));
  const result = mergeCatalogShards({
    shardPaths: shardFiles,
    catalogOutPath,
    securityReportsOutPath,
    securityReportsDir,
    securitySummaryOutPath,
    shortDocsDir,
    bundlesDir,
    generatedAt: generatedAtArg || undefined,
  });
  console.log(
    `Skilltome Catalog merged from ${shardFiles.length} shards: ${result.counts.published} published, ${result.counts.withheld} withheld, ${result.counts.rejected} rejected (total ${result.counts.total})`
  );
  if (result.withheld.length > 0) {
    console.log('\nWithheld (<70 craft):');
    for (const w of result.withheld) console.log(`  - ${w.id}: ${w.reason}`);
  }
  if (result.rejected.length > 0) {
    console.log('\nRejected:');
    for (const r of result.rejected) console.log(`  - ${r.id}: ${r.reason}`);
    if (strict) process.exitCode = 1;
  }
  process.exit(process.exitCode ?? 0);
}

let shardIndex = null;
let totalShards = 1;
if (shardSpec) {
  const match = shardSpec.match(/^(\d+)\/(\d+)$/);
  if (!match) {
    console.error(`Invalid --shard value "${shardSpec}"; expected <index>/<total> (e.g. 0/4).`);
    process.exit(1);
  }
  shardIndex = Number(match[1]);
  totalShards = Number(match[2]);
  if (totalShards < 1 || shardIndex >= totalShards) {
    console.error(`Out-of-range --shard value "${shardSpec}".`);
    process.exit(1);
  }
}

const budgetBreaker = budgetFile
  ? new SpendCircuitBreaker({
      ledgerPath: budgetFile,
      dailyCallCap,
      shardDivisor: shardSpec ? totalShards : 1,
    })
  : null;

const { judge, rubricVersion, mode } = resolveStage2Judge({
  useLlm,
  requireLlm,
  budgetBreaker,
});

if (shardSpec) {
  let shardRes;
  try {
    shardRes = await compileCatalogShard({
      shardIndex,
      totalShards,
      shardOutPath: shardOut
        ? path.resolve(shardOut)
        : path.join(appRoot, `.cache/shards/shard-${shardIndex}.json`),
      registryDir: path.join(appRoot, 'registry'),
      bundlesDir,
      cacheRoot: path.join(appRoot, '.cache/upstream'),
      inspectionCachePath: path.join(appRoot, '.cache/inspection-cache.json'),
      offline,
      judge,
      rubricVersion,
      requireExternalCli,
      verifyMcpRegistry,
      reuseCommittedAudit: reuseCommittedAudits,
      ...(generatedAtArg ? { generatedAt: generatedAtArg } : {}),
    });
  } catch (err) {
    if (err instanceof SpendCapExceededError) {
      console.error(`STOP: Spend circuit breaker halted shard ${shardSpec} (${err.code}): ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
  console.log(
    `Skilltome Shard ${shardIndex}/${totalShards} compiled (stage2=${mode}, rubric=${rubricVersion}): ${shardRes.entries.length} published, ${shardRes.withheld.length} withheld, ${shardRes.rejected.length} rejected (total ${shardRes.totalManifests})`
  );
  if (shardRes.rejected.length > 0 && strict) {
    for (const r of shardRes.rejected) console.log(`  - ${r.id}: ${r.reason}`);
    process.exitCode = 1;
  }
  process.exit(process.exitCode ?? 0);
}

let result;
try {
  result = await compileCatalog({
    registryDir: path.join(appRoot, 'registry'),
    catalogOutPath,
    securityReportsOutPath,
    securityReportsDir,
    securitySummaryOutPath,
    bundlesDir,
    shortDocsDir,
    cacheRoot: path.join(appRoot, '.cache/upstream'),
    inspectionCachePath: path.join(appRoot, '.cache/inspection-cache.json'),
    offline,
    writeAudits,
    judge,
    rubricVersion,
    requireExternalCli,
    verifyMcpRegistry,
    reuseCommittedAudit: reuseCommittedAudits,
    ...(generatedAtArg ? { generatedAt: generatedAtArg } : {}),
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

if (mode === 'deterministic') {
  console.warn(
    '\nNOTE: code-backed abilities were scored by the offline heuristic, not the live judge release.yml uses. Release through release.yml; do not deploy this catalog by hand.'
  );
}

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
