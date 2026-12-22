import { STARTER_KITS, getStarterKitBySlug, resolveStarterKit } from '@skilltome/schema';
import {
  SUPPRESSED_STATES,
  buildLifecycleAdvice,
  filterActiveCatalog,
  resolveAbilityLifecycle,
} from './lifecycle.js';

const MAX_KIT_ITEMS = 100;
const MAX_MERGE_ITEMS = 50;
const MAX_RAW_MERGE_INPUT = 200;
const SLUG_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

function randomSlug(length = 8) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += SLUG_ALPHABET[bytes[i] % SLUG_ALPHABET.length];
  }
  return out;
}

function resolveKitEntries(abilityIds, catalog, lifecycleMap = null) {
  const byId = new Map((catalog?.items || []).map((item) => [item.id, item]));
  const items = [];
  const itemStatuses = [];

  for (const id of abilityIds) {
    const found = byId.get(id) ?? null;
    const rawEntry = resolveAbilityLifecycle(id, found, lifecycleMap);
    const entry =
      !found && rawEntry.state === 'active'
        ? {
            abilityId: id,
            state: 'tombstoned',
            reason: null,
            effectiveAt: null,
            supersededBy: null,
            heldCommit: null,
            updatedAt: null,
          }
        : rawEntry;
    const advice = buildLifecycleAdvice(entry);
    const isRemoved = entry.state === 'removed';
    const isTombstoned = entry.state === 'tombstoned';
    const isDriftHold = entry.state === 'drift-hold';

    itemStatuses.push({
      id,
      status: entry.state,
      reason: isRemoved ? null : entry.reason,
      effectiveAt: entry.effectiveAt,
      supersededBy: isTombstoned ? entry.supersededBy : null,
      ...(isDriftHold && entry.heldCommit ? { heldCommit: entry.heldCommit } : {}),
      advice,
    });

    if (entry.state === 'active' && found) {
      items.push({ ...found, lifecycleStatus: 'active' });
    } else if (entry.state === 'drift-hold' && found) {
      items.push({
        ...found,
        lifecycleStatus: 'drift-hold',
        lifecycle: {
          status: 'drift-hold',
          reason: entry.reason,
          effectiveAt: entry.effectiveAt,
          heldCommit: entry.heldCommit,
          advice,
        },
      });
    } else {
      items.push({
        id,
        type: isRemoved ? 'skill' : (found?.type ?? 'skill'),
        unavailable: true,
        lifecycleStatus: entry.state,
        storefront: {
          displayName: isRemoved ? 'Removed item' : (found?.storefront?.displayName ?? id),
          category: isRemoved
            ? 'removed'
            : (found?.storefront?.category ?? (entry.state === 'quarantined' ? 'safety' : 'archived')),
          tagline: advice || 'This saved ability is currently unavailable.',
        },
        lifecycle: {
          status: entry.state,
          reason: isRemoved ? null : entry.reason,
          effectiveAt: entry.effectiveAt,
          supersededBy: isTombstoned ? entry.supersededBy : null,
          advice,
        },
      });
    }
  }

  return { items, itemStatuses };
}

/**
 * Ensures the authenticated user has a cloud Kit row in D1.
 * New Kits default to PRIVATE (is_public = 0) per Privacy-by-Default (GDPR Art. 25(2)).
 */
export async function ensureUserKit(db, user, nowMs = Date.now()) {
  const existing = await db
    .prepare('SELECT id, user_id, slug, name, is_public, created_at, updated_at FROM kits WHERE user_id = ?')
    .bind(user.id)
    .first();
  if (existing) return existing;

  for (let attempt = 0; attempt < 5; attempt++) {
    const id = crypto.randomUUID();
    const slug = randomSlug(8);
    try {
      await db
        .prepare(
          'INSERT INTO kits (id, user_id, slug, name, is_public, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)'
        )
        .bind(id, user.id, slug, 'My Kit', nowMs, nowMs)
        .run();
      return {
        id,
        user_id: user.id,
        slug,
        name: 'My Kit',
        is_public: 0,
        created_at: nowMs,
        updated_at: nowMs,
      };
    } catch {
      const raced = await db
        .prepare('SELECT id, user_id, slug, name, is_public, created_at, updated_at FROM kits WHERE user_id = ?')
        .bind(user.id)
        .first();
      if (raced) return raced;
    }
  }
  throw new Error('Could not create user kit');
}

