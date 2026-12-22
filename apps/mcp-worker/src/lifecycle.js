import { LIFECYCLE_STATES } from '@skilltome/schema';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const SHA40_RE = /^[0-9a-f]{40}$/;

export const SUPPRESSED_STATES = Object.freeze(new Set(['quarantined', 'tombstoned', 'removed']));
export const BLOCKED_LOAD_STATES = Object.freeze(new Set(['quarantined', 'removed']));
export const AUTO_MERGE_CONFIG_KEY = 'auto_merge_enabled';

function cleanReasonText(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
  return cleaned || null;
}

function isMissingTableError(err, tableName) {
  const msg = String(err?.message || err || '').toLowerCase();
  return msg.includes('no such table') && msg.includes(String(tableName).toLowerCase());
}

/**
 * Normalizes a static manifest `lifecycle` field (string or object) into a canonical record.
 */
export function normalizeManifestLifecycle(id, rawLifecycle) {
  if (!rawLifecycle) {
    return {
      abilityId: id,
      state: 'active',
      reason: null,
      effectiveAt: null,
      supersededBy: null,
      heldCommit: null,
      updatedAt: null,
    };
  }
  if (typeof rawLifecycle === 'string') {
    const state = LIFECYCLE_STATES.includes(rawLifecycle) ? rawLifecycle : 'active';
    return {
      abilityId: id,
      state,
      reason: null,
      effectiveAt: null,
      supersededBy: null,
      heldCommit: null,
      updatedAt: null,
    };
  }
  if (typeof rawLifecycle === 'object') {
    const state = LIFECYCLE_STATES.includes(rawLifecycle.state) ? rawLifecycle.state : 'active';
    const parsedTs =
      typeof rawLifecycle.updatedAt === 'string' && !Number.isNaN(Date.parse(rawLifecycle.updatedAt))
        ? Date.parse(rawLifecycle.updatedAt)
        : typeof rawLifecycle.effectiveAt === 'number' && Number.isFinite(rawLifecycle.effectiveAt)
          ? rawLifecycle.effectiveAt
          : null;
    const rawSuperseded =
      state === 'tombstoned' &&
      typeof rawLifecycle.supersededBy === 'string' &&
      SLUG_RE.test(rawLifecycle.supersededBy) &&
      rawLifecycle.supersededBy !== id
        ? rawLifecycle.supersededBy
        : null;
    const rawHeld =
      state === 'drift-hold' &&
      typeof rawLifecycle.heldCommit === 'string' &&
      SHA40_RE.test(rawLifecycle.heldCommit)
        ? rawLifecycle.heldCommit
        : null;
    return {
      abilityId: id,
      state,
      reason: cleanReasonText(rawLifecycle.reason),
      effectiveAt: parsedTs,
      supersededBy: rawSuperseded,
      heldCommit: rawHeld,
      updatedAt: parsedTs,
    };
  }
  return {
    abilityId: id,
    state: 'active',
    reason: null,
    effectiveAt: null,
    supersededBy: null,
    heldCommit: null,
    updatedAt: null,
  };
}

/**
 * Produces concise, plain-English guidance for a non-active lifecycle record.
 */
export function buildLifecycleAdvice(entry) {
  if (!entry || entry.state === 'active') return null;
  if (entry.state === 'drift-hold') {
    return 'Update paused at the last verified version while upstream changes are reviewed.';
  }
  if (entry.state === 'quarantined') {
    return `Paused for safety. Remove it from your Kit and run: npx skilltome remove ${entry.abilityId}`;
  }
  if (entry.state === 'removed') {
    return `This ability was removed and is no longer available. Run: npx skilltome remove ${entry.abilityId}`;
  }
  if (entry.state === 'tombstoned') {
    return entry.supersededBy
      ? `No longer listed. Replaced by "${entry.supersededBy}".`
      : 'No longer listed in the Skilltome catalog.';
  }
  return null;
}

/**
 * Loads all rows from `ability_lifecycle` into a cached Map<abilityId, LifecycleEntry>.
 * Returns an empty Map gracefully when D1 is unavailable or migration 0007 is not yet applied.
 */
