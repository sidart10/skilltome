#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveStage2Judge } from '@skilltome/inspector';
import { formatDiscoveryPrBody, runDiscovery } from './crawler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '../../..');
const args = new Set(process.argv.slice(2));
const dryRun = !args.has('--apply');
const requireExternalCli = args.has('--require-external-cli');
const requireLlm = args.has('--require-llm');
const useLlm = args.has('--no-llm') ? false : args.has('--llm') ? true : 'auto';
const { judge, rubricVersion, mode } = resolveStage2Judge({ useLlm, requireLlm });
const argv = process.argv.slice(2);
const prBodyIdx = argv.indexOf('--pr-body');
const prBodyOut = prBodyIdx !== -1 ? argv[prBodyIdx + 1] : null;
if (prBodyIdx !== -1 && (!prBodyOut || prBodyOut.startsWith('-'))) {
  console.error('Missing path argument for --pr-body');
  process.exit(1);
}

const sourcesConfig = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'sources.json'), 'utf8')
);

const report = await runDiscovery({
  registryDir: path.join(appRoot, 'registry'),
  sourcesConfig,
  cacheRoot: path.join(appRoot, '.cache/upstream'),
  inspectionCachePath: path.join(appRoot, '.cache/inspection-cache.json'),
  judge,
  rubricVersion,
  requireExternalCli,
  dryRun,
});

const summary = formatDiscoveryPrBody(report);
console.log(`Discovery stage2=${mode}, rubric=${rubricVersion}\n`);
console.log(summary);
if (prBodyOut) {
  fs.writeFileSync(prBodyOut, summary + '\n', 'utf8');
}
