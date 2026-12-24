import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fetchGitHubWithRetry, loadRegistryManifests, materializeManifest } from '@skilltome/catalog';
import {
  InspectionCache,
  SpendCapExceededError,
  defaultDeterministicJudge,
  inspectComponent,
} from '@skilltome/inspector';
import {
  COMPONENT_TYPE_SUBDIRS,
  isAllowedLicense,
  isBlockedProprietarySource,
  isParentOfBlockedProprietarySource,
  isRestrictedLicenseText,
  isSafeRelativePath,
  normalizeGitHubRepo,
  validateManifest,
} from '@skilltome/schema';
import { fetchOfficialMcpRegistryPaginated } from './mcp-registry.js';
import { deduplicateCandidates, disambiguateSlug } from './dedup.js';
import { DEFAULT_MAX_SUBCOMPONENTS_PER_REPO, expandRepoCandidate } from './tree-expander.js';
import { classifyTrustTier, evaluateTierADiffGuard } from './trust-tier.js';
import { selectTierBBatch } from './viral-scouts.js';

const TYPE_SUBDIRS = COMPONENT_TYPE_SUBDIRS;

const ARTIFACT_SEEDS = [
  'layered-glass-planes',
  'frosted-orb-ring',
  'translucent-hex-prism',
  'concentric-halo-disc',
  'sculpted-wave-ribbon',
  'faceted-crystal-cube',
];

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

