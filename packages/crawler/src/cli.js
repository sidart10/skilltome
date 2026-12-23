#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SpendCircuitBreaker, resolveStage2Judge } from '@skilltome/inspector';
import { evaluateAutoMergeGate } from './auto-merge-gate.js';
import { createGitHubClient, formatDiscoveryPrBody, runDiscovery } from './crawler.js';
import {
  createFileQuotaStore,
  createMarketplaceFetcher,
  createViralScoutRunner,
} from './scout-runner.js';

const ALLOWED_MODES = new Set(['official-sync', 'viral-scout', 'deep-audit', 'all']);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '../../..');
const argv = process.argv.slice(2);
const flags = new Set(argv);

function readArgValue(flagName, fallback = null) {
  const idx = argv.indexOf(flagName);
  if (idx === -1) return fallback;
  const value = argv[idx + 1];
  if (!value || value.startsWith('-')) {
    console.error(`Missing argument value for ${flagName}`);
    process.exit(1);
  }
  return value;
}

function readBoolArg(flagName) {
  const raw = readArgValue(flagName, 'false');
  if (raw !== 'true' && raw !== 'false') {
    console.error(`Invalid boolean value "${raw}" for ${flagName}; expected "true" or "false".`);
    process.exit(1);
  }
  return raw === 'true';
}

const dryRun = !flags.has('--apply');
const requireExternalCli = flags.has('--require-external-cli');
const requireLlm = flags.has('--require-llm');
const useLlm = flags.has('--no-llm') ? false : flags.has('--llm') ? true : 'auto';
const mode = readArgValue('--mode', 'official-sync');
if (!ALLOWED_MODES.has(mode)) {
  console.error(`Invalid --mode "${mode}"; expected one of: ${[...ALLOWED_MODES].join(', ')}`);
  process.exit(1);
}
const maxNewRaw = Number(readArgValue('--max-new', '15'));
const maxNewPerRun = Number.isInteger(maxNewRaw) && maxNewRaw >= 0 ? Math.min(15, maxNewRaw) : 15;
const maxEvalsRaw = Number(readArgValue('--max-evals', '25'));
const maxEvaluations = Number.isInteger(maxEvalsRaw) && maxEvalsRaw >= 1 && maxEvalsRaw <= 100 ? maxEvalsRaw : 25;
const maxRuntimeMinRaw = Number(readArgValue('--max-runtime-min', '15'));
const maxRuntimeMs =
  (Number.isInteger(maxRuntimeMinRaw) && maxRuntimeMinRaw >= 1 && maxRuntimeMinRaw <= 20 ? maxRuntimeMinRaw : 15) *
  60_000;
const prBodyOut = readArgValue('--pr-body', null);
const gateOut = readArgValue('--gate-out', null);
const budgetFile = readArgValue('--budget-file', path.join(appRoot, '.cache/spend-budget.json'));
const autoMergeRepoVar = readBoolArg('--auto-merge-repo-var');
const autoMergeD1Flag = readBoolArg('--auto-merge-d1-flag');

let softAlertTriggered = false;
let hardStopTriggered = false;

const budgetBreaker = new SpendCircuitBreaker({
  ledgerPath: budgetFile,
  onSoftAlert: () => {
    softAlertTriggered = true;
    console.warn('WARN: Monthly Stage 2 spend soft alert threshold ($15) reached.');
  },
  onHardStop: () => {
    hardStopTriggered = true;
    console.error('STOP: Monthly Stage 2 spend hard stop ($25) triggered.');
  },
});

const { judge, rubricVersion, mode: stage2Mode } = resolveStage2Judge({
  useLlm,
  requireLlm,
  budgetBreaker,
});

const sourcesConfig = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'sources.json'), 'utf8')
);

const github = createGitHubClient();
const marketplaceFetcher = createMarketplaceFetcher({ github });
const viralScoutRunner = createViralScoutRunner({
  github,
  token: process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '',
  quotaStore: createFileQuotaStore(path.join(appRoot, '.cache/skillsmp-quota.json')),
});

const report = await runDiscovery({
  registryDir: path.join(appRoot, 'registry'),
  sourcesConfig,
  github,
  marketplaceFetcher,
  viralScoutRunner,
  cacheRoot: path.join(appRoot, '.cache/upstream'),
  inspectionCachePath: path.join(appRoot, '.cache/inspection-cache.json'),
  judge,
  rubricVersion,
  requireExternalCli,
  mode,
  dryRun,
  maxNewPerRun,
  maxEvaluations,
  maxRuntimeMs,
});

const haltedReason = report.haltedReason || null;
const budgetSnapshot = budgetBreaker.getSnapshot();
const dailyCapReached = report.budgetHaltedCode === 'DAILY_CALL_CAP';
const stagedItems = [...(report.updates || []), ...(report.additions || [])];
const gate = evaluateAutoMergeGate({
  items: stagedItems,
  autoMergeRepoVar,
  autoMergeD1Flag,
  requireLlm,
  requireExternalCli,
  budgetSnapshot,
});

const gatePayload = {
  ...gate,
  mode,
  haltedReason,
  budgetHalted: Boolean(report.budgetHalted),
  budget: {
    ...budgetSnapshot,
    softAlertTriggered,
    hardStopTriggered: hardStopTriggered || budgetSnapshot.corruptLedger || report.budgetHaltedCode === 'MONTHLY_HARD_STOP' || report.budgetHaltedCode === 'CORRUPT_LEDGER',
    dailyCapReached,
  },
};

const summary = formatDiscoveryPrBody(report) +
  `\n\n**Orchestration:** mode=\`${mode}\`, gate=\`${gate.allowed ? 'tier-a-auto-merge' : 'tier-b-review'}\`, spend=\`$${budgetSnapshot.monthlyUsd.toFixed(4)}/$${budgetSnapshot.hardMonthlyUsd}\` (${budgetSnapshot.dailyCalls}/${budgetSnapshot.dailyCallCap} daily calls).` +
  (haltedReason ? `\n\n> **Spend Circuit Breaker:** ${haltedReason}` : '');

console.log(`Discovery mode=${mode} stage2=${stage2Mode}, rubric=${rubricVersion}\n`);
console.log(summary);

if (prBodyOut) {
  fs.mkdirSync(path.dirname(path.resolve(prBodyOut)), { recursive: true });
  fs.writeFileSync(prBodyOut, summary + '\n', 'utf8');
}
if (gateOut) {
  fs.mkdirSync(path.dirname(path.resolve(gateOut)), { recursive: true });
  fs.writeFileSync(gateOut, JSON.stringify(gatePayload, null, 2) + '\n', 'utf8');
}
