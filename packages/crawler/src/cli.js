#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatDiscoveryPrBody, runDiscovery } from './crawler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '../../..');
const args = new Set(process.argv.slice(2));
const dryRun = !args.has('--apply');
const prBodyOut = process.argv.includes('--pr-body')
  ? process.argv[process.argv.indexOf('--pr-body') + 1]
  : null;

const sourcesConfig = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'sources.json'), 'utf8')
);

const report = await runDiscovery({
  registryDir: path.join(appRoot, 'registry'),
  sourcesConfig,
  cacheRoot: path.join(appRoot, '.cache/upstream'),
  inspectionCachePath: path.join(appRoot, '.cache/inspection-cache.json'),
  dryRun,
});

const summary = formatDiscoveryPrBody(report);
console.log(summary);
if (prBodyOut) {
  fs.writeFileSync(prBodyOut, summary + '\n', 'utf8');
}
