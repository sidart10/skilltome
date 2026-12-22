import { COMPONENT_TYPES } from '@skilltome/schema';
import { SUPPRESSED_STATES, resolveAbilityLifecycle } from './lifecycle.js';
import { isCompatibleWithPlatform } from './mcp.js';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const FTS_RESERVED_WORDS = new Set(['and', 'or', 'not', 'near']);
const UPSERT_ITEM_CHUNK_SIZE = 25; // 25 * 3 = 75 statements/batch (never splits mirror + FTS per item)
const DELETE_ITEM_CHUNK_SIZE = 40; // 40 * 2 = 80 statements/batch

/**
 * Returns true ONLY when Phase B D1 FTS5 search is explicitly enabled
 * (`ENABLE_D1_FTS_SEARCH === "true"`) AND `TELEMETRY_DB` is bound.
 */
export function isD1FtsEnabled(env) {
  return (
    String(env?.ENABLE_D1_FTS_SEARCH ?? '').trim().toLowerCase() === 'true' &&
    Boolean(env?.TELEMETRY_DB)
  );
}

/**
 * Sanitizes untrusted user search input into a safe SQLite FTS5 prefix MATCH expression.
 * Strips all FTS5 operators/punctuation and boolean keywords so arbitrary queries
 * can never trigger syntax errors or operator injection.
 */
export function sanitizeFtsQuery(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/["'*():^+\-{}\[\]\\/|~<>!?.,;=@#$%&]/g, ' ')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .trim();
  if (!cleaned) return null;

  const tokens = cleaned
    .split(/\s+/)
    .map((t) => t.toLowerCase().slice(0, 40))
    .filter((t) => t.length > 0 && !FTS_RESERVED_WORDS.has(t) && /^[\p{L}\p{N}_]+$/u.test(t))
    .slice(0, 12);

  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t}"*`).join(' ');
}

/**
 * Syncs a compiled catalog JSON payload into `abilities_mirror` and `abilities_fts`.
 * Upserts active items FIRST in item-aligned chunks (so each item's mirror + FTS rows
 * commit together), then deletes stale IDs LAST. Refuses empty wipes unless `allowEmpty: true`.
 */
export async function syncCatalogToD1(db, catalog, { nowMs = Date.now(), allowEmpty = false } = {}) {
  if (!db) throw new Error('D1 database binding is required for syncCatalogToD1');
  const items = Array.isArray(catalog?.items) ? catalog.items : [];
  const validItems = [];
  const skippedInvalidIds = [];
  for (const item of items) {
    if (item?.id && SLUG_RE.test(item.id)) {
      validItems.push(item);
    } else {
      skippedInvalidIds.push(String(item?.id ?? '<missing>'));
    }
  }

  if (validItems.length === 0 && !allowEmpty) {
    return {
      ok: false,
      status: 400,
      error: 'Refusing to sync an empty catalog without allowEmpty: true.',
      skippedInvalidIds,
    };
  }

  const incomingIds = new Set(validItems.map((i) => i.id));
  const execBatch = async (stmts) => {
    if (stmts.length === 0) return;
    if (typeof db.batch === 'function') {
      await db.batch(stmts);
    } else {
      for (const s of stmts) await s.run();
    }
  };

  // Phase 1: Upsert active items FIRST on item boundaries (3 statements per item kept together)
  for (let i = 0; i < validItems.length; i += UPSERT_ITEM_CHUNK_SIZE) {
    const chunk = validItems.slice(i, i + UPSERT_ITEM_CHUNK_SIZE);
    const stmts = [];
    for (const item of chunk) {
      const sourceKind = item.source?.kind ?? 'git';
      const repo = String(item.source?.repo ?? '');
      const vendor = String(item.source?.vendor ?? '');
      const tags = Array.isArray(item.storefront?.tags) ? item.storefront.tags : [];
      const compat = item.audit?.harnessCompat ?? {};
      const displayName = String(item.storefront?.displayName ?? item.id);
      const tagline = String(item.storefront?.tagline ?? '');
      const plainSummary = String(item.storefront?.plainSummary ?? '');
      const category = String(item.storefront?.category ?? '');
      const tier = String(item.audit?.tier ?? 'listed');
      const craftScore = Number.isFinite(Number(item.audit?.craftScore))
        ? Number(item.audit.craftScore)
        : 0;

      stmts.push(
        db
          .prepare(
            'INSERT INTO abilities_mirror (id, type, category, tier, craft_score, display_name, tagline, repo, vendor, source_kind, tags_json, compat_json, payload_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET type = excluded.type, category = excluded.category, tier = excluded.tier, craft_score = excluded.craft_score, display_name = excluded.display_name, tagline = excluded.tagline, repo = excluded.repo, vendor = excluded.vendor, source_kind = excluded.source_kind, tags_json = excluded.tags_json, compat_json = excluded.compat_json, payload_json = excluded.payload_json, updated_at = excluded.updated_at'
          )
          .bind(
            item.id,
            String(item.type),
            category,
            tier,
            craftScore,
            displayName,
            tagline,
            repo,
            vendor,
            sourceKind,
            JSON.stringify(tags),
            JSON.stringify(compat),
            JSON.stringify(item),
            nowMs
          )
      );
      stmts.push(db.prepare('DELETE FROM abilities_fts WHERE id = ?').bind(item.id));
      stmts.push(
        db
          .prepare(
            'INSERT INTO abilities_fts (id, display_name, tagline, plain_summary, tags, category, repo, vendor) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(
            item.id,
            displayName,
            tagline,
            plainSummary,
            tags.join(' '),
            category,
            repo,
            vendor
          )
      );
    }
    await execBatch(stmts);
  }

  // Phase 2: Prune stale IDs LAST on item boundaries (2 statements per ID kept together)
  const existingRes = await db.prepare('SELECT id FROM abilities_mirror').all();
  const staleIds = (existingRes?.results || [])
    .map((r) => r?.id)
    .filter((id) => typeof id === 'string' && !incomingIds.has(id));

  for (let i = 0; i < staleIds.length; i += DELETE_ITEM_CHUNK_SIZE) {
    const chunk = staleIds.slice(i, i + DELETE_ITEM_CHUNK_SIZE);
    const stmts = [];
    for (const staleId of chunk) {
      stmts.push(db.prepare('DELETE FROM abilities_fts WHERE id = ?').bind(staleId));
      stmts.push(db.prepare('DELETE FROM abilities_mirror WHERE id = ?').bind(staleId));
    }
    await execBatch(stmts);
  }

  return {
    ok: true,
    status: 200,
    syncedCount: validItems.length,
    prunedCount: staleIds.length,
    skippedInvalidIds,
    updatedAt: nowMs,
  };
}