function formatKitResponse(
  kitRow,
  abilityIds,
  catalog,
  publicBaseUrl,
  ownerName = null,
  lifecycleMap = null
) {
  const base = String(publicBaseUrl || 'https://skilltome.xyz').replace(/\/+$/, '');
  const { items, itemStatuses } = resolveKitEntries(abilityIds, catalog, lifecycleMap);
  return {
    id: kitRow.id,
    slug: kitRow.slug,
    name: kitRow.name,
    isPublic: Boolean(kitRow.is_public),
    ...(ownerName ? { ownerName } : {}),
    shareUrl: kitRow.slug ? `${base}/kit?id=${encodeURIComponent(kitRow.slug)}` : null,
    abilityIds,
    items,
    itemStatuses,
    updatedAt: kitRow.updated_at,
  };
}

/**
 * Read-only lookup for the user's Kit; avoids writing a row on GET when none exists yet.
 */
export async function getUserKit(db, user, catalog, publicBaseUrl, lifecycleMap = null) {
  const kit = await db
    .prepare('SELECT id, user_id, slug, name, is_public, created_at, updated_at FROM kits WHERE user_id = ?')
    .bind(user.id)
    .first();
  if (!kit) {
    return {
      id: null,
      slug: null,
      name: 'My Kit',
      isPublic: false,
      shareUrl: null,
      abilityIds: [],
      items: [],
      itemStatuses: [],
      updatedAt: null,
    };
  }
  const { results } = await db
    .prepare('SELECT ability_id FROM kit_items WHERE kit_id = ? ORDER BY added_at ASC')
    .bind(kit.id)
    .all();
  const abilityIds = (results || []).map((r) => r.ability_id);
  return formatKitResponse(kit, abilityIds, catalog, publicBaseUrl, null, lifecycleMap);
}

export function listStarterKits(catalog, publicBaseUrl = 'https://skilltome.xyz', lifecycleMap = null) {
  const activeCatalog = filterActiveCatalog(catalog, lifecycleMap);
  return STARTER_KITS.map((kitDef) => resolveStarterKit(kitDef, activeCatalog, publicBaseUrl));
}

export async function getPublicKitBySlug(db, slug, catalog, publicBaseUrl, lifecycleMap = null) {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  if (!/^[a-z0-9-]{4,32}$/.test(cleanSlug)) return null;

  const starter = getStarterKitBySlug(cleanSlug);
  if (starter) {
    return resolveStarterKit(starter, filterActiveCatalog(catalog, lifecycleMap), publicBaseUrl);
  }
  if (!db) return null;

  const kit = await db
    .prepare(
      'SELECT k.id, k.user_id, k.slug, k.name, k.is_public, k.created_at, k.updated_at, u.name AS owner_name FROM kits k LEFT JOIN user u ON u.id = k.user_id WHERE k.slug = ? AND k.is_public = 1'
    )
    .bind(cleanSlug)
    .first();
  if (!kit) return null;

  const { results } = await db
    .prepare('SELECT ability_id FROM kit_items WHERE kit_id = ? ORDER BY added_at ASC')
    .bind(kit.id)
    .all();
  const abilityIds = (results || []).map((r) => r.ability_id);
  return formatKitResponse(
    kit,
    abilityIds,
    catalog,
    publicBaseUrl,
    kit.owner_name || 'Skilltome user',
    lifecycleMap
  );
}

