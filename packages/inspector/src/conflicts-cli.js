import fs from 'node:fs';
import { SpendCircuitBreaker } from './budget.js';
import { parseArgs } from 'node:util';
import { inspectConflicts } from './conflicts.js';
import { mergeLedger } from './conflict-review.js';
import { InspectionCache } from './stage2.js';

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      concurrency: { type: 'string', default: '4' },
      'max-usd': { type: 'string', default: '0.50' },
      'spend-ledger': { type: 'string', default: '.cache/conflict-spend.json' },
      registry: { type: 'string' },
      constitution: { type: 'string' },
      ledger: { type: 'string' },
      markdown: { type: 'string' },
      cache: { type: 'string', default: '.cache/conflict-pairs.json' },
      report: { type: 'string', default: 'conflict-report.json' },
      'stage1-only': { type: 'boolean' },
    },
  });
} catch (error) {
  console.error(
    error.message.includes('--concurrency')
      ? '--concurrency requires an integer from 1 to 16.'
      : 'Invalid conflict inspection arguments.',
  );
  process.exit(2);
}
const {
  values,
  positionals: [root = '.'],
} = args;
const concurrency = Number(values.concurrency);
if (!/^\d+$/.test(values.concurrency) || concurrency < 1 || concurrency > 16) {
  console.error('--concurrency requires an integer from 1 to 16.');
  process.exit(2);
}
if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
  console.error('Conflict inspection requires an existing target directory.');
  process.exit(2);
}
const maxUsd = Number(values['max-usd']);
if (!Number.isFinite(maxUsd) || maxUsd < 0) {
  console.error('--max-usd requires a nonnegative amount.');
  process.exit(2);
}
const read = (name) => JSON.parse(fs.readFileSync(name, 'utf8'));
const write = (name, value) => fs.writeFileSync(name, JSON.stringify(value, null, 2) + '\n');
let registry;
let invalidRegistry = false;
if (values.registry) {
  try {
    registry = read(values.registry);
    if (!registry || typeof registry !== 'object' || Array.isArray(registry)) throw Error();
  } catch {
    invalidRegistry = true;
    registry = {};
  }
}
const report = await inspectConflicts(root, {
  registry,
  maxUsd,
  concurrency,
  budget: new SpendCircuitBreaker({ ledgerPath: values['spend-ledger'] }),
  constitution: values.constitution,
  stage2: !values['stage1-only'],
  cache: new InspectionCache(values.cache),
});
const { stage2, findings, blocked } = report;
if (invalidRegistry)
  findings.push({ severity: 'warn', category: 'invalid-config', message: 'registry', subjects: [] });
if (values.ledger) {
  try {
    const prior = fs.existsSync(values.ledger) ? read(values.ledger) : undefined;
    write(values.ledger, mergeLedger(prior, stage2.findings));
  } catch {
    findings.push({
      severity: 'warn',
      category: 'ledger-error',
      message: 'Ledger update failed',
      subjects: [],
    });
  }
}
write(values.report, report);
const rows = [...findings, ...stage2.findings].sort((a, b) => a.severity.localeCompare(b.severity));
const safe = (text) => text.replace(/[\r\n`@<>]/g, ' ').slice(0, 500);
const summary = [
  '### Conflict inspection — ' + (blocked ? 'blocked' : 'passed'),
  report.plugins.length + ' peers · ' + rows.length + ' findings · Stage 2 ' + stage2.mode,
  ...(stage2.errors.length
    ? [
        'Stage 2 errors · ' +
          [...new Set(stage2.errors.map((e) => e.reason))].join(', ') +
          (stage2.findings.some((f) => f.category === 'stage2-aborted') ? ' · API calls stopped' : ''),
      ]
    : []),
  '',
  ...rows
    .slice(0, 50)
    .map(
      (f) =>
        '- **' + f.severity + '** `' + safe([f.category, ...f.subjects, f.message].join(' · ')) + '`',
    ),
  ...(rows.length > 50 ? ['See the report artifact for all findings.'] : []),
  '',
].join('\n');
if (values.markdown) fs.writeFileSync(values.markdown, summary);
else console.log(summary);
process.exitCode = blocked ? 1 : 0;
