#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  InspectionCache,
  PR_COMMENT_MARKER,
  formatPrReviewComment,
  inspectComponent,
  resolveStage2Judge,
} from '@skilltome/inspector';
import {
  REGISTRY_SUBDIRS,
  extractReachableManifests,
  validateManifest,
  validateRequiresGraph,
} from '@skilltome/schema';
function loadReadableRegistryManifests(registryDir) {
  if (!fs.existsSync(registryDir)) return [];
  const manifests = [];
  for (const subdir of REGISTRY_SUBDIRS) {
    const dir = path.join(registryDir, subdir);
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
      try {
        manifests.push(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')));
      } catch {
        // Invalid JSON files in the PR are reported individually by inspectManifestFiles
      }
    }
  }
  return manifests;
}
import { materializeManifest } from './fetch-upstream.js';

const REGISTRY_FILE_RE = new RegExp(`^registry/(${REGISTRY_SUBDIRS.join('|')})/[^/]+\\.json$`);

/**
 * Returns repo-relative registry manifest paths added, modified, copied, or renamed vs `baseRef`.
 */
export function detectChangedRegistryFiles({ baseRef = 'origin/main', cwd = process.cwd() } = {}) {
  const ref = typeof baseRef === 'string' ? baseRef.trim() : '';
  if (!ref || ref.startsWith('-') || !/^[A-Za-z0-9._/@^{}~-]+$/.test(ref)) {
    throw new Error(`Invalid baseRef: "${baseRef}"`);
  }
  let out = '';
  try {
    out = execFileSync(
      'git',
      ['diff', '--name-only', '--no-renames', '--diff-filter=AM', `${ref}...HEAD`],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
  } catch {
    out = execFileSync(
      'git',
      ['diff', '--name-only', '--no-renames', '--diff-filter=AM', ref],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
  }
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => REGISTRY_FILE_RE.test(line));
}

/**
 * Inspects a list of registry manifest files end-to-end through `@skilltome/inspector`.
 * Never throws on a single bad manifest; returns structured `reject` entries instead so
 * every changed file appears in the PR report.
 */
export async function inspectManifestFiles({
  filePaths,
  appRoot,
  cacheRoot = path.join(appRoot, '.cache/upstream'),
  inspectionCachePath = path.join(appRoot, '.cache/inspection-cache.json'),
  offline = false,
  preferExternalCli = true,
  requireExternalCli = false,
  requireLlm = false,
  verifyMcpRegistry = false,
  useLlm = 'auto',
  judge: customJudge = null,
  rubricVersion: customRubricVersion = undefined,
  materialize = materializeManifest,
}) {
  const resolved = customJudge
    ? {
        judge: customJudge,
        rubricVersion: customRubricVersion,
        mode: 'custom',
      }
    : resolveStage2Judge({ useLlm, requireLlm });
  const cache = new InspectionCache(inspectionCachePath);
  const registryDir = path.join(appRoot, 'registry');
  const existingRegistryManifests = loadReadableRegistryManifests(registryDir);
  // Overlay readable PR manifests onto existing registry so PRs adding mutually dependent [A, B] validate cleanly
  const poolById = new Map(existingRegistryManifests.map((m) => [m.id, m]));
  for (const relOrAbs of filePaths) {
    const absPath = path.isAbsolute(relOrAbs) ? relOrAbs : path.join(appRoot, relOrAbs);
    try {
      const parsed = JSON.parse(fs.readFileSync(absPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && typeof parsed.id === 'string' && parsed.id.trim()) {
        poolById.set(parsed.id, parsed);
      }
    } catch {
      // Reported per-file below
    }
  }
  const mergedRegistryManifests = Array.from(poolById.values());
  const results = [];

  for (const relOrAbs of filePaths) {
    const absPath = path.isAbsolute(relOrAbs) ? relOrAbs : path.join(appRoot, relOrAbs);
    const fallbackId = path.basename(relOrAbs, '.json');
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(absPath, 'utf8'));
    } catch (err) {
      results.push({
        id: fallbackId,
        decision: 'reject',
        reason: 'Invalid manifest JSON',
        blockers: [`JSON parse error: ${err.message}`],
        feedback: [],
        stage1: null,
        stage2: null,
        compiledManifest: null,
      });
      continue;
    }

    const id = manifest?.id || fallbackId;
    const rawCandidate = manifest && typeof manifest === 'object' ? { ...manifest } : manifest;
    if (rawCandidate && typeof rawCandidate === 'object') delete rawCandidate.audit;
    const preCheck = validateManifest(rawCandidate);
    if (!preCheck.valid) {
      results.push({
        id,
        decision: 'reject',
        reason: 'Failed pre-materialization manifest schema/license validation',
        blockers: preCheck.errors,
        feedback: [],
        stage1: null,
        stage2: null,
        compiledManifest: null,
      });
      continue;
    }

    try {
      const { dirPath } = await materialize(manifest, { cacheRoot, offline });
      const res = await inspectComponent({
        dirPath,
        manifest,
        cache,
        judge: resolved.judge,
        preferExternalCli,
        requireExternalCli,
        verifyMcpRegistry: Boolean(verifyMcpRegistry && !offline),
        verifyRemoteMcpLive: !offline,
        registryManifests: mergedRegistryManifests,
        ...(resolved.rubricVersion ? { rubricVersion: resolved.rubricVersion } : {}),
      });
      if (
        res.decision === 'publish' &&
        Array.isArray(manifest?.source?.requires) &&
        manifest.source.requires.length > 0
      ) {
        const reachable = extractReachableManifests(
          [manifest.id],
          [...mergedRegistryManifests.filter((m) => m.id !== manifest.id), manifest]
        );
        const graphCheck = validateRequiresGraph(reachable);
        if (!graphCheck.valid) {
          results.push({
            id,
            decision: 'reject',
            reason: 'Failed source.requires graph validation',
            blockers: graphCheck.errors,
            feedback: [],
            stage1: res.stage1,
            stage2: null,
            compiledManifest: null,
            llmReviewed: false,
            autoMergeEligible: false,
          });
          continue;
        }
      }
      results.push(res);
    } catch (err) {
      results.push({
        id,
        decision: 'reject',
        reason: 'Materialization or inspection failed',
        blockers: [err.message],
        feedback: [],
        stage1: null,
        stage2: null,
        compiledManifest: null,
      });
    }
  }

  const passed = results.every((r) => r.decision === 'publish');
  const markdown = formatPrReviewComment(results, {
    stage2Mode: resolved.mode,
    rubricVersion: resolved.rubricVersion,
  });
  return { results, passed, stage2Mode: resolved.mode, rubricVersion: resolved.rubricVersion, markdown };
}