export async function loadLifecycleMap(db, { cache = null, nowMs = Date.now(), ttlMs = 15_000 } = {}) {
  if (!db) return new Map();
  if (cache && cache.map instanceof Map && nowMs < cache.expiresAt) {
    return cache.map;
  }

  const cacheGen = cache ? (cache.generation ?? 0) : null;
  try {
    const res = await db
      .prepare(
        'SELECT ability_id, state, reason, effective_at, superseded_by, held_commit, updated_at FROM ability_lifecycle'
      )
      .all();
    const map = new Map();
    for (const row of res?.results || []) {
      if (!row?.ability_id || !LIFECYCLE_STATES.includes(row.state)) continue;
      map.set(row.ability_id, {
        abilityId: row.ability_id,
        state: row.state,
        reason: cleanReasonText(row.reason),
        effectiveAt: Number.isFinite(Number(row.effective_at)) ? Number(row.effective_at) : null,
        supersededBy:
          row.state === 'tombstoned' &&
          typeof row.superseded_by === 'string' &&
          SLUG_RE.test(row.superseded_by) &&
          row.superseded_by !== row.ability_id
            ? row.superseded_by
            : null,
        heldCommit:
          row.state === 'drift-hold' &&
          typeof row.held_commit === 'string' &&
          SHA40_RE.test(row.held_commit)
            ? row.held_commit
            : null,
        updatedAt: Number.isFinite(Number(row.updated_at)) ? Number(row.updated_at) : null,
      });
    }
    if (cache && (cache.generation ?? 0) === cacheGen) {
      cache.map = map;
      cache.expiresAt = nowMs + ttlMs;
    }
    return map;
  } catch (err) {
    if (isMissingTableError(err, 'ability_lifecycle')) {
      const empty = new Map();
      if (cache && (cache.generation ?? 0) === cacheGen) {
        cache.map = empty;
        cache.expiresAt = nowMs + ttlMs;
      }
      return empty;
    }
    throw err;
  }
}

/**
 * Resolves the effective lifecycle record for an ability ID.
 * Runtime D1 override always takes precedence over static manifest lifecycle.
 */
export function resolveAbilityLifecycle(id, catalogItem = null, lifecycleMap = null) {
  if (lifecycleMap instanceof Map && lifecycleMap.has(id)) {
    return lifecycleMap.get(id);
  }
  return normalizeManifestLifecycle(id, catalogItem?.lifecycle ?? null);
}

/**
 * Returns a catalog shallow-copy excluding `quarantined`, `tombstoned`, and `removed` abilities,
 * and annotating `drift-hold` entries with their active hold metadata.
 */
export function filterActiveCatalog(catalog, lifecycleMap = null) {
  const sourceItems = Array.isArray(catalog?.items) ? catalog.items : [];
  if (!(lifecycleMap instanceof Map) || lifecycleMap.size === 0) {
    const anyStaticNonActive = sourceItems.some((item) => item?.lifecycle);
    if (!anyStaticNonActive) return catalog;
  }

  const items = [];
  for (const item of sourceItems) {
    const entry = resolveAbilityLifecycle(item.id, item, lifecycleMap);
    if (SUPPRESSED_STATES.has(entry.state)) continue;
    if (entry.state === 'drift-hold') {
      items.push({
        ...item,
        lifecycle: {
          state: 'drift-hold',
          reason: entry.reason,
          effectiveAt: entry.effectiveAt,
          heldCommit: entry.heldCommit,
          advice: buildLifecycleAdvice(entry),
        },
      });
    } else {
      items.push(item);
    }
  }

  return {
    ...catalog,
    items,
  };
}

/**
 * Upserts a validated lifecycle override into D1 `ability_lifecycle`.
 */