/**
 * Searches `abilities_mirror` + `abilities_fts` using a two-phase query:
 * Phase 1 scans lightweight `(id, type, compat_json)` ordered by BM25/tier/craftScore,
 * applies lifecycle + platform filters, and slices `[offset, offset + limit)`.
 * Phase 2 fetches full `payload_json` ONLY for the final `<=50` matched IDs.
 */
export async function searchCatalogFts(
  db,
  {
    query = '',
    category = '',
    type = '',
    platform = '',
    limit = 10,
    offset = 0,
    lifecycleMap = null,
  } = {}
) {
  const safeLimit = Number.isInteger(limit) && limit >= 1 && limit <= 50 ? limit : 10;
  const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
  const cleanCategory = typeof category === 'string' ? category.trim().toLowerCase() : '';
  const rawType = typeof type === 'string' ? type.trim() : '';
  if (rawType && !COMPONENT_TYPES.includes(rawType)) {
    return {
      totalMatches: 0,
      returned: 0,
      items: [],
      source: 'd1-fts5',
    };
  }
  const cleanType = rawType;
  const cleanPlatform = typeof platform === 'string' ? platform.trim().toLowerCase() : '';
  const hasRawQuery = typeof query === 'string' && query.trim().length > 0;
  const ftsQuery = hasRawQuery ? sanitizeFtsQuery(query) : null;

  if (hasRawQuery && !ftsQuery) {
    return {
      totalMatches: 0,
      returned: 0,
      items: [],
      source: 'd1-fts5',
    };
  }

  const whereClauses = [];
  const binds = [];

  let sql;
  if (ftsQuery) {
    whereClauses.push('abilities_fts MATCH ?');
    binds.push(ftsQuery);
    if (cleanCategory) {
      whereClauses.push('LOWER(m.category) = ?');
      binds.push(cleanCategory);
    }
    if (cleanType) {
      whereClauses.push('m.type = ?');
      binds.push(cleanType);
    }
    sql = `SELECT m.id, m.type, m.compat_json, bm25(abilities_fts) AS rank FROM abilities_fts JOIN abilities_mirror m ON m.id = abilities_fts.id WHERE ${whereClauses.join(' AND ')} ORDER BY rank ASC, CASE WHEN m.tier = 'featured' THEN 0 ELSE 1 END ASC, m.craft_score DESC, m.display_name ASC`;
  } else {
    if (cleanCategory) {
      whereClauses.push('LOWER(m.category) = ?');
      binds.push(cleanCategory);
    }
    if (cleanType) {
      whereClauses.push('m.type = ?');
      binds.push(cleanType);
    }
    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    sql = `SELECT m.id, m.type, m.compat_json FROM abilities_mirror m ${whereSql} ORDER BY CASE WHEN m.tier = 'featured' THEN 0 ELSE 1 END ASC, m.craft_score DESC, m.display_name ASC`;
  }

  const res = await db.prepare(sql).bind(...binds).all();
  const matchedMeta = [];

  for (const row of res?.results || []) {
    if (!row?.id) continue;
    const lc = resolveAbilityLifecycle(row.id, null, lifecycleMap);
    if (SUPPRESSED_STATES.has(lc.state)) continue;
    if (cleanPlatform) {
      let compat = {};
      try {
        compat = row.compat_json ? JSON.parse(row.compat_json) : {};
      } catch {
        compat = {};
      }
      if (!isCompatibleWithPlatform({ type: row.type, audit: { harnessCompat: compat } }, cleanPlatform)) {
        continue;
      }
    }
    matchedMeta.push({ id: row.id, lc });
  }

  const pageSlice = matchedMeta.slice(safeOffset, safeOffset + safeLimit);
  if (pageSlice.length === 0) {
    return {
      totalMatches: matchedMeta.length,
      returned: 0,
      items: [],
      source: 'd1-fts5',
    };
  }

  // Phase 2: fetch full payload_json ONLY for the final sliced page IDs
  const pageIds = pageSlice.map((m) => m.id);
  const placeholders = pageIds.map(() => '?').join(', ');
  const payloadRes = await db
    .prepare(`SELECT id, payload_json FROM abilities_mirror WHERE id IN (${placeholders})`)
    .bind(...pageIds)
    .all();

  const payloadById = new Map();
  for (const row of payloadRes?.results || []) {
    if (!row?.id || !row?.payload_json) continue;
    try {
      payloadById.set(row.id, JSON.parse(row.payload_json));
    } catch {
      // Skip corrupt row payload
    }
  }

  const items = [];
  for (const { id, lc } of pageSlice) {
    const item = payloadById.get(id);
    if (!item) continue;
    if (lc.state === 'drift-hold') {
      items.push({
        ...item,
        lifecycle: {
          state: 'drift-hold',
          reason: lc.reason,
          effectiveAt: lc.effectiveAt,
          heldCommit: lc.heldCommit,
        },
      });
    } else {
      items.push(item);
    }
  }

  return {
    totalMatches: matchedMeta.length,
    returned: items.length,
    items,
    source: 'd1-fts5',
  };
}

