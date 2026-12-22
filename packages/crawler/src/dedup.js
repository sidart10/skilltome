import crypto from 'node:crypto';
import { canonicalKey } from '@skilltome/schema';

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
  return String(rawPath ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/+/g, '/');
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

  try {
    keys.push(canonicalKey(source));
  } catch {
    if (source.repo) {
      keys.push(
        `git:${String(source.repo).toLowerCase()}:${normalizePathForKey(source.path)}`
      );
    }
  }

  const repoId = candidate?.repoId ?? source?.repoId ?? null;
  if (repoId !== null && repoId !== undefined && Number.isFinite(Number(repoId))) {
    keys.push(`repoid:${Number(repoId)}:${normalizePathForKey(source.path)}`);
  }

  if (candidate?.mcpNamespace) {
    keys.push(`mcp-ns:${String(candidate.mcpNamespace).trim().toLowerCase()}`);
  }

  if (candidate?.contentHash && /^[0-9a-f]{64}$/i.test(candidate.contentHash)) {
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
  const base = clampSlug(baseSlug, 48) || 'ability';
  if (!existingIds.has(base)) return base;

  const ownerPart = toSlugPart(owner).slice(0, 20);
  if (ownerPart) {
    const withOwner = clampSlug(`${base}-${ownerPart}`);
    if (withOwner && !existingIds.has(withOwner)) return withOwner;
  }

  const parentPart = toSlugPart(parentDir).slice(0, 20);
  if (parentPart && ownerPart) {
    const withParent = clampSlug(`${base}-${parentPart}-${ownerPart}`);
    if (withParent && !existingIds.has(withParent)) return withParent;
  } else if (parentPart) {
    const withParentOnly = clampSlug(`${base}-${parentPart}`);
    if (withParentOnly && !existingIds.has(withParentOnly)) return withParentOnly;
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
 * 5-tier canonical deduplication:
 *  - Existing published entries ALWAYS win and keep their published slug/id.
 *  - Renamed GitHub repos match existing entries via numeric `repoId`.
 *  - Among new candidates colliding on canonical key, `repoId`, `mcp-ns`, or
 *    `contentHash`, the lowest numeric `sourceTier` wins (Rank 1 beats Rank 2..5).
 */
export function deduplicateCandidates(
  candidates = [],
  existingEntries = [],
  { repoIdIndex = new Map() } = {}
) {
  const existingIds = new Set();
  const existingByKey = new Map();

  for (const entry of existingEntries) {
    const manifest = entry?.manifest || entry;
    if (!manifest?.id) continue;
    existingIds.add(manifest.id);

    const enriched = {
      ...manifest,
      repoId:
        entry?.repoId ??
        manifest?.repoId ??
        repoIdIndex.get(String(manifest?.source?.repo || '').toLowerCase()) ??
        null,
      contentHash: entry?.contentHash ?? manifest?.audit?.contentHash ?? null,
    };
    for (const key of computeCanonicalIds(enriched)) {
      existingByKey.set(key, manifest.id);
    }
  }

  const winners = [];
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
    const primaryKey = keys[0] || '';

    // Check against already-published entries (including renamed repos via repoId)
    let matchedExistingId = null;
    for (const key of keys) {
      if (existingByKey.has(key)) {
        matchedExistingId = existingByKey.get(key);
        break;
      }
    }
    if (matchedExistingId) {
      duplicates.push({
        candidate,
        reason: `Matches existing published ability "${matchedExistingId}"`,
        canonicalId: matchedExistingId,
      });
      continue;
    }

    // Check against other candidates in this batch
    let existingWinner = null;
    for (const key of keys) {
      if (winnerByKey.has(key)) {
        existingWinner = winnerByKey.get(key);
        break;
      }
    }

    if (existingWinner) {
      if (sourceTier < existingWinner.sourceTier) {
        // Incoming candidate outranks previous winner -> swap cleanly
        recordProvenance(candidate, existingWinner);
        const idx = winners.indexOf(existingWinner);
        if (idx !== -1) winners[idx] = candidate;
        for (const [k, w] of winnerByKey.entries()) {
          if (w === existingWinner) winnerByKey.set(k, candidate);
        }
        for (const k of keys) winnerByKey.set(k, candidate);
        duplicates.push({
          candidate: existingWinner,
          reason: `Superseded by higher-rank source tier ${sourceTier} (${primaryKey})`,
          canonicalId: candidate.id || null,
        });
      } else {
        recordProvenance(existingWinner, candidate);
        duplicates.push({
          candidate,
          reason: `Duplicate of higher-or-equal tier ${existingWinner.sourceTier} candidate`,
          canonicalId: existingWinner.id || null,
        });
      }
      continue;
    }

    winners.push(candidate);
    for (const key of keys) {
      winnerByKey.set(key, candidate);
    }
  }

  // Assign deterministic collision-free slugs to winning new candidates
  const assignedIds = new Set(existingIds);
  const resolved = winners.map((winner) => {
    const repo = winner.source?.repo || winner.repo || '';
    const owner = repo.includes('/') ? repo.split('/')[0] : '';
    const relPath = normalizePathForKey(winner.source?.path ?? winner.path ?? '');
    const parentDir = relPath.includes('/')
      ? relPath.split('/').slice(-2, -1)[0] || ''
      : '';
    const baseSlug = winner.id || relPath.split('/').pop() || repo.split('/')[1] || 'ability';
    const primaryKey = computeCanonicalIds(winner)[0] || '';

    const finalId = disambiguateSlug(baseSlug, {
      owner,
      parentDir,
      canonicalKeyStr: primaryKey,
      existingIds: assignedIds,
    });
    assignedIds.add(finalId);
    return {
      ...winner,
      id: finalId,
      canonicalKey: primaryKey,
    };
  });

  return {
    accepted: resolved,
    duplicates,
  };
}
