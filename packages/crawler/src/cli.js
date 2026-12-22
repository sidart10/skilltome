#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SpendCapExceededError,
  SpendCircuitBreaker,
  resolveStage2Judge,
} from '@skilltome/inspector';
import { evaluateAutoMergeGate } from './auto-merge-gate.js';
import { formatDiscoveryPrBody, runDiscovery } from './crawler.js';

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

const dryRun = !flags.has('--apply');
const requireExternalCli = flags.has('--require-external-cli');
const requireLlm = flags.has('--require-llm');
const useLlm = flags.has('--no-llm') ? false : flags.has('--llm') ? true : 'auto';
const mode = readArgValue('--mode', 'official-sync');
const maxNewRaw = Number(readArgValue('--max-new', '15'));
const maxNewPerRun = Number.isInteger(maxNewRaw) && maxNewRaw >= 0 ? Math.min(50, maxNewRaw) : 15;
const prBodyOut = readArgValue('--pr-body', null);
const gateOut = readArgValue('--gate-out', null);
const budgetFile = readArgValue('--budget-file', path.join(appRoot, '.cache/spend-budget.json'));
const autoMergeRepoVar =
  flags.has('--auto-merge-repo-var') || readArgValue('--auto-merge-repo-var', 'false') === 'true';
const autoMergeD1Flag =
  flags.has('--auto-merge-d1-flag') || readArgValue('--auto-merge-d1-flag', 'false') === 'true';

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

let report;
let haltedReason = null;

try {
  report = await runDiscovery({
    registryDir: path.join(appRoot, 'registry'),
    sourcesConfig,
    cacheRoot: path.join(appRoot, '.cache/upstream'),
    inspectionCachePath: path.join(appRoot, '.cache/inspection-cache.json'),
    judge,
    rubricVersion,
    requireExternalCli,
    dryRun,
    maxNewPerRun,
  });
} catch (err) {
  if (err instanceof SpendCapExceededError) {
    haltedReason = err.message;
    hardStopTriggered = hardStopTriggered || err.code === 'MONTHLY_HARD_STOP';
    report = {
      dryRun,
      updates: [],
      additions: [],
      skipped: [{ id: 'spend-breaker', kind: 'budget', reason: err.message }],
      hasChanges: false,
    };
  } else {
    throw err;
  }
}

const budgetSnapshot = budgetBreaker.getSnapshot();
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
  budget: {
    ...budgetSnapshot,
    softAlertTriggered: softAlertTriggered || budgetSnapshot.softAlertSent,
    hardStopTriggered: hardStopTriggered || budgetSnapshot.hardStopTriggered,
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