/**
 * Fetches one ability JSON directly from `abilities_mirror` without parsing full `catalog.json`.
 */
export async function getAbilityFromMirror(db, id) {
  if (!db || typeof id !== 'string' || !SLUG_RE.test(id)) return null;
  const row = await db
    .prepare('SELECT payload_json FROM abilities_mirror WHERE id = ?')
    .bind(id)
    .first();
  if (!row?.payload_json) return null;
  try {
    return JSON.parse(row.payload_json);
  } catch {
    return null;
  }
}

/**
 * Aggregates category counts directly from `abilities_mirror` respecting runtime lifecycle suppression.
 */
export async function listCategoriesFromMirror(db, { type = null, lifecycleMap = null } = {}) {
  const hasType = Boolean(type && COMPONENT_TYPES.includes(type));
  const sql = hasType
    ? 'SELECT id, category FROM abilities_mirror WHERE type = ?'
    : 'SELECT id, category FROM abilities_mirror';
  const stmt = hasType ? db.prepare(sql).bind(type) : db.prepare(sql);
  const res = await stmt.all();

  const counts = new Map();
  let totalAbilities = 0;
  for (const row of res?.results || []) {
    const lc = resolveAbilityLifecycle(row.id, null, lifecycleMap);
    if (SUPPRESSED_STATES.has(lc.state)) continue;
    totalAbilities += 1;
    counts.set(row.category, (counts.get(row.category) ?? 0) + 1);
  }

  return {
    totalAbilities,
    typeFilter: hasType ? type : null,
    categories: [...counts.entries()]
      .map(([category, count]) => ({ category, count }))
      .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category)),
  };
}