export async function addKitItem(
  db,
  user,
  abilityId,
  catalog,
  publicBaseUrl,
  nowMs = Date.now(),
  lifecycleMap = null
) {
  const byId = new Map((catalog?.items || []).map((i) => [i.id, i]));
  const id = typeof abilityId === 'string' ? abilityId.trim() : '';
  const item = byId.get(id) ?? null;
  const lifecycle = resolveAbilityLifecycle(id, item, lifecycleMap);
  if (SUPPRESSED_STATES.has(lifecycle.state)) {
    const advice = buildLifecycleAdvice(lifecycle) || `Ability "${id}" is currently unavailable.`;
    return { ok: false, status: 410, error: advice };
  }
  if (!item) {
    return { ok: false, status: 400, error: `Unknown abilityId "${id}"` };
  }

  const kit = await ensureUserKit(db, user, nowMs);
  const { results } = await db
    .prepare('SELECT ability_id FROM kit_items WHERE kit_id = ? ORDER BY added_at ASC')
    .bind(kit.id)
    .all();
  const orderedIds = (results || []).map((r) => r.ability_id);
  const existingSet = new Set(orderedIds);
  if (existingSet.has(id)) {
    return {
      ok: true,
      status: 200,
      kit: formatKitResponse(kit, orderedIds, catalog, publicBaseUrl, null, lifecycleMap),
    };
  }
  if (existingSet.size >= MAX_KIT_ITEMS) {
    return { ok: false, status: 400, error: `Kit limit reached (max ${MAX_KIT_ITEMS} abilities)` };
  }

  const stmts = [
    db
      .prepare('INSERT OR IGNORE INTO kit_items (kit_id, ability_id, added_at) VALUES (?, ?, ?)')
      .bind(kit.id, id, nowMs),
    db.prepare('UPDATE kits SET updated_at = ? WHERE id = ?').bind(nowMs, kit.id),
  ];
  if (typeof db.batch === 'function') {
    await db.batch(stmts);
  } else {
    for (const s of stmts) await s.run();
  }

  orderedIds.push(id);
  return {
    ok: true,
    status: 200,
    kit: formatKitResponse(
      { ...kit, updated_at: nowMs },
      orderedIds,
      catalog,
      publicBaseUrl,
      null,
      lifecycleMap
    ),
  };
}

export async function removeKitItem(
  db,
  user,
  abilityId,
  catalog,
  publicBaseUrl,
  nowMs = Date.now(),
  lifecycleMap = null
) {
  const id = typeof abilityId === 'string' ? abilityId.trim() : '';
  const kit = await ensureUserKit(db, user, nowMs);
  const { results } = await db
    .prepare('SELECT ability_id FROM kit_items WHERE kit_id = ? ORDER BY added_at ASC')
    .bind(kit.id)
    .all();
  const orderedIds = (results || []).map((r) => r.ability_id);
  const nextIds = orderedIds.filter((x) => x !== id);
  if (nextIds.length === orderedIds.length) {
    return {
      ok: true,
      status: 200,
      kit: formatKitResponse(kit, orderedIds, catalog, publicBaseUrl, null, lifecycleMap),
    };
  }

  const stmts = [
    db.prepare('DELETE FROM kit_items WHERE kit_id = ? AND ability_id = ?').bind(kit.id, id),
    db.prepare('UPDATE kits SET updated_at = ? WHERE id = ?').bind(nowMs, kit.id),
  ];
  if (typeof db.batch === 'function') {
    await db.batch(stmts);
  } else {
    for (const s of stmts) await s.run();
  }

  return {
    ok: true,
    status: 200,
    kit: formatKitResponse(
      { ...kit, updated_at: nowMs },
      nextIds,
      catalog,
      publicBaseUrl,
      null,
      lifecycleMap
    ),
  };
}

