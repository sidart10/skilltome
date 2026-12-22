import {
  isAllowedLicense,
  isBlockedProprietarySource,
  isParentOfBlockedProprietarySource,
} from '@skilltome/schema';
import { SOURCE_TIER_RANKS } from './dedup.js';
import { classifyTrustTier } from './trust-tier.js';

const GITHUB_URL_RE =
  /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/(?!\.{1,2}(?:[/?#.]|$))([A-Za-z0-9._-]+?)(?:\.git)?(?:\/(?:tree|blob)\/[^/]+\/(.+))?(?:\/)?$/i;
const GITHUB_SLUG_RE =
  /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/(?!\.{1,2}(?:[/?#.]|$))([A-Za-z0-9._-]+)$/;
const SHA40_RE = /^[0-9a-f]{40}$/i;

function toSlug(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

function normRelPath(raw) {
  return String(raw ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/+/g, '/');
}

function parseExternalGitHubRef(source) {
  if (!source) return null;
  if (typeof source === 'object' && source.source === 'github' && typeof source.repo === 'string') {
    const m = source.repo.trim().match(GITHUB_SLUG_RE);
    if (!m) return null;
    const sha = typeof source.sha === 'string' && SHA40_RE.test(source.sha.trim())
      ? source.sha.trim().toLowerCase()
      : null;
    return {
      repo: `${m[1]}/${m[2]}`,
      path: normRelPath(source.path || ''),
      commit: sha,
    };
  }
  const urlCandidate =
    typeof source === 'object'
      ? source.url || source.repo
      : typeof source === 'string'
        ? source
        : null;
  if (typeof urlCandidate === 'string' && urlCandidate.startsWith('https://github.com/')) {
    const m = urlCandidate.trim().match(GITHUB_URL_RE);
    if (!m) return null;
    const sha =
      typeof source === 'object' &&
      typeof source.sha === 'string' &&
      SHA40_RE.test(source.sha.trim())
        ? source.sha.trim().toLowerCase()
        : null;
    return {
      repo: `${m[1]}/${m[2]}`,
      path: normRelPath(m[3] || (typeof source === 'object' ? source.path || '' : '')),
      commit: sha,
    };
  }
  return null;
}

function isCommandOnlyEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.source === 'command') return true;
  if (entry.source && typeof entry.source === 'object' && entry.source.source === 'command') {
    return true;
  }
  if (!entry.source && typeof entry.command === 'string' && entry.command.trim()) {
    return true;
  }
  return false;
}

const ANTHROPIC_BLOCKED_DOC_SKILL_RE =
  /(?:^|\/)(?:document-skills|docx|pdf|pptx|xlsx|doc-coauthoring)(?:\/|$)/i;

function isBlockedPath(repo, relPath) {
  if (
    typeof repo === 'string' &&
    repo.toLowerCase().startsWith('anthropics/') &&
    ANTHROPIC_BLOCKED_DOC_SKILL_RE.test(String(relPath || ''))
  ) {
    return true;
  }
  return (
    isBlockedProprietarySource(repo, relPath) ||
    isParentOfBlockedProprietarySource(repo, relPath)
  );
}

/**
 * Parses `anthropics/claude-plugins-official` `.claude-plugin/marketplace.json`.
 * Splits local Tier A plugins vs. external Tier B repos, skips local-only `source: "command"`
 * entries, enforces proprietary blocks, and flags external refs for upstream SPDX checks.
 */
export function parseAnthropicMarketplace(
  manifestJson,
  {
    repo = 'anthropics/claude-plugins-official',
    commit = null,
    rootLicense = 'Apache-2.0',
  } = {}
) {
  const entries = Array.isArray(manifestJson?.plugins) ? manifestJson.plugins : [];
  const candidates = [];
  const skipped = [];

  for (const entry of entries) {
    const name = String(entry?.name || '').trim();
    const id = toSlug(name);
    if (isCommandOnlyEntry(entry)) {
      skipped.push({ id: id || name || 'unknown', reason: 'Skipped local-only command entry' });
      continue;
    }
    if (!id) {
      skipped.push({ id: name || 'unknown', reason: 'Missing valid plugin name' });
      continue;
    }

    const external = parseExternalGitHubRef(entry?.source);
    if (external) {
      if (isBlockedPath(external.repo, external.path)) {
        skipped.push({ id, reason: 'Blocked proprietary source path' });
        continue;
      }
      const trustTier = classifyTrustTier({
        repo: external.repo,
        sourceKind: 'git',
        isExternalMarketplaceRef: true,
      });
      candidates.push({
        id,
        type: 'plugin',
        repo: external.repo,
        path: external.path,
        commit: external.commit,
        license: null,
        trustTier,
        sourceTier: SOURCE_TIER_RANKS.OFFICIAL_MARKETPLACE_REPOINTER,
        requiresSpdxVerification: true,
        discoverySource: repo,
        displayName: entry?.displayName || name,
        tagline: String(entry?.description || `Plugin referenced by ${repo}.`).trim().slice(0, 120),
        marketplaceIds: { 'claude-official': name },
      });
      continue;
    }

    if (typeof entry?.source === 'string' && !entry.source.startsWith('http')) {
      const relPath = normRelPath(entry.source);
      if (isBlockedPath(repo, relPath)) {
        skipped.push({ id, reason: 'Blocked proprietary source path' });
        continue;
      }
      if (!isAllowedLicense(rootLicense)) {
        skipped.push({ id, reason: `Disallowed root license "${rootLicense}"` });
        continue;
      }
      candidates.push({
        id,
        type: 'plugin',
        repo,
        path: relPath,
        commit,
        license: rootLicense,
        trustTier: classifyTrustTier({ repo, sourceKind: 'git', isExternalMarketplaceRef: false }),
        sourceTier: SOURCE_TIER_RANKS.FIRST_PARTY_CANONICAL,
        requiresSpdxVerification: false,
        discoverySource: repo,
        displayName: entry?.displayName || name,
        tagline: String(entry?.description || `Official plugin from ${repo}.`).trim().slice(0, 120),
        marketplaceIds: { 'claude-official': name },
      });
      continue;
    }

    skipped.push({ id, reason: 'Unsupported or non-GitHub marketplace source' });
  }

  return { candidates, skipped };
}

/**
 * Parses `google/skills` (`index.json` + `.claude-plugin/marketplace.json`).
 * Resolves local Google skills/plugins as Tier A Rank 1 and external `GoogleCloudPlatform/*`
 * or third-party plugin repos with explicit target repo attribution and SPDX checks.
 */
export function parseGoogleSkillsCatalog({
  indexJson = null,
  marketplaceJson = null,
  repo = 'google/skills',
  commit = null,
  license = 'Apache-2.0',
} = {}) {
  const candidates = [];
  const skipped = [];

  const skills = Array.isArray(indexJson?.skills) ? indexJson.skills : [];
  for (const skill of skills) {
    const rawName = String(skill?.name || skill?.id || '').trim();
    const relPath = normRelPath(skill?.path || '');
    const id = toSlug(rawName || relPath.split('/').pop());
    if (!id || !relPath) {
      skipped.push({ id: rawName || 'unknown', reason: 'Missing Google skill name or path' });
      continue;
    }
    if (isBlockedPath(repo, relPath)) {
      skipped.push({ id, reason: 'Blocked proprietary source path' });
      continue;
    }
    candidates.push({
      id,
      type: 'skill',
      repo,
      path: relPath,
      commit,
      license: isAllowedLicense(skill?.license) ? skill.license : license,
      trustTier: classifyTrustTier({ repo, sourceKind: 'git' }),
      sourceTier: SOURCE_TIER_RANKS.FIRST_PARTY_CANONICAL,
      requiresSpdxVerification: !isAllowedLicense(skill?.license || license),
      discoverySource: `${repo}:index.json`,
      displayName: skill?.displayName || rawName,
      tagline: String(skill?.description || `Official skill from ${repo}.`).trim().slice(0, 120),
    });
  }

  const plugins = Array.isArray(marketplaceJson?.plugins) ? marketplaceJson.plugins : [];
  for (const plugin of plugins) {
    const name = String(plugin?.name || '').trim();
    const id = toSlug(name);
    if (isCommandOnlyEntry(plugin)) {
      skipped.push({ id: id || name || 'unknown', reason: 'Skipped local-only command entry' });
      continue;
    }
    if (!id) {
      skipped.push({ id: name || 'unknown', reason: 'Missing Google plugin name' });
      continue;
    }
    const external = parseExternalGitHubRef(plugin?.source);
    if (external) {
      if (isBlockedPath(external.repo, external.path)) {
        skipped.push({ id, reason: 'Blocked proprietary source path' });
        continue;
      }
      candidates.push({
        id,
        type: 'plugin',
        repo: external.repo,
        path: external.path,
        commit: external.commit,
        license: null,
        trustTier: classifyTrustTier({
          repo: external.repo,
          sourceKind: 'git',
          isExternalMarketplaceRef: true,
        }),
        sourceTier: SOURCE_TIER_RANKS.OFFICIAL_MARKETPLACE_REPOINTER,
        requiresSpdxVerification: true,
        discoverySource: `${repo}:marketplace.json`,
        displayName: plugin?.displayName || name,
        tagline: String(plugin?.description || `Plugin referenced by ${repo}.`).trim().slice(0, 120),
      });
      continue;
    }

    if (typeof plugin?.source === 'string' && !plugin.source.startsWith('http')) {
      const relPath = normRelPath(plugin.source);
      if (isBlockedPath(repo, relPath)) {
        skipped.push({ id, reason: 'Blocked proprietary source path' });
        continue;
      }
      candidates.push({
        id,
        type: 'plugin',
        repo,
        path: relPath,
        commit,
        license,
        trustTier: classifyTrustTier({ repo, sourceKind: 'git' }),
        sourceTier: SOURCE_TIER_RANKS.FIRST_PARTY_CANONICAL,
        requiresSpdxVerification: false,
        discoverySource: `${repo}:marketplace.json`,
        displayName: plugin?.displayName || name,
        tagline: String(plugin?.description || `Official plugin from ${repo}.`).trim().slice(0, 120),
      });
      continue;
    }

    skipped.push({ id, reason: 'Unsupported or non-GitHub Google plugin source' });
  }

  return { candidates, skipped };
}

/**
 * Parses `xai-org/plugin-marketplace`.
 * Splits local `xai-org` Tier A plugins vs. external Tier B plugins and enforces
 * per-repo SPDX gating (never blindly inheriting `xai-org`'s root license onto third-party repos).
 */
export function parseXaiPluginMarketplace(
  manifestJson,
  {
    repo = 'xai-org/plugin-marketplace',
    commit = null,
    rootLicense = 'Apache-2.0',
  } = {}
) {
  const entries = Array.isArray(manifestJson?.plugins) ? manifestJson.plugins : [];
  const candidates = [];
  const skipped = [];

  for (const entry of entries) {
    const name = String(entry?.name || '').trim();
    const id = toSlug(name);
    if (isCommandOnlyEntry(entry)) {
      skipped.push({ id: id || name || 'unknown', reason: 'Skipped local-only command entry' });
      continue;
    }
    if (!id) {
      skipped.push({ id: name || 'unknown', reason: 'Missing plugin name' });
      continue;
    }

    const external = parseExternalGitHubRef(entry?.source);
    if (external) {
      if (isBlockedPath(external.repo, external.path)) {
        skipped.push({ id, reason: 'Blocked proprietary source path' });
        continue;
      }
      const declaredLicense =
        typeof entry?.license === 'string' && entry.license.trim()
          ? entry.license.trim()
          : null;
      if (declaredLicense && declaredLicense !== 'NOASSERTION' && !isAllowedLicense(declaredLicense)) {
        skipped.push({
          id,
          reason: `Disallowed SPDX license "${declaredLicense}" on external repo ${external.repo}`,
        });
        continue;
      }
      candidates.push({
        id,
        type: 'plugin',
        repo: external.repo,
        path: external.path,
        commit: external.commit,
        license: isAllowedLicense(declaredLicense) ? declaredLicense : null,
        trustTier: classifyTrustTier({
          repo: external.repo,
          sourceKind: 'git',
          isExternalMarketplaceRef: true,
        }),
        sourceTier: SOURCE_TIER_RANKS.OFFICIAL_MARKETPLACE_REPOINTER,
        requiresSpdxVerification: !isAllowedLicense(declaredLicense),
        discoverySource: repo,
        displayName: entry?.displayName || name,
        tagline: String(entry?.description || `Plugin listed in ${repo}.`).trim().slice(0, 120),
        marketplaceIds: { 'grok-bot': name },
      });
      continue;
    }

    if (typeof entry?.source === 'string' && !entry.source.startsWith('http')) {
      const relPath = normRelPath(entry.source);
      if (isBlockedPath(repo, relPath)) {
        skipped.push({ id, reason: 'Blocked proprietary source path' });
        continue;
      }
      const effectiveLicense = isAllowedLicense(entry?.license) ? entry.license : rootLicense;
      if (!isAllowedLicense(effectiveLicense)) {
        skipped.push({ id, reason: `Disallowed license "${effectiveLicense}"` });
        continue;
      }
      candidates.push({
        id,
        type: 'plugin',
        repo,
        path: relPath,
        commit,
        license: effectiveLicense,
        trustTier: classifyTrustTier({ repo, sourceKind: 'git' }),
        sourceTier: SOURCE_TIER_RANKS.FIRST_PARTY_CANONICAL,
        requiresSpdxVerification: false,
        discoverySource: repo,
        displayName: entry?.displayName || name,
        tagline: String(entry?.description || `Official plugin from ${repo}.`).trim().slice(0, 120),
        marketplaceIds: { 'grok-bot': name },
      });
      continue;
    }

    skipped.push({ id, reason: 'Unsupported or non-GitHub marketplace source' });
  }

  return { candidates, skipped };
}
