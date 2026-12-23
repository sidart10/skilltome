import {
  isAllowedLicense,
  isBlockedProprietarySource,
  isParentOfBlockedProprietarySource,
  isSafeRelativePath,
  normalizeGitHubRepo,
} from '@skilltome/schema';
import { SOURCE_TIER_RANKS } from './dedup.js';
import { classifyTrustTier } from './trust-tier.js';

const GITHUB_TREE_URL_RE =
  /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/]+)\/(.+))?(?:\/)?$/i;
const SHA40_RE = /^[0-9a-f]{40}$/i;
const SCHEME_PREFIX_RE = /^\s*[a-z][a-z0-9+.-]*:/i;
const PERCENT_ENC_RE = /%[0-9a-f]{2}/i;

const ANTHROPIC_BLOCKED_DOC_SKILL_RE =
  /(?:^|\/)(?:document-skills|document-processing|(?:docx|pdf|pptx|xlsx|doc-coauthoring)(?:-(?:official|anthropic))?)(?:\/|$)/i;

function toSlug(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

function safeDisplayName(raw, fallback) {
  const clean = String(raw || fallback || 'Ability').trim().replace(/\s+/g, ' ');
  return clean.slice(0, 48);
}

/**
 * Validates and normalizes a relative path strictly. Returns `null` if the path
 * contains traversal (`..`), percent-encoding, backslashes, or fails `isSafeRelativePath`.
 */
function sanitizeRelPath(raw) {
  if (raw === null || raw === undefined || raw === '') return '';
  if (typeof raw !== 'string') return null;
  if (PERCENT_ENC_RE.test(raw)) return null;
  const trimmed = raw.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+|\/+$/g, '');
  if (!trimmed || trimmed === '.') return '';
  if (!isSafeRelativePath(trimmed)) return null;
  return trimmed;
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

function parseExternalGitHubRef(source) {
  if (!source) return null;
  if (typeof source === 'object' && source.source === 'github' && typeof source.repo === 'string') {
    const repo = normalizeGitHubRepo(source.repo);
    if (!repo) return { invalid: true, reason: 'Invalid GitHub repo reference' };
    const relPath = sanitizeRelPath(source.path || '');
    if (relPath === null) return { invalid: true, reason: 'Unsafe or encoded relative path' };
    const sha =
      typeof source.sha === 'string' && SHA40_RE.test(source.sha.trim())
        ? source.sha.trim().toLowerCase()
        : null;
    return { repo, path: relPath, commit: sha };
  }
  const urlCandidate =
    typeof source === 'object'
      ? source.url || source.repo
      : typeof source === 'string'
        ? source
        : null;
  if (typeof urlCandidate === 'string' && /^https:\/\/github\.com\//i.test(urlCandidate.trim())) {
    const m = urlCandidate.trim().match(GITHUB_TREE_URL_RE);
    if (!m) return { invalid: true, reason: 'Invalid GitHub URL' };
    const repo = normalizeGitHubRepo(`${m[1]}/${m[2]}`);
    if (!repo) return { invalid: true, reason: 'Invalid GitHub repo slug' };
    const rawSub = m[4] || (typeof source === 'object' ? source.path || '' : '');
    const relPath = sanitizeRelPath(rawSub);
    if (relPath === null) return { invalid: true, reason: 'Unsafe or encoded relative path' };
    const shaFromRef = m[3] && SHA40_RE.test(m[3]) ? m[3].toLowerCase() : null;
    const sha =
      (typeof source === 'object' && typeof source.sha === 'string' && SHA40_RE.test(source.sha.trim())
        ? source.sha.trim().toLowerCase()
        : null) || shaFromRef;
    return { repo, path: relPath, commit: sha };
  }
  return null;
}

function checkExplicitLicense(declared) {
  if (declared === undefined || declared === null || declared === '') {
    return { ok: true, value: null };
  }
  const clean = String(declared).trim();
  if (!clean || clean === 'NOASSERTION') return { ok: true, value: null };
  if (!isAllowedLicense(clean)) {
    return { ok: false, reason: `Disallowed SPDX license "${clean}"` };
  }
  return { ok: true, value: clean };
}

function parseLocalEntry(entry, { repo, commit, rootLicense, discoverySource, marketplaceIds }) {
  const name = String(entry?.name || '').trim();
  const id = toSlug(name);
  if (SCHEME_PREFIX_RE.test(entry.source)) {
    return { skip: { id, reason: 'Non-local URI source is not supported as a local path' } };
  }
  const relPath = sanitizeRelPath(entry.source);
  if (relPath === null) {
    return { skip: { id, reason: 'Unsafe or encoded local path' } };
  }
  if (isBlockedPath(repo, relPath) || ANTHROPIC_BLOCKED_DOC_SKILL_RE.test(name) && repo.toLowerCase().startsWith('anthropics/')) {
    return { skip: { id, reason: 'Blocked proprietary source path' } };
  }
  const licCheck = checkExplicitLicense(entry?.license);
  if (!licCheck.ok) {
    return { skip: { id, reason: licCheck.reason } };
  }
  const effectiveLicense = licCheck.value || (isAllowedLicense(rootLicense) ? rootLicense : null);
  if (!effectiveLicense) {
    return { skip: { id, reason: `Disallowed root license "${rootLicense}"` } };
  }
  return {
    candidate: {
      id,
      type: 'plugin',
      repo,
      path: relPath,
      commit,
      license: effectiveLicense,
      trustTier: classifyTrustTier({ repo, sourceKind: 'git', isExternalMarketplaceRef: false }),
      sourceTier: SOURCE_TIER_RANKS.FIRST_PARTY_CANONICAL,
      requiresSpdxVerification: false,
      discoverySource,
      displayName: safeDisplayName(entry?.displayName, name),
      tagline: String(entry?.description || `Official plugin from ${repo}.`).trim().slice(0, 120),
      ...(marketplaceIds ? { marketplaceIds } : {}),
    },
  };
}

/**
 * Parses `anthropics/claude-plugins-official` `.claude-plugin/marketplace.json`.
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
    if (external?.invalid) {
      skipped.push({ id, reason: external.reason });
      continue;
    }
    if (external) {
      if (isBlockedPath(external.repo, external.path)) {
        skipped.push({ id, reason: 'Blocked proprietary source path' });
        continue;
      }
      const licCheck = checkExplicitLicense(entry?.license);
      if (!licCheck.ok) {
        skipped.push({ id, reason: `${licCheck.reason} on external repo ${external.repo}` });
        continue;
      }
      candidates.push({
        id,
        type: 'plugin',
        repo: external.repo,
        path: external.path,
        commit: external.commit,
        license: licCheck.value,
        trustTier: classifyTrustTier({
          repo: external.repo,
          sourceKind: 'git',
          isExternalMarketplaceRef: true,
        }),
        sourceTier: SOURCE_TIER_RANKS.OFFICIAL_MARKETPLACE_REPOINTER,
        requiresSpdxVerification: !licCheck.value,
        discoverySource: repo,
        displayName: safeDisplayName(entry?.displayName, name),
        tagline: String(entry?.description || `Plugin referenced by ${repo}.`).trim().slice(0, 120),
        marketplaceIds: { 'claude-official': name },
      });
      continue;
    }

    if (typeof entry?.source === 'string') {
      const parsed = parseLocalEntry(entry, {
        repo,
        commit,
        rootLicense,
        discoverySource: repo,
        marketplaceIds: { 'claude-official': name },
      });
      if (parsed.skip) skipped.push(parsed.skip);
      else candidates.push(parsed.candidate);
      continue;
    }

    skipped.push({ id, reason: 'Unsupported or non-GitHub marketplace source' });
  }

  return { candidates, skipped };
}

/**
 * Parses `google/skills` (`index.json` + `.claude-plugin/marketplace.json`).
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
    const relPath = sanitizeRelPath(skill?.path || '');
    if (relPath === null || !relPath) {
      skipped.push({ id: rawName || 'unknown', reason: 'Missing, unsafe, or encoded Google skill path' });
      continue;
    }
    const id = toSlug(rawName || relPath.split('/').pop());
    if (!id) {
      skipped.push({ id: rawName || 'unknown', reason: 'Missing Google skill name' });
      continue;
    }
    if (isBlockedPath(repo, relPath)) {
      skipped.push({ id, reason: 'Blocked proprietary source path' });
      continue;
    }
    const licCheck = checkExplicitLicense(skill?.license);
    if (!licCheck.ok) {
      skipped.push({ id, reason: licCheck.reason });
      continue;
    }
    const effectiveLicense = licCheck.value || (isAllowedLicense(license) ? license : null);
    if (!effectiveLicense) {
      skipped.push({ id, reason: `Disallowed root license "${license}"` });
      continue;
    }
    candidates.push({
      id,
      type: 'skill',
      repo,
      path: relPath,
      commit,
      license: effectiveLicense,
      trustTier: classifyTrustTier({ repo, sourceKind: 'git' }),
      sourceTier: SOURCE_TIER_RANKS.FIRST_PARTY_CANONICAL,
      requiresSpdxVerification: !licCheck.value && !isAllowedLicense(license),
      discoverySource: `${repo}:index.json`,
      displayName: safeDisplayName(skill?.displayName, rawName),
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
    if (external?.invalid) {
      skipped.push({ id, reason: external.reason });
      continue;
    }
    if (external) {
      if (isBlockedPath(external.repo, external.path)) {
        skipped.push({ id, reason: 'Blocked proprietary source path' });
        continue;
      }
      const licCheck = checkExplicitLicense(plugin?.license);
      if (!licCheck.ok) {
        skipped.push({ id, reason: `${licCheck.reason} on external repo ${external.repo}` });
        continue;
      }
      candidates.push({
        id,
        type: 'plugin',
        repo: external.repo,
        path: external.path,
        commit: external.commit,
        license: licCheck.value,
        trustTier: classifyTrustTier({
          repo: external.repo,
          sourceKind: 'git',
          isExternalMarketplaceRef: true,
        }),
        sourceTier: SOURCE_TIER_RANKS.OFFICIAL_MARKETPLACE_REPOINTER,
        requiresSpdxVerification: !licCheck.value,
        discoverySource: `${repo}:marketplace.json`,
        displayName: safeDisplayName(plugin?.displayName, name),
        tagline: String(plugin?.description || `Plugin referenced by ${repo}.`).trim().slice(0, 120),
      });
      continue;
    }

    if (typeof plugin?.source === 'string') {
      const parsed = parseLocalEntry(plugin, {
        repo,
        commit,
        rootLicense: license,
        discoverySource: `${repo}:marketplace.json`,
      });
      if (parsed.skip) skipped.push(parsed.skip);
      else candidates.push(parsed.candidate);
      continue;
    }

    skipped.push({ id, reason: 'Unsupported or non-GitHub Google plugin source' });
  }

  return { candidates, skipped };
}

/**
 * Parses `xai-org/plugin-marketplace` (`.grok-plugin/marketplace.json`).
 * Supports string local paths, `{ type: "local", path }` objects, and external GitHub URL refs.
 * Only attaches `marketplaceIds["grok-bot"]` when a verified numeric ID is supplied via
 * `grokMarketplaceMap` (never emits slug strings that 404 on x.ai/bot/plugin/<id>).
 */
export function parseXaiPluginMarketplace(
  manifestJson,
  {
    repo = 'xai-org/plugin-marketplace',
    commit = null,
    rootLicense = null,
    grokMarketplaceMap = null,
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

    const mapped =
      grokMarketplaceMap && typeof grokMarketplaceMap === 'object' && Object.hasOwn(grokMarketplaceMap, name)
        ? grokMarketplaceMap[name]
        : null;
    const marketplaceIds = {};
    if (mapped?.grokBotId && /^[0-9]{1,16}$/.test(String(mapped.grokBotId))) {
      marketplaceIds['grok-bot'] = String(mapped.grokBotId);
    }
    if (mapped?.grokMarketplace && /^[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(String(mapped.grokMarketplace))) {
      marketplaceIds['grok-marketplace'] = String(mapped.grokMarketplace);
    }
    const hasMpIds = Object.keys(marketplaceIds).length > 0;

    const external = parseExternalGitHubRef(entry?.source);
    if (external?.invalid) {
      skipped.push({ id, reason: external.reason });
      continue;
    }
    if (external) {
      if (isBlockedPath(external.repo, external.path)) {
        skipped.push({ id, reason: 'Blocked proprietary source path' });
        continue;
      }
      const licCheck = checkExplicitLicense(entry?.license);
      if (!licCheck.ok) {
        skipped.push({
          id,
          reason: `${licCheck.reason} on external repo ${external.repo}`,
        });
        continue;
      }
      candidates.push({
        id,
        type: 'plugin',
        repo: external.repo,
        path: external.path,
        commit: external.commit,
        license: licCheck.value,
        trustTier: classifyTrustTier({
          repo: external.repo,
          sourceKind: 'git',
          isExternalMarketplaceRef: true,
        }),
        sourceTier: SOURCE_TIER_RANKS.OFFICIAL_MARKETPLACE_REPOINTER,
        requiresSpdxVerification: !licCheck.value,
        discoverySource: repo,
        displayName: safeDisplayName(entry?.displayName, name),
        tagline: String(entry?.description || `Plugin listed in ${repo}.`).trim().slice(0, 120),
        ...(hasMpIds ? { marketplaceIds } : {}),
      });
      continue;
    }

    const localSourcePath =
      typeof entry?.source === 'string'
        ? entry.source
        : entry?.source &&
            typeof entry.source === 'object' &&
            entry.source.type === 'local' &&
            typeof entry.source.path === 'string'
          ? entry.source.path
          : null;

    if (localSourcePath !== null) {
      if (SCHEME_PREFIX_RE.test(localSourcePath)) {
        skipped.push({ id, reason: 'Non-local URI source is not supported as a local path' });
        continue;
      }
      const relPath = sanitizeRelPath(localSourcePath);
      if (relPath === null) {
        skipped.push({ id, reason: 'Unsafe or encoded local path' });
        continue;
      }
      if (isBlockedPath(repo, relPath)) {
        skipped.push({ id, reason: 'Blocked proprietary source path' });
        continue;
      }
      const licCheck = checkExplicitLicense(entry?.license);
      if (!licCheck.ok) {
        skipped.push({ id, reason: licCheck.reason });
        continue;
      }
      const effectiveLicense = licCheck.value || (isAllowedLicense(rootLicense) ? rootLicense : null);
      candidates.push({
        id,
        type: 'plugin',
        repo,
        path: relPath,
        commit,
        license: effectiveLicense,
        trustTier: classifyTrustTier({ repo, sourceKind: 'git', isExternalMarketplaceRef: false }),
        sourceTier: SOURCE_TIER_RANKS.FIRST_PARTY_CANONICAL,
        requiresSpdxVerification: !effectiveLicense,
        discoverySource: repo,
        displayName: safeDisplayName(entry?.displayName, name),
        tagline: String(entry?.description || `Official plugin from ${repo}.`).trim().slice(0, 120),
        ...(hasMpIds ? { marketplaceIds } : {}),
      });
      continue;
    }

    skipped.push({ id, reason: 'Unsupported or non-GitHub marketplace source' });
  }

  return { candidates, skipped };
}

/**
 * Parses `openai/plugins` (`.agents/plugins/marketplace.json`).
 * Requires per-plugin SPDX verification from `pluginMetaByName[name]?.license`
 * (skips entries missing a permissive SPDX id or carrying `LicenseRef-*` terms).
 * Extracts ChatGPT connector IDs (`connector_*`) from `.app.json` metadata when present.
 */
export function parseOpenAiPluginsMarketplace(
  manifestJson,
  {
    repo = 'openai/plugins',
    commit = null,
    pluginMetaByName = null,
  } = {}
) {
  const entries = Array.isArray(manifestJson?.plugins) ? manifestJson.plugins : [];
  const marketplaceName = String(manifestJson?.name || 'openai-curated').trim() || 'openai-curated';
  const candidates = [];
  const skipped = [];

  for (const entry of entries) {
    const name = String(entry?.name || '').trim();
    const id = toSlug(name);
    if (!id) {
      skipped.push({ id: name || 'unknown', reason: 'Missing plugin name' });
      continue;
    }

    const rawPath =
      typeof entry?.source === 'string'
        ? entry.source
        : entry?.source &&
            typeof entry.source === 'object' &&
            entry.source.source === 'local' &&
            typeof entry.source.path === 'string'
          ? entry.source.path
          : null;
    if (rawPath === null) {
      skipped.push({ id, reason: 'Unsupported or non-local OpenAI marketplace source' });
      continue;
    }
    const relPath = sanitizeRelPath(rawPath);
    if (relPath === null) {
      skipped.push({ id, reason: 'Unsafe or encoded local path' });
      continue;
    }
    if (isBlockedPath(repo, relPath)) {
      skipped.push({ id, reason: 'Blocked proprietary source path' });
      continue;
    }

    const meta =
      pluginMetaByName && typeof pluginMetaByName === 'object' && Object.hasOwn(pluginMetaByName, name)
        ? pluginMetaByName[name]
        : null;
    const rawLicense = meta?.license ?? entry?.license ?? null;
    if (!rawLicense || typeof rawLicense !== 'string' || !isAllowedLicense(rawLicense.trim())) {
      skipped.push({
        id,
        reason: `Missing or non-permissive SPDX license (${String(rawLicense ?? 'none')})`,
      });
      continue;
    }

    const connectorId =
      typeof meta?.chatgptConnectorId === 'string' && /^[A-Za-z0-9_-]{4,96}$/.test(meta.chatgptConnectorId.trim())
        ? meta.chatgptConnectorId.trim()
        : null;
    const marketplaceIds = {
      codex: name,
      'codex-marketplace': marketplaceName,
      ...(connectorId ? { chatgpt: connectorId } : {}),
    };

    candidates.push({
      id,
      type: 'plugin',
      repo,
      path: relPath,
      commit,
      license: rawLicense.trim(),
      trustTier: classifyTrustTier({ repo, sourceKind: 'git', isExternalMarketplaceRef: false }),
      sourceTier: SOURCE_TIER_RANKS.FIRST_PARTY_CANONICAL,
      requiresSpdxVerification: false,
      discoverySource: repo,
      displayName: safeDisplayName(meta?.displayName ?? entry?.displayName, name),
      tagline: String(meta?.description || entry?.description || `Official plugin from ${repo}.`)
        .trim()
        .slice(0, 120),
      marketplaceIds,
    });
  }

  return { candidates, skipped };
}
