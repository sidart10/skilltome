import crypto from 'node:crypto';
import { canonicalKey, normalizeGitHubRepo } from '@skilltome/schema';

export const SOURCE_TIER_RANKS = Object.freeze({
  FIRST_PARTY_CANONICAL: 1,
  VERIFIED_FIRST_PARTY_REMOTE: 2,
  OFFICIAL_MARKETPLACE_REPOINTER: 3,
  INDEPENDENT_COMMUNITY_OSS: 4,
  THIRD_PARTY_AGGREGATOR: 5,
});

function toSlugPart(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function clampSlug(raw, maxLen = 60) {
  return toSlugPart(raw).slice(0, maxLen).replace(/-+$/, '');
}

function normalizePathForKey(rawPath) {
  const cleaned = String(rawPath ?? '')
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/+/g, '/');
  return cleaned === '.' ? '' : cleaned;
}

function normalizeIncludeSuffix(include) {
  if (!Array.isArray(include) || include.length === 0) return '';
  const norm = Array.from(
    new Set(include.map((p) => normalizePathForKey(p)).filter(Boolean))
  ).sort();
  return norm.length > 0 ? `?include=${norm.join(',')}` : '';
}

function parsePositiveRepoId(raw) {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null;
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function computeCanonicalIds(candidate) {
  const keys = [];
  const source = candidate?.source || {
    kind: candidate?.sourceKind || 'git',
    repo: candidate?.repo,
    path: candidate?.path || '',
    include: candidate?.include,
    remoteUrl: candidate?.remoteUrl,
  };
  const normPath = normalizePathForKey(source.path);
  const includeSuffix = normalizeIncludeSuffix(source.include);

  try {
    keys.push(canonicalKey({ ...source, path: normPath }));
  } catch {
    const normRepo = normalizeGitHubRepo(source.repo);
    if (normRepo) {
      keys.push(`git:${normRepo.toLowerCase()}:${normPath}${includeSuffix}`);
    }
  }

  const repoId = parsePositiveRepoId(candidate?.repoId ?? source?.repoId);
  if (repoId !== null) {
    keys.push(`repoid:${repoId}:${normPath}${includeSuffix}`);
  }

  if (typeof candidate?.mcpNamespace === 'string' && candidate.mcpNamespace.trim()) {
    keys.push(`mcp-ns:${candidate.mcpNamespace.trim().toLowerCase()}`);
  }

  if (typeof candidate?.contentHash === 'string' && /^[0-9a-f]{64}$/i.test(candidate.contentHash)) {
    keys.push(`content:${candidate.contentHash.toLowerCase()}`);
  }

  return Array.from(new Set(keys.filter(Boolean)));
}

/**
 * Deterministic collision-free slug disambiguation ladder:
 *   `<base>` -> `<base>-<owner>` -> `<base>-<parent>-<owner>` -> `<base>-<hash6>`
 * Never overwrites an already-existing slug in `existingIds`.
 */
export function disambiguateSlug(
  baseSlug,
  { owner = '', parentDir = '', canonicalKeyStr = '', existingIds = new Set() } = {}
) {
  let base = clampSlug(baseSlug, 48);
  if (base.length < 3) base = clampSlug(`${base || 'ability'}-item`, 48);
  if (!existingIds.has(base)) return base;

  const ownerPart = toSlugPart(owner).slice(0, 20);
  if (ownerPart) {
    const withOwner = clampSlug(`${base}-${ownerPart}`);
    if (withOwner.length >= 3 && !existingIds.has(withOwner)) return withOwner;
  }

  const parentPart = toSlugPart(parentDir).slice(0, 20);
  if (parentPart && ownerPart) {
    const withParent = clampSlug(`${base}-${parentPart}-${ownerPart}`);
    if (withParent.length >= 3 && !existingIds.has(withParent)) return withParent;
  } else if (parentPart) {
    const withParentOnly = clampSlug(`${base}-${parentPart}`);
    if (withParentOnly.length >= 3 && !existingIds.has(withParentOnly)) return withParentOnly;
  }

  const digest = crypto
    .createHash('sha256')
    .update(canonicalKeyStr || `${owner}/${parentDir}/${base}`)
    .digest('hex')
    .slice(0, 6);
  const hashed = clampSlug(`${base.slice(0, 53)}-${digest}`);
  if (!existingIds.has(hashed)) return hashed;

  let counter = 2;
  while (counter < 1000) {
    const numbered = clampSlug(`${hashed.slice(0, 55)}-${counter}`);
    if (!existingIds.has(numbered)) return numbered;
    counter += 1;
  }
  throw new Error(`Unable to disambiguate slug for "${base}"`);
}

function recordProvenance(winner, loser) {
  const via = new Set(Array.isArray(winner.discoveredVia) ? winner.discoveredVia : []);
  if (winner.discoverySource) via.add(winner.discoverySource);
  if (loser.discoverySource) via.add(loser.discoverySource);
  if (Array.isArray(loser.discoveredVia)) {
    for (const item of loser.discoveredVia) via.add(item);
  }
  if (loser.repo) via.add(loser.repo);
  winner.discoveredVia = Array.from(via);
}

/**
 * 5-tier canonical deduplication with transitive merge across all matching keys:
 *  - Existing published entries ALWAYS win and keep their published slug/id.
 *  - Renamed GitHub repos match existing entries via positive integer `repoId`.
 *  - Among colliding candidates, lowest numeric `sourceTier` wins (tie-broken
 *    deterministically by primary canonical key).
 *  - Slugs are assigned deterministically in tier-first order so lower-tier items
 *    never steal natural slugs from higher-tier or exact-match candidates.
 */
export function deduplicateCandidates(
  candidates = [],
  existingEntries = [],
  { repoIdIndex = new Map() } = {}
) {
  const existingIds = new Set();
  const existingByKey = new Map();
  const existingAttribution = new Map();

  for (const entry of existingEntries) {
    const manifest = entry?.manifest || entry;
    if (!manifest?.id) continue;
    existingIds.add(manifest.id);

    const normRepo = normalizeGitHubRepo(manifest?.source?.repo);
    const enriched = {
      ...manifest,
      repoId:
        entry?.repoId ??
        manifest?.repoId ??
        (normRepo ? repoIdIndex.get(normRepo.toLowerCase()) : null) ??
        null,
      contentHash: entry?.contentHash ?? manifest?.audit?.contentHash ?? null,
    };
    for (const key of computeCanonicalIds(enriched)) {
      if (!existingByKey.has(key)) {
        existingByKey.set(key, manifest.id);
      }
    }
  }

  const winners = new Set();
  const winnerByKey = new Map();
  const duplicates = [];

  for (const raw of candidates) {
    const sourceTier = Number.isInteger(raw?.sourceTier)
      ? raw.sourceTier
      : SOURCE_TIER_RANKS.INDEPENDENT_COMMUNITY_OSS;
    const candidate = {
      ...raw,
      sourceTier,
      discoveredVia: Array.isArray(raw?.discoveredVia) ? [...raw.discoveredVia] : [],
    };
    const keys = computeCanonicalIds(candidate);
    candidate._keys = keys;
    candidate._primaryKey = keys[0] || '';

    // Check against already-published entries (including renamed repos via repoId)
    let matchedExistingId = null;
    for (const key of keys) {
      if (existingByKey.has(key)) {
        matchedExistingId = existingByKey.get(key);
        break;
      }
    }
    if (matchedExistingId) {
      const attrSet = existingAttribution.get(matchedExistingId) || new Set();
      if (candidate.discoverySource) attrSet.add(candidate.discoverySource);
      for (const v of candidate.discoveredVia) attrSet.add(v);
      existingAttribution.set(matchedExistingId, attrSet);
      duplicates.push({
        candidate,
        reason: `Matches existing published ability "${matchedExistingId}"`,
        canonicalId: matchedExistingId,
      });
      continue;
    }

    // Collect ALL matching existing winners (prevents transitive split-brain)
    const matchedWinners = new Set();
    for (const key of keys) {
      const w = winnerByKey.get(key);
      if (w) matchedWinners.add(w);
    }

    if (matchedWinners.size === 0) {
      winners.add(candidate);
      for (const key of keys) winnerByKey.set(key, candidate);
      continue;
    }

    const pool = [candidate, ...matchedWinners].sort(
      (a, b) =>
        a.sourceTier - b.sourceTier ||
        a._primaryKey.localeCompare(b._primaryKey)
    );
    const champion = pool[0];
    const allKeys = new Set(champion._keys);

    for (const loser of pool.slice(1)) {
      recordProvenance(champion, loser);
      for (const lk of loser._keys) allKeys.add(lk);
      winners.delete(loser);
      duplicates.push({
        candidate: loser,
        reason: `Superseded by higher-rank source tier ${champion.sourceTier} (${champion._primaryKey})`,
        canonicalRef: champion,
        canonicalId: champion.id || null,
      });
    }

    champion._keys = Array.from(allKeys);
    winners.add(champion);
    for (const k of allKeys) winnerByKey.set(k, champion);
  }

  // Deterministic tier-first slug assignment; reserve exact natural slugs before disambiguating
  const sortedWinners = Array.from(winners).sort(
    (a, b) =>
      a.sourceTier - b.sourceTier ||
      a._primaryKey.localeCompare(b._primaryKey)
  );

  const assignedIds = new Set(existingIds);
  const resolved = sortedWinners.map((winner) => {
    const rawRepo = winner.source?.repo || winner.repo || '';
    const normRepo = normalizeGitHubRepo(rawRepo) || '';
    const owner = normRepo ? normRepo.split('/')[0] : '';
    const relPath = normalizePathForKey(winner.source?.path ?? winner.path ?? '');
    const parentDir = relPath.includes('/')
      ? relPath.split('/').slice(-2, -1)[0] || ''
      : '';
    const baseSlug = winner.id || relPath.split('/').pop() || normRepo.split('/')[1] || 'ability';
    const primaryKey = winner._primaryKey;

    const finalId = disambiguateSlug(baseSlug, {
      owner,
      parentDir,
      canonicalKeyStr: primaryKey,
      existingIds: assignedIds,
    });
    assignedIds.add(finalId);
    winner._finalId = finalId;

    const { _keys, _primaryKey, _finalId, ...clean } = winner;
    return {
      ...clean,
      id: finalId,
      canonicalKey: primaryKey,
    };
  });

  // Backfill exact final canonicalId on duplicates superseded in this batch
  const finalizedDuplicates = duplicates.map((dup) => {
    if (dup.canonicalRef?._finalId) {
      const { canonicalRef, ...rest } = dup;
      return { ...rest, canonicalId: canonicalRef._finalId };
    }
    return dup;
  });

  return {
    accepted: resolved,
    duplicates: finalizedDuplicates,
    existingAttribution,
  };
}