export function createGitHubClient({ fetchImpl = globalThis.fetch, token = getGitHubToken() } = {}) {
  async function api(endpoint) {
    const headers = {
      'User-Agent': 'skilltome-discovery-crawler/1.0',
      Accept: 'application/vnd.github+json',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetchGitHubWithRetry(`https://api.github.com/${endpoint}`, { headers, fetchImpl });
    if (!res.ok) {
      throw new Error(`GitHub API ${endpoint} failed with HTTP ${res.status}`);
    }
    return res.json();
  }

  return {
    async getHeadCommit(repo) {
      const info = await api(`repos/${repo}`);
      const branch = info.default_branch || 'main';
      const commit = await api(`repos/${repo}/commits/${encodeURIComponent(branch)}`);
      return {
        sha: commit.sha,
        branch,
        license: info.license?.spdx_id ?? null,
        repoId: Number.isInteger(info.id) && info.id > 0 ? info.id : null,
        stars: Number(info.stargazers_count || 0),
        name: info.name || repo.split('/')[1],
        description: info.description || '',
        archived: Boolean(info.archived),
      };
    },
    async listSubdirs(repo, dirPath, ref) {
      const encoded = dirPath
        .split('/')
        .map((s) => encodeURIComponent(s))
        .join('/');
      const entries = await api(`repos/${repo}/contents/${encoded}?ref=${encodeURIComponent(ref)}`);
      if (!Array.isArray(entries)) return [];
      return entries.filter((e) => e.type === 'dir').map((e) => e.path);
    },
    async getFileText(repo, filePath, ref) {
      const normRepo = normalizeGitHubRepo(repo);
      if (!normRepo) {
        throw new Error(`Invalid GitHub repo "${repo}"`);
      }
      const cleanPath = String(filePath || '').replace(/^\/+|\/+$/g, '');
      const encoded = cleanPath
        .split('/')
        .map((s) => encodeURIComponent(s))
        .join('/');
      const headers = {
        'User-Agent': 'skilltome-discovery-crawler/1.0',
        Accept: 'application/vnd.github.raw+json',
      };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetchGitHubWithRetry(
        `https://api.github.com/repos/${normRepo}/contents/${encoded}?ref=${encodeURIComponent(ref)}`,
        { headers, fetchImpl }
      );
      if (!res.ok) {
        throw new Error(`GitHub raw contents ${normRepo}/${cleanPath} failed with HTTP ${res.status}`);
      }
      return res.text();
    },
    async listRepoTree(repo, ref) {
      const normRepo = normalizeGitHubRepo(repo);
      if (!normRepo) {
        return { entries: [], truncated: false };
      }
      const data = await api(`repos/${normRepo}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
      return {
        entries: Array.isArray(data?.tree) ? data.tree : [],
        truncated: Boolean(data?.truncated),
      };
    },
    async compareCommits(repo, baseSha, headSha) {
      const normRepo = normalizeGitHubRepo(repo);
      if (!normRepo) {
        return { files: [], status: 'diverged', truncated: true };
      }
      const data = await api(
        `repos/${normRepo}/compare/${encodeURIComponent(baseSha)}...${encodeURIComponent(headSha)}`
      );
      const files = Array.isArray(data?.files) ? data.files : [];
      const status = typeof data?.status === 'string' ? data.status : null;
      return {
        files,
        status,
        truncated: !Array.isArray(data?.files) || files.length >= 300 || status === 'diverged',
      };
    },
  };
}

function toSlug(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

export function detectPermissiveLicenseFromText(text) {
  if (/MIT License|Permission is hereby granted, free of charge/i.test(text)) return 'MIT';
  if (/Apache License[\s\S]{0,40}Version 2\.0/i.test(text)) return 'Apache-2.0';
  if (/ISC License|Permission to use, copy, modify, and\/or distribute this software for any purpose/i.test(text)) return 'ISC';
  if (/\bzlib License\b|This software is provided 'as-is', without any express or implied[\s\S]{0,60}warranty/i.test(text)) return 'Zlib';
  if (/Redistribution and use in source and binary forms/i.test(text)) {
    return /neither the name of/i.test(text) ? 'BSD-3-Clause' : 'BSD-2-Clause';
  }
  if (/CC0 1\.0 Universal/i.test(text)) return 'CC0-1.0';
  if (/Creative Commons Attribution 4\.0/i.test(text)) return 'CC-BY-4.0';
  return null;
}

function escapeCell(value) {
  return String(value ?? '')
    .replace(/[\r\n\t\x00-\x1f\x7f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/!/g, '\\!')
    .replace(/@(?=[A-Za-z0-9_])/g, '@\u200b')
    .replace(/\s+/g, ' ')
    .trim();
}

function toDisplayName(slug) {
  return slug
    .split('-')
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ')
    .slice(0, 48);
}

function sourceKey(repo, sourcePath) {
  return `${String(repo).toLowerCase()}::${String(sourcePath || '')}`;
}

/**
 * Runs a single discovery pass across existing registry manifests and watched sources:
 *  1. Detects upstream HEAD SHA updates on already-pinned manifests.
 *  2. Discovers new candidate subdirectories in watched repos (deduplicated against existing registry).
 *  3. Runs every candidate/update through `@skilltome/inspector` Stage 1 + Stage 2.
 *  4. Retains ONLY items that pass security and clear the 70+ anti-slop craftsmanship bar.
 */
export async function runDiscovery({
  registryDir,
  sourcesConfig,
  github = createGitHubClient(),
  materialize = materializeManifest,
  cacheRoot,
  inspectionCachePath = null,
  judge = defaultDeterministicJudge,
  preferExternalCli = true,
  requireExternalCli = false,
  rubricVersion = undefined,
  mcpRegistryFetcher = fetchOfficialMcpRegistryPaginated,
  marketplaceFetcher = null,
  viralScoutRunner = null,
  mode = 'all',
  dryRun = true,
  maxNewPerRun = 15,
  maxEvaluations = 25,
  maxRuntimeMs = 15 * 60_000,
} = {}) {
  const existingEntries = loadRegistryManifests(registryDir);
  const existingIds = new Set(existingEntries.map((e) => e.manifest.id));
  const existingBySource = new Map(
    existingEntries
      .filter((e) => (e.manifest.source?.kind ?? 'git') === 'git' && e.manifest.source?.repo)
      .map((e) => [sourceKey(e.manifest.source.repo, e.manifest.source.path), e])
  );

  // Listings a maintainer removed stay removed: match the exact repo + path so
  // sibling abilities in the same repo can still be discovered.
  const removedBySource = new Map(
    (sourcesConfig?.removedListings ?? []).map((r) => [sourceKey(r.repo, r.path), r])
  );
  const skipIfRemoved = (repo, subPath) => {
    const removed = removedBySource.get(sourceKey(repo, subPath));
    if (!removed) return false;
    skipped.push({
      id: removed.id,
      kind: 'removed',
      reason: `Removed by a maintainer on ${removed.removedOn}: ${removed.reason}`,
    });
    return true;
  };

  const cache = new InspectionCache(inspectionCachePath);
  const headCache = new Map();
  const compareCache = new Map();
  const startedAt = Date.now();
  let evaluations = 0;
  let runtimeHalted = false;

  const hasTimeAndBudget = () => {
    if (budgetHalted || runtimeHalted) return false;
    if (evaluations >= maxEvaluations) {
      runtimeHalted = true;
      skipped.push({
        id: 'discovery-limit',
        kind: 'runtime',
        reason: `Reached maxEvaluations (${maxEvaluations}); halting cleanly to preserve cache and CI timeout.`,
      });
      return false;
    }
    if (Date.now() - startedAt >= maxRuntimeMs) {
      runtimeHalted = true;
      skipped.push({
        id: 'discovery-timeout',
        kind: 'runtime',
        reason: `Reached maxRuntimeMs (${maxRuntimeMs}); halting cleanly to preserve cache and CI timeout.`,
      });
      return false;
    }
    return true;
  };

  const ROOT_LEGAL_FILE_RE = /^(?:licen[cs]e|copying|notice)(?:\.[A-Za-z0-9]+)?$/i;
  const didSubdirChange = (compareResult, subPath) => {
    if (!subPath) return true;
    if (!compareResult || compareResult.truncated || !Array.isArray(compareResult.files)) return true;
    const normSub = String(subPath).replace(/^\/+|\/+$/g, '');
    if (!normSub) return true;
    return compareResult.files.some((entry) => {
      const candidates = [entry?.filename, entry?.previous_filename].filter(Boolean);
      return candidates.some((raw) => {
        const clean = String(raw).replace(/^\/+/, '');
        return clean === normSub || clean.startsWith(`${normSub}/`) || ROOT_LEGAL_FILE_RE.test(clean);
      });
    });
  };

  async function getCompareCommits(repo, baseSha, headSha) {
    const key = `${repo.toLowerCase()}::${baseSha}..${headSha}`;
    if (!compareCache.has(key)) {
      compareCache.set(key, await github.compareCommits(repo, baseSha, headSha));
    }
    return compareCache.get(key);
  }

  async function getRepoHead(repo) {
    const key = repo.toLowerCase();
    if (!headCache.has(key)) {
      headCache.set(key, await github.getHeadCommit(repo));
    }
    return headCache.get(key);
  }

  const updates = [];
  const additions = [];
  const skipped = [];
  const deadRepos = [];
  const archivedRepos = [];
  let haltedReason = null;
  let budgetHalted = false;
  let budgetHaltedCode = null;
  let prunedCacheEntries = 0;

  if (mode === 'deep-audit') {
    for (const entry of existingEntries) {
      const m = entry.manifest;
      if ((m.source?.kind ?? 'git') !== 'git' || !m.source?.repo) continue;
      try {
        const head = await getRepoHead(m.source.repo);
        if (head?.archived === true) {
          archivedRepos.push({ id: m.id, repo: m.source.repo });
        }
      } catch (err) {
        const msg = String(err?.message || err);
        if (/HTTP (?:404|410|451)/.test(msg)) {
          deadRepos.push({ id: m.id, repo: m.source.repo, reason: msg });
        } else {
          skipped.push({ id: m.id, kind: 'deep-audit', reason: msg });
        }
      }
    }
    if (!dryRun && cacheRoot && fs.existsSync(cacheRoot)) {
      const cutoffMs = Date.now() - 30 * 86_400 * 1000;
      for (const name of fs.readdirSync(cacheRoot)) {
        const full = path.join(cacheRoot, name);
        try {
          const st = fs.statSync(full);
          if (st.mtimeMs < cutoffMs) {
            fs.rmSync(full, { recursive: true, force: true });
            prunedCacheEntries += 1;
          }
        } catch {
          // Ignore transient stat/rm errors
        }
      }
    }
    return {
      mode,
      dryRun,
      updates,
      additions,
      remoteCandidates: [],
      marketplaceAccepted: [],
      marketplaceDuplicates: [],
      viralBatch: [],
      deadRepos,
      archivedRepos,
      prunedCacheEntries,
      skipped,
      tierAUpdates: [],
      tierBItems: [],
      evaluations,
      runtimeHalted,
      budgetHalted: false,
      budgetHaltedCode: null,
      haltedReason: null,
      hasChanges: false,
    };
  }

  // 1. Check existing pinned manifests for newer upstream commits (skipped in viral-scout mode)
  if (mode !== 'viral-scout') {
    for (const entry of existingEntries) {
      if (budgetHalted || runtimeHalted) break;
      const m = entry.manifest;
      if ((m.source?.kind ?? 'git') !== 'git' || !m.source?.repo) continue;
      let head;
      try {
        head = await getRepoHead(m.source.repo);
      } catch (err) {
        skipped.push({ id: m.id, kind: 'update', reason: `Upstream fetch error: ${err.message}` });
        continue;
      }

      if (!head?.sha || head.sha === m.source.commit) continue;

      let cachedCompare = null;
      let compareError = null;
      if (typeof github.compareCommits === 'function') {
        try {
          cachedCompare = await getCompareCommits(m.source.repo, m.source.commit, head.sha);
          if (m.source.path && !didSubdirChange(cachedCompare, m.source.path)) {
            skipped.push({
              id: m.id,
              kind: 'update',
              reason: `Subdir "${m.source.path}" untouched in ${m.source.commit.slice(0, 8)}..${head.sha.slice(0, 8)}`,
            });
            continue;
          }
        } catch (err) {
          compareError = err;
        }
      }

      if (!hasTimeAndBudget()) break;

      if (isBlockedProprietarySource(m.source.repo, m.source.path || '')) {
        skipped.push({ id: m.id, kind: 'update', reason: 'Blocked proprietary source path' });
        continue;
      }
      if (head.license && head.license !== 'NOASSERTION' && !isAllowedLicense(head.license)) {
        skipped.push({
          id: m.id,
          kind: 'update',
          reason: `Upstream license changed to disallowed SPDX "${head.license}"`,
        });
        continue;
      }

      const candidate = {
        ...m,
        source: { ...m.source, commit: head.sha },
      };
      delete candidate.audit;

      try {
        const { dirPath } = await materialize(candidate, { cacheRoot });
        if (!head.license || head.license === 'NOASSERTION') {
          const licenseFiles = fs
            .readdirSync(dirPath)
            .filter((name) => /^(?:licen[cs]e|copying)(?:\.[A-Za-z0-9]+)?$/i.test(name));
          if (licenseFiles.length === 0) {
            skipped.push({
              id: m.id,
              kind: 'update',
              reason: 'Upstream license metadata missing/NOASSERTION and no LICENSE/COPYING file found',
            });
            continue;
          }
          const combined = licenseFiles
            .map((name) => fs.readFileSync(path.join(dirPath, name), 'utf8'))
            .join('\n');
          const detected = detectPermissiveLicenseFromText(combined);
          if (isRestrictedLicenseText(combined) || !detected) {
            skipped.push({
              id: m.id,
              kind: 'update',
              reason: 'Upstream license file indicates copyleft, proprietary, or unverified terms',
            });
            continue;
          }
          candidate.source.license = detected;
        }
        evaluations += 1;
        const result = await inspectComponent({
          dirPath,
          manifest: candidate,
          cache,
          judge,
          preferExternalCli,
          requireExternalCli,
          ...(rubricVersion ? { rubricVersion } : {}),
        });

        if (result.decision === 'publish') {
          const updatedManifest = {
            ...result.compiledManifest,
            storefront: m.storefront
              ? {
                  ...result.compiledManifest.storefront,
                  ...m.storefront,
                  ...(m.type === 'team' ? { experimental: true } : {}),
                }
              : result.compiledManifest.storefront,
          };
          const check = validateManifest(updatedManifest);
          if (!check.valid) {
            skipped.push({
              id: m.id,
              kind: 'update',
              reason: `Schema validation failed: ${check.errors.join('; ')}`,
            });
            continue;
          }
          const baseTier = classifyTrustTier({
            repo: m.source.repo,
            sourceKind: m.source.kind || 'git',
          });
          let diffGuard;
          if (typeof github.compareCommits === 'function') {
            if (cachedCompare) {
              diffGuard = evaluateTierADiffGuard(cachedCompare);
            } else {
              diffGuard = {
                safeForTierA: false,
                demoted: true,
                tier: 'B',
                reasons: [`compare-failed:${compareError?.message || 'unknown'}`],
                flaggedFiles: [],
              };
            }
          } else {
            // Fail closed when commit comparison is unavailable
            diffGuard = {
              safeForTierA: false,
              demoted: true,
              tier: 'B',
              reasons: ['diff-unavailable'],
              flaggedFiles: [],
            };
          }
          const effectiveTier = baseTier === 'A' && diffGuard.safeForTierA ? 'A' : 'B';
          updates.push({
            id: m.id,
            filePath: entry.filePath,
            previousCommit: m.source.commit,
            nextCommit: head.sha,
            craftScore: updatedManifest.audit.craftScore,
            trustTier: effectiveTier,
            diffGuard,
            llmReviewed: Boolean(result.llmReviewed),
            autoMergeEligible: Boolean(result.autoMergeEligible && effectiveTier === 'A' && diffGuard.safeForTierA),
            partialScan: Boolean(result.securityReport?.partialScan),
            decision: result.decision,
            manifest: updatedManifest,
          });
          if (!dryRun) {
            fs.writeFileSync(
              entry.filePath,
              JSON.stringify(updatedManifest, null, 2) + '\n',
              'utf8'
            );
          }
        } else {
          skipped.push({
            id: m.id,
            kind: 'update',
            reason: `${result.decision}: ${result.reason}`,
          });
        }
      } catch (err) {
        if (err instanceof SpendCapExceededError) {
          budgetHalted = true;
          budgetHaltedCode = err.code;
          haltedReason = err.message;
          skipped.push({ id: m.id, kind: 'budget', reason: err.message });
          break;
        }
        skipped.push({ id: m.id, kind: 'update', reason: err.message });
      }
    }
  }

  // 2. Discover new candidates in watched upstream repositories (filtered by mode)
  const sources = (sourcesConfig?.sources ?? []).filter((src) => {
    const isTierB = src.trustTier === 'B' || classifyTrustTier({ repo: src.repo, sourceKind: 'git' }) !== 'A';
    if (mode === 'official-sync') return !isTierB;
    if (mode === 'viral-scout') return isTierB;
    return true;
  });
  for (const src of sources) {
    if (budgetHalted || runtimeHalted || additions.length >= maxNewPerRun) break;

    let head;
    let subdirs;
    try {
      head = await getRepoHead(src.repo);
      subdirs = src.mode === 'root' ? [''] : await github.listSubdirs(src.repo, src.scanDir, head.sha);
    } catch (err) {
      skipped.push({ id: src.repo, kind: 'source', reason: err.message });
      continue;
    }

    const excluded = new Set(src.excludePaths ?? []);
    const needsLicenseTextVerify = !isAllowedLicense(head.license);
    const hasExplicitNonPermissiveSpdx =
      typeof head.license === 'string' &&
      head.license.trim() !== '' &&
      head.license !== 'NOASSERTION' &&
      !isAllowedLicense(head.license);
    const license = hasExplicitNonPermissiveSpdx
      ? null
      : isAllowedLicense(head.license)
        ? head.license
        : isAllowedLicense(src.defaultLicense)
          ? src.defaultLicense
          : null;

    for (const subPath of subdirs) {
      if (budgetHalted || runtimeHalted || additions.length >= maxNewPerRun) break;
      if (excluded.has(subPath)) continue;
      if (existingBySource.has(sourceKey(src.repo, subPath))) continue;
      if (skipIfRemoved(src.repo, subPath)) continue;
      if (isBlockedProprietarySource(src.repo, subPath)) {
        skipped.push({ id: subPath, kind: 'addition', reason: 'Blocked proprietary source path' });
        continue;
      }
      if (!license) {
        skipped.push({ id: subPath, kind: 'addition', reason: 'No verified permissive license' });
        continue;
      }
      if (!hasTimeAndBudget()) break;

      const baseSlug = toSlug(subPath ? path.posix.basename(subPath) : src.repo.split('/')[1] || '');
      if (!baseSlug || baseSlug.length < 3) continue;
      const candidateSlug = disambiguateSlug(baseSlug, {
        owner: src.repo.split('/')[0] || '',
        parentDir: path.posix.dirname(subPath).split('/').pop() || '',
        canonicalKeyStr: `git:${src.repo.toLowerCase()}:${subPath}`,
        existingIds,
      });

      const candidate = {
        id: candidateSlug,
        type: src.type || 'skill',
        source: {
          repo: src.repo,
          path: subPath,
          commit: head.sha,
          license,
        },
        ...(src.marketplaceIds ? { install: { marketplaceIds: src.marketplaceIds } } : {}),
        storefront: {
          displayName: toDisplayName(baseSlug),
          category: 'everyday',
          tagline: `Verified ${src.type || 'skill'} from ${src.repo.split('/')[0]} for everyday workflows.`,
          plainSummary: `Curated from ${src.repo} and verified through Skilltome Stage 1 & Stage 2 security and craftsmanship checks.`,
          highlights: ['Safety verified', 'Pinned source', 'Works across apps'],
          artifactSeed: ARTIFACT_SEEDS[(existingIds.size + additions.length) % ARTIFACT_SEEDS.length],
        },
      };

      try {
        const { dirPath } = await materialize(candidate, { cacheRoot });
        if (needsLicenseTextVerify) {
          const licenseFiles = fs
            .readdirSync(dirPath)
            .filter((name) => /^(?:licen[cs]e|copying)(?:\.[A-Za-z0-9]+)?$/i.test(name));
          const combined = licenseFiles
            .map((name) => fs.readFileSync(path.join(dirPath, name), 'utf8'))
            .join('\n');
          const detected = detectPermissiveLicenseFromText(combined);
          if (licenseFiles.length === 0 || isRestrictedLicenseText(combined) || !detected) {
            skipped.push({
              id: candidate.id,
              kind: 'addition',
              reason: 'Upstream license metadata is missing/NOASSERTION and LICENSE text could not be positively verified as permissive',
            });
            continue;
          }
          candidate.source.license = detected;
        }
        evaluations += 1;
        const result = await inspectComponent({
          dirPath,
          manifest: candidate,
          cache,
          judge,
          preferExternalCli,
          requireExternalCli,
          ...(rubricVersion ? { rubricVersion } : {}),
        });

        if (result.decision === 'publish') {
          const check = validateManifest(result.compiledManifest);
          if (!check.valid) {
            skipped.push({
              id: candidate.id,
              kind: 'addition',
              reason: `Schema validation failed: ${check.errors.join('; ')}`,
            });
            continue;
          }
          const subdir = TYPE_SUBDIRS[candidate.type] || 'skills';
          const outPath = path.join(registryDir, subdir, `${candidate.id}.json`);
          existingIds.add(candidate.id);
          existingBySource.set(sourceKey(src.repo, subPath), { filePath: outPath, manifest: result.compiledManifest });

          const trustTier = src.trustTier === 'B'
            ? 'B'
            : classifyTrustTier({ repo: src.repo, sourceKind: 'git' });
          additions.push({
            id: candidate.id,
            filePath: outPath,
            repo: src.repo,
            path: subPath,
            commit: head.sha,
            craftScore: result.compiledManifest.audit.craftScore,
            trustTier,
            llmReviewed: Boolean(result.llmReviewed),
            autoMergeEligible: Boolean(result.autoMergeEligible && trustTier === 'A'),
            partialScan: Boolean(result.securityReport?.partialScan),
            decision: result.decision,
            manifest: result.compiledManifest,
          });

          if (!dryRun) {
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(
              outPath,
              JSON.stringify(result.compiledManifest, null, 2) + '\n',
              'utf8'
            );
          }
        } else {
          skipped.push({
            id: candidate.id,
            kind: 'addition',
            reason: `${result.decision}: ${result.reason}`,
          });
        }
      } catch (err) {
        if (err instanceof SpendCapExceededError) {
          budgetHalted = true;
          budgetHaltedCode = err.code;
          haltedReason = err.message;
          skipped.push({ id: baseSlug, kind: 'budget', reason: err.message });
          break;
        }
        skipped.push({ id: baseSlug, kind: 'addition', reason: err.message });
      }
    }
  }

  const remoteCandidates = [];

  // 3. Optional Official MCP Registry API discovery channel (skipped in viral-scout mode)
  if (mode !== 'viral-scout' && !budgetHalted && !runtimeHalted && sourcesConfig?.mcpRegistry?.enabled && additions.length < maxNewPerRun) {
    let mcpCandidates = [];
    try {
      const mcpResult = await mcpRegistryFetcher({
        baseUrl: sourcesConfig.mcpRegistry.baseUrl,
        maxCandidates: sourcesConfig.mcpRegistry.maxCandidates ?? 20,
      });
      if (Array.isArray(mcpResult)) {
        mcpCandidates = mcpResult;
      } else if (mcpResult && Array.isArray(mcpResult.candidates)) {
        mcpCandidates = mcpResult.candidates;
        if (Array.isArray(mcpResult.skipped)) {
          skipped.push(...mcpResult.skipped.map((s) => ({ ...s, kind: 'mcp-registry' })));
        }
      }
    } catch (err) {
      skipped.push({ id: 'official-mcp-registry', kind: 'source', reason: err.message });
    }

    for (const mc of mcpCandidates) {
      if (budgetHalted || runtimeHalted || additions.length >= maxNewPerRun) break;
      if (mc.sourceKind === 'remote-mcp') {
        remoteCandidates.push(mc);
        skipped.push({
          id: mc.id,
          kind: 'remote-mcp',
          reason: 'Remote MCP staged for Tier B endpoint probe & inspection',
          remoteUrl: mc.remoteUrl,
        });
        continue;
      }
      if (!mc.repo) {
        skipped.push({ id: mc.id || 'unknown', kind: 'addition', reason: 'Missing GitHub repo' });
        continue;
      }
      if (existingBySource.has(sourceKey(mc.repo, mc.path || ''))) continue;
      if (skipIfRemoved(mc.repo, mc.path || '')) continue;
      if (
        isBlockedProprietarySource(mc.repo, mc.path || '') ||
        isParentOfBlockedProprietarySource(mc.repo, mc.path || '')
      ) {
        skipped.push({ id: mc.id, kind: 'addition', reason: 'Blocked proprietary source path' });
        continue;
      }

      const candidateSlug = disambiguateSlug(mc.id, {
        owner: mc.repo.split('/')[0] || '',
        parentDir: mc.path ? path.posix.dirname(mc.path).split('/').pop() || '' : '',
        canonicalKeyStr: `git:${mc.repo.toLowerCase()}:${mc.path || ''}`,
        existingIds,
      });

      let head;
      try {
        head = await getRepoHead(mc.repo);
      } catch (err) {
        skipped.push({ id: candidateSlug, kind: 'addition', reason: err.message });
        continue;
      }

      if (!isAllowedLicense(head.license)) {
        skipped.push({ id: candidateSlug, kind: 'addition', reason: `No verified permissive license (${head.license ?? 'none'})` });
        continue;
      }
      if (!hasTimeAndBudget()) break;

      const mcMpIds =
        mc?.marketplaceIds &&
        typeof mc.marketplaceIds === 'object' &&
        Object.keys(mc.marketplaceIds).length > 0
          ? mc.marketplaceIds
          : typeof mc?.namespace === 'string' && mc.namespace.trim()
            ? { 'mcp-registry': mc.namespace.trim() }
            : null;
      const candidate = {
        id: candidateSlug,
        type: 'mcp',
        source: {
          repo: mc.repo,
          path: mc.path || '',
          commit: head.sha,
          license: head.license,
        },
        ...(mcMpIds ? { install: { marketplaceIds: mcMpIds } } : {}),
        storefront: {
          displayName: mc.displayName,
          category: mc.category || 'automation',
          tags: mc.tags || ['mcp-server', 'official-registry', 'integration'],
          tagline: mc.tagline,
          plainSummary: `Discovered from the Official MCP Registry (${mc.repo}) and verified through Skilltome Stage 1 & Stage 2 checks.`,
          highlights: ['Official registry', 'Safety verified', 'Pinned source'],
          artifactSeed: ARTIFACT_SEEDS[(existingIds.size + additions.length) % ARTIFACT_SEEDS.length],
        },
      };

      try {
        const { dirPath } = await materialize(candidate, { cacheRoot });
        evaluations += 1;
        const result = await inspectComponent({
          dirPath,
          manifest: candidate,
          cache,
          judge,
          preferExternalCli,
          requireExternalCli,
          ...(rubricVersion ? { rubricVersion } : {}),
        });

        if (result.decision === 'publish') {
          const check = validateManifest(result.compiledManifest);
          if (!check.valid) {
            skipped.push({
              id: candidate.id,
              kind: 'addition',
              reason: `Schema validation failed: ${check.errors.join('; ')}`,
            });
            continue;
          }
          const outPath = path.join(registryDir, TYPE_SUBDIRS.mcp, `${candidate.id}.json`);
          const trustTier = classifyTrustTier({
            repo: mc.repo,
            sourceKind: 'git',
            isExternalMarketplaceRef: true,
          });
          existingIds.add(candidate.id);
          existingBySource.set(sourceKey(mc.repo, mc.path || ''), {
            filePath: outPath,
            manifest: result.compiledManifest,
          });
          additions.push({
            id: candidate.id,
            filePath: outPath,
            repo: mc.repo,
            path: mc.path || '',
            commit: head.sha,
            craftScore: result.compiledManifest.audit.craftScore,
            trustTier,
            llmReviewed: Boolean(result.llmReviewed),
            autoMergeEligible: Boolean(result.autoMergeEligible && trustTier === 'A'),
            partialScan: Boolean(result.securityReport?.partialScan),
            decision: result.decision,
            manifest: result.compiledManifest,
          });
          if (!dryRun) {
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(
              outPath,
              JSON.stringify(result.compiledManifest, null, 2) + '\n',
              'utf8'
            );
          }
        } else {
          skipped.push({
            id: candidate.id,
            kind: 'addition',
            reason: `${result.decision}: ${result.reason}`,
          });
        }
      } catch (err) {
        if (err instanceof SpendCapExceededError) {
          budgetHalted = true;
          budgetHaltedCode = err.code;
          haltedReason = err.message;
          skipped.push({ id: candidateSlug, kind: 'budget', reason: err.message });
          break;
        }
        skipped.push({ id: candidateSlug, kind: 'addition', reason: err.message });
      }
    }
  }

  // 4. Optional marketplace & viral scout hooks routed through tree expansion, 5-tier dedup, Tier B cap & Stage 1/2 inspection
  let marketplaceDedup = { accepted: [], duplicates: [] };
  let viralBatch = [];
  const treeCache = new Map();
  const buildRepoIdIndex = () => {
    const idx = new Map();
    for (const [key, val] of headCache.entries()) {
      if (Number.isInteger(val?.repoId) && val.repoId > 0) idx.set(key, val.repoId);
    }
    return idx;
  };

  async function inspectDiscoveredCandidate(cand, { origin }) {
    if (budgetHalted || runtimeHalted || additions.length >= maxNewPerRun) return 'stop';
    const sourceKind = cand?.sourceKind ?? cand?.source?.kind ?? 'git';
    const rawRepo = cand?.repo ?? cand?.source?.repo ?? '';
    const subPath = cand?.path ?? cand?.source?.path ?? '';

    if (sourceKind === 'remote-mcp') {
      remoteCandidates.push(cand);
      skipped.push({
        id: cand?.id || 'remote-mcp',
        kind: 'remote-mcp',
        reason: 'Remote MCP staged for Tier B endpoint probe & inspection',
        remoteUrl: cand?.remoteUrl,
      });
      return 'continue';
    }

    const repo = normalizeGitHubRepo(rawRepo);
    if (!repo) {
      skipped.push({ id: cand?.id || 'unknown', kind: 'addition', reason: 'Missing GitHub repo' });
      return 'continue';
    }
    if (!isSafeRelativePath(subPath)) {
      skipped.push({ id: cand?.id || subPath || repo, kind: 'addition', reason: 'Unsafe relative path' });
      return 'continue';
    }
    if (existingBySource.has(sourceKey(repo, subPath))) return 'continue';
    if (skipIfRemoved(repo, subPath)) return 'continue';
    if (
      isBlockedProprietarySource(repo, subPath) ||
      isParentOfBlockedProprietarySource(repo, subPath)
    ) {
      skipped.push({
        id: cand?.id || subPath || repo,
        kind: 'addition',
        reason: 'Blocked proprietary source path',
      });
      return 'continue';
    }

    const rawCommit = cand?.commit ?? cand?.source?.commit ?? null;
    const rawLicense = cand?.license ?? cand?.source?.license ?? null;
    const hasPinnedCommit = typeof rawCommit === 'string' && /^[0-9a-f]{40}$/i.test(rawCommit);
    let head = null;
    if (!hasPinnedCommit || !isAllowedLicense(rawLicense) || cand?.requiresSpdxVerification) {
      try {
        head = await getRepoHead(repo);
      } catch (err) {
        skipped.push({ id: cand?.id || repo, kind: 'addition', reason: err.message });
        return 'continue';
      }
    }

    const effectiveCommit = hasPinnedCommit ? rawCommit.toLowerCase() : head?.sha ?? null;
    if (!effectiveCommit) {
      skipped.push({ id: cand?.id || repo, kind: 'addition', reason: 'Unable to resolve commit SHA' });
      return 'continue';
    }

    if (
      typeof rawLicense === 'string' &&
      rawLicense.trim() !== '' &&
      rawLicense !== 'NOASSERTION' &&
      !isAllowedLicense(rawLicense)
    ) {
      skipped.push({
        id: cand?.id || repo,
        kind: 'addition',
        reason: `Disallowed SPDX license (${rawLicense})`,
      });
      return 'continue';
    }
    if (
      typeof head?.license === 'string' &&
      head.license.trim() !== '' &&
      head.license !== 'NOASSERTION' &&
      !isAllowedLicense(head.license)
    ) {
      skipped.push({
        id: cand?.id || repo,
        kind: 'addition',
        reason: `No verified permissive license (${head.license})`,
      });
      return 'continue';
    }

    const effectiveLicense = isAllowedLicense(rawLicense)
      ? rawLicense
      : isAllowedLicense(head?.license)
        ? head.license
        : null;
    if (!effectiveLicense) {
      skipped.push({
        id: cand?.id || repo,
        kind: 'addition',
        reason: `No verified permissive license (${rawLicense ?? head?.license ?? 'none'})`,
      });
      return 'continue';
    }

    if (!hasTimeAndBudget()) return 'stop';

    const baseSlug = toSlug(cand?.id || (subPath ? path.posix.basename(subPath) : repo.split('/')[1] || ''));
    const candidateSlug = disambiguateSlug(baseSlug || 'ability', {
      owner: repo.split('/')[0] || '',
      parentDir: subPath ? path.posix.dirname(subPath).split('/').pop() || '' : '',
      canonicalKeyStr: `git:${repo.toLowerCase()}:${subPath}`,
      existingIds,
    });
    const compType = Object.hasOwn(TYPE_SUBDIRS, cand?.type) ? cand.type : 'skill';
    const rawDisplayName = String(cand?.displayName || toDisplayName(candidateSlug)).trim();
    const displayName = (rawDisplayName.length >= 2 ? rawDisplayName : toDisplayName(candidateSlug)).slice(0, 48);
    const defaultTagline = `Verified ${compType} from ${repo.split('/')[0]} for everyday workflows.`;
    const rawTagline = String(cand?.tagline || '').trim();
    const tagline = (rawTagline.length >= 10 ? rawTagline : defaultTagline).slice(0, 120);
    const plainSummary = `Discovered via ${cand?.discoverySource || origin} (${repo}) and verified through Skilltome Stage 1 & Stage 2 security and craftsmanship checks.`.slice(0, 360);

    const candidate = {
      id: candidateSlug,
      type: compType,
      source: {
        repo,
        path: subPath,
        commit: effectiveCommit,
        license: effectiveLicense,
      },
      ...(cand?.marketplaceIds &&
      typeof cand.marketplaceIds === 'object' &&
      Object.keys(cand.marketplaceIds).length > 0
        ? { install: { marketplaceIds: cand.marketplaceIds } }
        : {}),
      storefront: {
        displayName,
        category: cand?.category || 'everyday',
        ...(Array.isArray(cand?.tags) && cand.tags.length > 0 ? { tags: cand.tags } : {}),
        tagline,
        plainSummary,
        highlights: ['Safety verified', 'Pinned source', 'Works across apps'],
        artifactSeed: ARTIFACT_SEEDS[(existingIds.size + additions.length) % ARTIFACT_SEEDS.length],
      },
    };

    try {
      const { dirPath } = await materialize(candidate, { cacheRoot });
      evaluations += 1;
      const result = await inspectComponent({
        dirPath,
        manifest: candidate,
        cache,
        judge,
        preferExternalCli,
        requireExternalCli,
        ...(rubricVersion ? { rubricVersion } : {}),
      });

      if (result.decision === 'publish') {
        const check = validateManifest(result.compiledManifest);
        if (!check.valid) {
          skipped.push({
            id: candidate.id,
            kind: 'addition',
            reason: `Schema validation failed: ${check.errors.join('; ')}`,
          });
          return 'continue';
        }
        const subdir = TYPE_SUBDIRS[candidate.type] || 'skills';
        const outPath = path.join(registryDir, subdir, `${candidate.id}.json`);
        const trustTier =
          origin === 'viral-scout'
            ? 'B'
            : classifyTrustTier({
                repo,
                sourceKind: 'git',
                isExternalMarketplaceRef: Boolean(cand?.isExternalMarketplaceRef),
              });
        const autoMergeEligible =
          origin === 'viral-scout'
            ? false
            : Boolean(result.autoMergeEligible && trustTier === 'A');

        existingIds.add(candidate.id);
        existingBySource.set(sourceKey(repo, subPath), {
          filePath: outPath,
          manifest: result.compiledManifest,
        });
        additions.push({
          id: candidate.id,
          filePath: outPath,
          repo,
          path: subPath,
          commit: effectiveCommit,
          craftScore: result.compiledManifest.audit.craftScore,
          trustTier,
          llmReviewed: Boolean(result.llmReviewed),
          autoMergeEligible,
          partialScan: Boolean(result.securityReport?.partialScan),
          decision: result.decision,
          manifest: result.compiledManifest,
        });

        if (!dryRun) {
          fs.mkdirSync(path.dirname(outPath), { recursive: true });
          fs.writeFileSync(
            outPath,
            JSON.stringify(result.compiledManifest, null, 2) + '\n',
            'utf8'
          );
        }
      } else {
        skipped.push({
          id: candidate.id,
          kind: 'addition',
          reason: `${result.decision}: ${result.reason}`,
        });
      }
    } catch (err) {
      if (err instanceof SpendCapExceededError) {
        budgetHalted = true;
        budgetHaltedCode = err.code;
        haltedReason = err.message;
        skipped.push({ id: candidateSlug, kind: 'budget', reason: err.message });
        return 'stop';
      }
      skipped.push({ id: candidateSlug, kind: 'addition', reason: err.message });
    }
    return 'continue';
  }

  if (
    mode !== 'viral-scout' &&
    !budgetHalted &&
    !runtimeHalted &&
    additions.length < maxNewPerRun &&
    evaluations < maxEvaluations &&
    typeof marketplaceFetcher === 'function' &&
    Array.isArray(sourcesConfig?.marketplaces)
  ) {
    try {
      const mktRaw = await marketplaceFetcher(sourcesConfig.marketplaces);
      const mktCandidates = Array.isArray(mktRaw)
        ? mktRaw
        : Array.isArray(mktRaw?.candidates)
          ? mktRaw.candidates
          : [];
      if (!Array.isArray(mktRaw) && Array.isArray(mktRaw?.skipped)) {
        skipped.push(...mktRaw.skipped.map((s) => ({ ...s, kind: s.kind || 'marketplace' })));
      }
      marketplaceDedup = deduplicateCandidates(
        mktCandidates,
        Array.from(existingBySource.values()),
        { repoIdIndex: buildRepoIdIndex() }
      );
      for (const cand of marketplaceDedup.accepted) {
        const status = await inspectDiscoveredCandidate(cand, { origin: 'marketplace' });
        if (status === 'stop') break;
      }
    } catch (err) {
      skipped.push({ id: 'marketplaces', kind: 'source', reason: err.message });
    }
  }

  if (
    mode !== 'official-sync' &&
    !budgetHalted &&
    !runtimeHalted &&
    additions.length < maxNewPerRun &&
    evaluations < maxEvaluations &&
    typeof viralScoutRunner === 'function' &&
    sourcesConfig?.viralScouts
  ) {
    try {
      const vRaw = await viralScoutRunner(sourcesConfig.viralScouts);
      const vCandidates = Array.isArray(vRaw)
        ? vRaw
        : Array.isArray(vRaw?.candidates)
          ? vRaw.candidates
          : [];
      if (!Array.isArray(vRaw) && Array.isArray(vRaw?.skipped)) {
        skipped.push(...vRaw.skipped.map((s) => ({ ...s, kind: s.kind || 'viral-scout' })));
      }

      let expandedViral = vCandidates;
      if (typeof github?.listRepoTree === 'function') {
        const cachedGithub = {
          ...github,
          getHeadCommit: getRepoHead,
          async listRepoTree(repo, ref) {
            const key = `${String(repo).toLowerCase()}@${ref}`;
            if (!treeCache.has(key)) {
              treeCache.set(key, await github.listRepoTree(repo, ref));
            }
            return treeCache.get(key);
          },
        };
        const maxPerRepo =
          sourcesConfig.viralScouts.maxPerRepo ?? DEFAULT_MAX_SUBCOMPONENTS_PER_REPO;
        expandedViral = [];
        for (const vc of vCandidates) {
          const exp = await expandRepoCandidate(vc, {
            github: cachedGithub,
            maxPerRepo,
          });
          if (Array.isArray(exp.expanded) && exp.expanded.length > 0) {
            expandedViral.push(...exp.expanded);
          }
          if (Array.isArray(exp.skipped) && exp.skipped.length > 0) {
            skipped.push(
              ...exp.skipped.map((s) => ({ ...s, kind: s.kind || 'tree-expander' }))
            );
          }
        }
      }

      const vDedup = deduplicateCandidates(
        expandedViral,
        [...Array.from(existingBySource.values()), ...marketplaceDedup.accepted],
        { repoIdIndex: buildRepoIdIndex() }
      );
      viralBatch = selectTierBBatch(vDedup.accepted, {
        maxItems: sourcesConfig.viralScouts.tierBBatchCap ?? 15,
      });

      for (const cand of viralBatch) {
        const status = await inspectDiscoveredCandidate(cand, { origin: 'viral-scout' });
        if (status === 'stop') break;
      }
    } catch (err) {
      skipped.push({ id: 'viral-scouts', kind: 'source', reason: err.message });
    }
  }

  return {
    mode,
    dryRun,
    updates,
    additions,
    remoteCandidates,
    marketplaceAccepted: marketplaceDedup.accepted,
    marketplaceDuplicates: marketplaceDedup.duplicates,
    viralBatch,
    deadRepos,
    archivedRepos,
    prunedCacheEntries,
    skipped,
    evaluations,
    runtimeHalted,
    budgetHalted,
    budgetHaltedCode,
    haltedReason,
    tierAUpdates: updates.filter((u) => u.trustTier === 'A'),
    tierBItems: [
      ...updates.filter((u) => u.trustTier !== 'A'),
      ...additions.filter((a) => a.trustTier !== 'A'),
      ...remoteCandidates,
      ...viralBatch,
    ],
    hasChanges: updates.length > 0 || additions.length > 0,
  };
}

export function formatDiscoveryPrBody(report) {
  const lines = [
    '## Skilltome Scheduled Discovery Report',
    '',
    `- **SHA updates verified:** ${report.updates.length}`,
    `- **New abilities verified:** ${report.additions.length}`,
    `- **Skipped / withheld / rejected:** ${report.skipped.length}`,
    `- **Evaluated:** ${report.evaluations ?? (report.updates.length + report.additions.length)}${report.runtimeHalted ? ' *(halted cleanly at evaluation/runtime bound)*' : ''}`,
    '',
  ];

  if (report.updates.length > 0) {
    lines.push('### Verified Upstream SHA Updates', '| Ability | Trust Tier | Previous SHA | New SHA | Craft Score | Notes |', '|---|---:|---|---|---:|---|');
    for (const u of report.updates) {
      const note = u.diffGuard?.demoted
        ? `demoted: ${(u.diffGuard.reasons || []).join(', ')}`
        : 'clean diff';
      lines.push(`| \`${escapeCell(u.id)}\` | ${escapeCell(u.trustTier || 'B')} | \`${escapeCell(u.previousCommit.slice(0, 10))}\` | \`${escapeCell(u.nextCommit.slice(0, 10))}\` | ${escapeCell(u.craftScore)}/100 | ${escapeCell(note)} |`);
    }
    lines.push('');
  }

  if (report.additions.length > 0) {
    lines.push('### New Verified Abilities', '| Ability | Trust Tier | Source | Commit | Craft Score |', '|---|---:|---|---|---:|');
    for (const a of report.additions) {
      lines.push(`| \`${escapeCell(a.id)}\` | ${escapeCell(a.trustTier || 'B')} | \`${escapeCell(a.repo)}/${escapeCell(a.path)}\` | \`${escapeCell(a.commit.slice(0, 10))}\` | ${escapeCell(a.craftScore)}/100 |`);
    }
    lines.push('');
  }

  lines.push('All staged entries passed `@skilltome/inspector` Stage 1 (security, SPDX license, schema) and Stage 2 (70+ anti-slop quality bar).');
  return lines.join('\n');
}