function getArgValue(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx === -1) return null;
  if (idx + 1 >= argv.length || argv[idx + 1].startsWith('--')) {
    throw new Error(`Missing value for ${flag}`);
  }
  return argv[idx + 1];
}

async function runCli() {
  const argv = process.argv.slice(2);
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const appRoot = path.resolve(__dirname, '../../..');

  const baseRef = getArgValue(argv, '--base') || 'origin/main';
  const filesArg = getArgValue(argv, '--files');
  const commentOut = getArgValue(argv, '--comment-out');
  const jsonOut = getArgValue(argv, '--json-out');
  const requireExternalCli = argv.includes('--require-external-cli');
  const requireLlm = argv.includes('--require-llm');
  const verifyMcpRegistry = argv.includes('--verify-mcp-registry');
  const offline = argv.includes('--offline');
  const useLlm = argv.includes('--no-llm') ? false : argv.includes('--llm') ? true : 'auto';

  let filePaths;
  if (filesArg !== null) {
    filePaths = filesArg
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (filePaths.length === 0) {
      throw new Error('--files was provided but contained no manifest paths');
    }
  } else {
    filePaths = detectChangedRegistryFiles({ baseRef, cwd: appRoot });
  }

  if (filePaths.length === 0) {
    const emptyMd = `${PR_COMMENT_MARKER}\n## Skilltome Inspection Report\n\nNo registry manifests changed in this PR.\n`;
    if (commentOut) {
      fs.mkdirSync(path.dirname(commentOut), { recursive: true });
      fs.writeFileSync(commentOut, emptyMd, 'utf8');
    }
    if (jsonOut) {
      fs.mkdirSync(path.dirname(jsonOut), { recursive: true });
      fs.writeFileSync(jsonOut, JSON.stringify({ passed: true, results: [] }, null, 2) + '\n', 'utf8');
    }
    console.log('No registry manifests changed.');
    return;
  }

  const report = await inspectManifestFiles({
    filePaths,
    appRoot,
    offline,
    requireExternalCli,
    requireLlm,
    verifyMcpRegistry,
    useLlm,
  });

  if (commentOut) {
    fs.mkdirSync(path.dirname(commentOut), { recursive: true });
    fs.writeFileSync(commentOut, report.markdown + '\n', 'utf8');
  }
  if (jsonOut) {
    fs.mkdirSync(path.dirname(jsonOut), { recursive: true });
    fs.writeFileSync(
      jsonOut,
      JSON.stringify(
        {
          passed: report.passed,
          stage2Mode: report.stage2Mode,
          results: report.results,
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
  }

  console.log(`Stage 2 mode: ${report.stage2Mode}`);
  console.log(report.markdown);
  if (!report.passed) {
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runCli();
}
