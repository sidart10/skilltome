#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InspectionCache, inspectComponent, resolveStage2Judge } from '@skilltome/inspector';
import { validateManifest } from '@skilltome/schema';
import { loadRegistryManifests } from './compile.js';
import { materializeManifest } from './fetch-upstream.js';

const GITHUB_REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const PLACEHOLDER_SHA40 = '0'.repeat(40);
const SHA40_RE = /^[0-9a-f]{40}$/;

function getGitHubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  try {
    return execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return '';
  }
}

/**
 * Resolves the current HEAD commit SHA of a GitHub repository's default branch.
 * Used when a web `/submit` issue leaves commit SHA blank (`0000...0000`).
 */
export async function resolveRepoHeadCommit(repo, { fetchImpl = globalThis.fetch, token = getGitHubToken() } = {}) {
  if (!GITHUB_REPO_RE.test(repo)) {
    throw new Error(`Invalid GitHub repo identifier: "${repo}"`);
  }
  const headers = {
    'User-Agent': 'skilltome-issue-ingester/1.0',
    Accept: 'application/vnd.github+json',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const repoRes = await fetchImpl(`https://api.github.com/repos/${repo}`, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (!repoRes.ok) {
    throw new Error(`GitHub repo lookup failed for ${repo}: HTTP ${repoRes.status}`);
  }
  const repoInfo = await repoRes.json();
  const branch = repoInfo?.default_branch || 'main';
  const commitRes = await fetchImpl(
    `https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`,
    {
      headers,
      signal: AbortSignal.timeout(15_000),
    }
  );
  if (!commitRes.ok) {
    throw new Error(`GitHub HEAD commit lookup failed for ${repo}@${branch}: HTTP ${commitRes.status}`);
  }
  const commitData = await commitRes.json();
  if (typeof commitData?.sha !== 'string' || !SHA40_RE.test(commitData.sha)) {
    throw new Error(`GitHub returned invalid HEAD SHA for ${repo}@${branch}`);
  }
  return commitData.sha;
}

const TYPE_SUBDIRS = {
  skill: 'skills',
  plugin: 'plugins',
  mcp: 'mcps',
  agent: 'agents',
  team: 'teams',
};

/**
 * Extracts a JSON manifest object from a fenced ```json code block inside a GitHub issue body.
 */
export function extractManifestFromIssueBody(body) {
  if (typeof body !== 'string' || !body.trim()) {
    throw new Error('Issue body is empty');
  }
  const match = body.match(/```json\s*([\s\S]*?)\s*```/i);
  if (!match) {
    throw new Error('No fenced ```json manifest block found in issue body');
  }
  const parsed = JSON.parse(match[1]);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Extracted manifest JSON must be an object');
  }
  return parsed;
}

/**
 * Validates, materializes, inspects, and (only if `publish`) stages a submitted manifest
 * from a GitHub issue body into `registry/<subdir>/<id>.json`.
 */
export async function ingestManifestObject({
  manifest,
  appRoot,
  cacheRoot = path.join(appRoot, '.cache/upstream'),
  inspectionCachePath = path.join(appRoot, '.cache/inspection-cache.json'),
  offline = false,
  preferExternalCli = true,
  requireExternalCli = false,
  useLlm = 'auto',
  materialize = materializeManifest,
  resolveHeadCommit = null,
  judge: customJudge = null,
  rubricVersion: customRubricVersion = undefined,
}) {
  const rawCandidate = { ...manifest };
  delete rawCandidate.audit;

  if (rawCandidate.source && typeof rawCandidate.source === 'object' && rawCandidate.source.commit === PLACEHOLDER_SHA40) {
    if (offline && !resolveHeadCommit) {
      return {
        ok: false,
        decision: 'reject',
        reason: 'Pending all-zero commit SHA cannot be resolved in --offline mode',
        blockers: ['Provide a 40-character pinned commit SHA or run online so HEAD can be resolved.'],
        feedback: [],
        filePath: null,
      };
    }
    try {
      const resolver = resolveHeadCommit || resolveRepoHeadCommit;
      const resolvedSha = await resolver(rawCandidate.source.repo);
      if (typeof resolvedSha !== 'string' || !SHA40_RE.test(resolvedSha)) {
        throw new Error(`Resolved commit SHA is invalid: "${String(resolvedSha)}"`);
      }
      rawCandidate.source = { ...rawCandidate.source, commit: resolvedSha };
    } catch (err) {
      return {
        ok: false,
        decision: 'reject',
        reason: `Failed to resolve pending upstream HEAD commit: ${err.message}`,
        blockers: [err.message],
        feedback: [],
        filePath: null,
      };
    }
  }

  const schemaCheck = validateManifest(rawCandidate);
  if (!schemaCheck.valid) {
    return {
      ok: false,
      decision: 'reject',
      reason: 'Manifest failed schema/license validation',
      blockers: schemaCheck.errors,
      feedback: [],
      filePath: null,
    };
  }

  // Prevent overwriting/hijacking existing curated manifests or creating duplicate IDs across subdirs
  const registryDir = path.join(appRoot, 'registry');
  const existing = loadRegistryManifests(registryDir);
  if (existing.some((e) => e.manifest.id === rawCandidate.id)) {
    return {
      ok: false,
      decision: 'reject',
      reason: `Manifest id "${rawCandidate.id}" already exists in registry/`,
      blockers: [`Duplicate manifest id: ${rawCandidate.id}`],
      feedback: [],
      filePath: null,
    };
  }
  const sourceKey = `${rawCandidate.source.repo.toLowerCase()}::${rawCandidate.source.path || ''}`;
  if (
    existing.some(
      (e) => `${e.manifest.source.repo.toLowerCase()}::${e.manifest.source.path || ''}` === sourceKey
    )
  ) {
    return {
      ok: false,
      decision: 'reject',
      reason: `Source "${rawCandidate.source.repo}/${rawCandidate.source.path || ''}" is already registered`,
      blockers: [`Duplicate upstream source: ${sourceKey}`],
      feedback: [],
      filePath: null,
    };
  }

  const resolved = customJudge
    ? { judge: customJudge, rubricVersion: customRubricVersion, mode: 'custom' }
    : resolveStage2Judge({ useLlm });
  const cache = new InspectionCache(inspectionCachePath);
  const { dirPath } = await materialize(rawCandidate, { cacheRoot, offline });
  const res = await inspectComponent({
    dirPath,
    manifest: rawCandidate,
    cache,
    judge: resolved.judge,
    preferExternalCli,
    requireExternalCli,
    ...(resolved.rubricVersion ? { rubricVersion: resolved.rubricVersion } : {}),
  });

  if (res.decision !== 'publish') {
    return {
      ok: false,
      decision: res.decision,
      reason: res.reason,
      blockers: res.blockers || [],
      feedback: res.feedback || [],
      filePath: null,
    };
  }

  const outCheck = validateManifest(res.compiledManifest);
  if (!outCheck.valid) {
    return {
      ok: false,
      decision: 'reject',
      reason: 'Compiled manifest failed schema validation',
      blockers: outCheck.errors,
      feedback: [],
      filePath: null,
    };
  }

  const subdir = TYPE_SUBDIRS[rawCandidate.type] || 'skills';
  const filePath = path.join(appRoot, 'registry', subdir, `${rawCandidate.id}.json`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(res.compiledManifest, null, 2) + '\n', 'utf8');

  return {
    ok: true,
    decision: 'publish',
    reason: res.reason,
    blockers: [],
    feedback: res.feedback || [],
    filePath,
    manifest: res.compiledManifest,
  };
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

  const issueNum = getArgValue(argv, '--issue');
  const fileArg = getArgValue(argv, '--file');
  const repo = getArgValue(argv, '--repo') || 'sidart10/skilltome';
  const requireExternalCli = argv.includes('--require-external-cli');
  const offline = argv.includes('--offline');
  const useLlm = argv.includes('--no-llm') ? false : argv.includes('--llm') ? true : 'auto';

  let body = '';
  if (fileArg) {
    body = fs.readFileSync(path.resolve(fileArg), 'utf8');
  } else if (issueNum) {
    if (!/^\d+$/.test(issueNum)) {
      throw new Error(`Invalid --issue number: "${issueNum}"`);
    }
    if (!GITHUB_REPO_RE.test(repo)) {
      throw new Error(`Invalid --repo identifier: "${repo}"`);
    }
    const raw = execFileSync(
      'gh',
      ['issue', 'view', issueNum, '--repo', repo, '--json', 'body'],
      { encoding: 'utf8' }
    );
    body = JSON.parse(raw).body || '';
  } else {
    throw new Error('Provide either --issue <number> or --file <path>');
  }

  const manifest = extractManifestFromIssueBody(body);
  const result = await ingestManifestObject({
    manifest,
    appRoot,
    offline,
    requireExternalCli,
    useLlm,
  });

  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) {
    process.exitCode = 1;
  }
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
})();
if (isMain) {
  await runCli();
}