export async function setAbilityLifecycle(
  db,
  { abilityId, state, reason = null, supersededBy = null, heldCommit = null, nowMs = Date.now() }
) {
  const cleanId = typeof abilityId === 'string' ? abilityId.trim() : '';
  if (!SLUG_RE.test(cleanId)) {
    return { ok: false, status: 400, error: 'abilityId must be a valid lowercase kebab-case slug.' };
  }
  if (!LIFECYCLE_STATES.includes(state)) {
    return { ok: false, status: 400, error: `state must be one of: ${LIFECYCLE_STATES.join(', ')}` };
  }
  const cleanReason = reason === null || reason === undefined ? null : cleanReasonText(reason);
  if (reason !== null && reason !== undefined && typeof reason !== 'string') {
    return { ok: false, status: 400, error: 'reason must be a string or null.' };
  }

  let cleanSupersededBy = null;
  if (supersededBy !== null && supersededBy !== undefined && supersededBy !== '') {
    if (typeof supersededBy !== 'string' || !SLUG_RE.test(supersededBy.trim())) {
      return { ok: false, status: 400, error: 'supersededBy must be a valid ability slug.' };
    }
    cleanSupersededBy = supersededBy.trim();
    if (cleanSupersededBy === cleanId) {
      return { ok: false, status: 400, error: 'supersededBy cannot reference the same ability id.' };
    }
    if (state !== 'tombstoned') {
      return { ok: false, status: 400, error: 'supersededBy is only allowed when state is "tombstoned".' };
    }
    // Reject indirect redirect cycles (a -> b -> a)
    const existingMap = await loadLifecycleMap(db, { nowMs, ttlMs: 0 });
    const seen = new Set([cleanId]);
    let cursor = cleanSupersededBy;
    let steps = 0;
    while (cursor && steps < 32) {
      if (seen.has(cursor)) {
        return {
          ok: false,
          status: 400,
          error: `supersededBy "${cleanSupersededBy}" creates a redirect cycle involving "${cursor}".`,
        };
      }
      seen.add(cursor);
      const nextEntry = existingMap.get(cursor);
      cursor = nextEntry?.state === 'tombstoned' ? nextEntry.supersededBy : null;
      steps += 1;
    }
  }

  let cleanHeldCommit = null;
  if (heldCommit !== null && heldCommit !== undefined && heldCommit !== '') {
    if (state !== 'drift-hold') {
      return { ok: false, status: 400, error: 'heldCommit is only allowed when state is "drift-hold".' };
    }
    if (typeof heldCommit !== 'string' || !SHA40_RE.test(heldCommit.trim())) {
      return { ok: false, status: 400, error: 'heldCommit must be a 40-character lowercase hex git SHA.' };
    }
    cleanHeldCommit = heldCommit.trim();
  }

  await db
    .prepare(
      'INSERT INTO ability_lifecycle (ability_id, state, reason, effective_at, superseded_by, held_commit, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(ability_id) DO UPDATE SET state = excluded.state, reason = excluded.reason, effective_at = excluded.effective_at, superseded_by = excluded.superseded_by, held_commit = excluded.held_commit, updated_at = excluded.updated_at'
    )
    .bind(cleanId, state, cleanReason, nowMs, cleanSupersededBy, cleanHeldCommit, nowMs)
    .run();

  const lifecycle = {
    abilityId: cleanId,
    state,
    reason: cleanReason,
    effectiveAt: nowMs,
    supersededBy: cleanSupersededBy,
    heldCommit: cleanHeldCommit,
    updatedAt: nowMs,
    advice: buildLifecycleAdvice({
      abilityId: cleanId,
      state,
      supersededBy: cleanSupersededBy,
    }),
  };

  return { ok: true, status: 200, lifecycle };
}

/**
 * Serializes non-active lifecycle overrides for public consumption (`GET /api/v1/lifecycle`).
 * Redacts `reason`, `supersededBy`, and `heldCommit` for `removed` entries so zero removed
 * upstream details leak publicly.
 */
export function serializePublicLifecycleOverrides(catalog, lifecycleMap = null) {
  const out = Object.create(null);
  const seen = new Set();

  if (lifecycleMap instanceof Map) {
    for (const [id, entry] of lifecycleMap.entries()) {
      seen.add(id);
      if (entry.state === 'active') continue;
      const isRemoved = entry.state === 'removed';
      out[id] = {
        state: entry.state,
        reason: isRemoved ? null : entry.reason,
        effectiveAt: entry.effectiveAt,
        supersededBy: entry.state === 'tombstoned' ? entry.supersededBy : null,
        heldCommit: entry.state === 'drift-hold' ? entry.heldCommit : null,
        advice: buildLifecycleAdvice(entry),
      };
    }
  }

  for (const item of catalog?.items || []) {
    if (seen.has(item.id) || !item?.lifecycle) continue;
    const entry = normalizeManifestLifecycle(item.id, item.lifecycle);
    if (entry.state === 'active') continue;
    const isRemoved = entry.state === 'removed';
    out[item.id] = {
      state: entry.state,
      reason: isRemoved ? null : entry.reason,
      effectiveAt: entry.effectiveAt,
      supersededBy: entry.state === 'tombstoned' ? entry.supersededBy : null,
      heldCommit: entry.state === 'drift-hold' ? entry.heldCommit : null,
      advice: buildLifecycleAdvice(entry),
    };
  }

  return { ...out };
}

export async function getRuntimeConfigFlag(db, key, fallback = null) {
  if (!db) return fallback;
  try {
    const row = await db
      .prepare('SELECT value FROM runtime_config WHERE key = ?')
      .bind(key)
      .first();
    return row && typeof row.value === 'string' ? row.value : fallback;
  } catch (err) {
    if (isMissingTableError(err, 'runtime_config')) return fallback;
    throw err;
  }
}

export async function setRuntimeConfigFlag(db, key, value, nowMs = Date.now()) {
  await db
    .prepare(
      'INSERT INTO runtime_config (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    )
    .bind(key, String(value), nowMs)
    .run();
}

export async function isAutoMergeEnabled(db) {
  const raw = await getRuntimeConfigFlag(db, AUTO_MERGE_CONFIG_KEY, '0');
  return raw === '1';
}

export async function setAutoMergeEnabled(db, enabled, nowMs = Date.now()) {
  if (typeof enabled !== 'boolean') {
    return { ok: false, status: 400, error: 'enabled must be a boolean.' };
  }
  await setRuntimeConfigFlag(db, AUTO_MERGE_CONFIG_KEY, enabled ? '1' : '0', nowMs);
  return { ok: true, status: 200, autoMergeEnabled: enabled, updatedAt: nowMs };
}