export async function mergeKitItems(
  db,
  user,
  rawIds,
  catalog,
  publicBaseUrl,
  nowMs = Date.now(),
  lifecycleMap = null
) {
  if (!Array.isArray(rawIds)) {
    return { ok: false, status: 400, error: 'abilityIds must be an array' };
  }
  if (rawIds.length > MAX_RAW_MERGE_INPUT) {
    return { ok: false, status: 400, error: `Too many abilityIds in merge request (max ${MAX_RAW_MERGE_INPUT})` };
  }
  const activeCatalog = filterActiveCatalog(catalog, lifecycleMap);
  const knownIds = new Set((activeCatalog?.items || []).map((i) => i.id));
  const kit = await ensureUserKit(db, user, nowMs);
  const { results } = await db
    .prepare('SELECT ability_id FROM kit_items WHERE kit_id = ? ORDER BY added_at ASC')
    .bind(kit.id)
    .all();
  const orderedIds = (results || []).map((r) => r.ability_id);
  const currentSet = new Set(orderedIds);
  const uniqueIncoming = Array.from(
    new Set(rawIds.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean))
  )
    .filter((id) => knownIds.has(id) && !currentSet.has(id))
    .slice(0, MAX_MERGE_ITEMS);

  const remaining = Math.max(0, MAX_KIT_ITEMS - currentSet.size);
  const toInsert = uniqueIncoming.slice(0, remaining);
  let nextUpdatedAt = kit.updated_at;
  if (toInsert.length > 0) {
    nextUpdatedAt = nowMs;
    const stmts = toInsert.map((id, idx) =>
      db
        .prepare('INSERT OR IGNORE INTO kit_items (kit_id, ability_id, added_at) VALUES (?, ?, ?)')
        .bind(kit.id, id, nowMs + idx)
    );
    stmts.push(
      db.prepare('UPDATE kits SET updated_at = ? WHERE id = ?').bind(nowMs, kit.id)
    );
    if (typeof db.batch === 'function') {
      await db.batch(stmts);
    } else {
      for (const s of stmts) await s.run();
    }
    orderedIds.push(...toInsert);
  }

  return {
    ok: true,
    status: 200,
    added: toInsert.length,
    kit: formatKitResponse(
      { ...kit, updated_at: nextUpdatedAt },
      orderedIds,
      catalog,
      publicBaseUrl,
      null,
      lifecycleMap
    ),
  };
}

export async function updateKitSettings(
  db,
  user,
  body,
  catalog,
  publicBaseUrl,
  nowMs = Date.now(),
  lifecycleMap = null
) {
  const kit = await ensureUserKit(db, user, nowMs);
  let nextName = kit.name;
  let nextPublic = kit.is_public;

  if (body?.name !== undefined) {
    if (typeof body.name !== 'string') {
      return { ok: false, status: 400, error: 'Kit name must be a string' };
    }
    const trimmed = body.name.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (trimmed.length < 2 || trimmed.length > 48) {
      return { ok: false, status: 400, error: 'Kit name must be 2-48 characters' };
    }
    nextName = trimmed;
  }
  if (body?.isPublic !== undefined) {
    if (typeof body.isPublic !== 'boolean') {
      return { ok: false, status: 400, error: 'isPublic must be a boolean' };
    }
    nextPublic = body.isPublic ? 1 : 0;
  }

  await db
    .prepare('UPDATE kits SET name = ?, is_public = ?, updated_at = ? WHERE id = ?')
    .bind(nextName, nextPublic, nowMs, kit.id)
    .run();

  const { results } = await db
    .prepare('SELECT ability_id FROM kit_items WHERE kit_id = ? ORDER BY added_at ASC')
    .bind(kit.id)
    .all();
  const abilityIds = (results || []).map((r) => r.ability_id);

  return {
    ok: true,
    status: 200,
    kit: formatKitResponse(
      { ...kit, name: nextName, is_public: nextPublic, updated_at: nowMs },
      abilityIds,
      catalog,
      publicBaseUrl,
      null,
      lifecycleMap
    ),
  };
}
