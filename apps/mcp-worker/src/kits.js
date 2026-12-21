import { STARTER_KITS, getStarterKitBySlug, resolveStarterKit } from '@skilltome/schema';

const MAX_KIT_ITEMS = 100;
const MAX_MERGE_ITEMS = 50;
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

function resolveCatalogItems(abilityIds, catalog) {
  const byId = new Map((catalog?.items || []).map((item) => [item.id, item]));
  const items = [];
  for (const id of abilityIds) {
    const found = byId.get(id);
    if (found) items.push(found);
  }
  return items;
}

/**
 * Ensures the authenticated user has a cloud Kit row in D1.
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
          'INSERT INTO kits (id, user_id, slug, name, is_public, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)'
        )
        .bind(id, user.id, slug, 'My Kit', nowMs, nowMs)
        .run();
      return {
        id,
        user_id: user.id,
        slug,
        name: 'My Kit',
        is_public: 1,
        created_at: nowMs,
        updated_at: nowMs,
      };
    } catch {
      // Retry on rare slug collision or concurrent insert
      const raced = await db
        .prepare('SELECT id, user_id, slug, name, is_public, created_at, updated_at FROM kits WHERE user_id = ?')
        .bind(user.id)
        .first();
      if (raced) return raced;
    }
  }
  throw new Error('Could not create user kit');
}

function formatKitResponse(kitRow, abilityIds, catalog, publicBaseUrl, ownerName = null) {
  const base = String(publicBaseUrl || 'https://skilltome.xyz').replace(/\/+$/, '');
  return {
    id: kitRow.id,
    slug: kitRow.slug,
    name: kitRow.name,
    isPublic: Boolean(kitRow.is_public),
    ...(ownerName ? { ownerName } : {}),
    shareUrl: `${base}/kit?id=${encodeURIComponent(kitRow.slug)}`,
    abilityIds,
    items: resolveCatalogItems(abilityIds, catalog),
    updatedAt: kitRow.updated_at,
  };
}

export async function getUserKit(db, user, catalog, publicBaseUrl) {
  const kit = await ensureUserKit(db, user);
  const { results } = await db
    .prepare('SELECT ability_id FROM kit_items WHERE kit_id = ? ORDER BY added_at ASC')
    .bind(kit.id)
    .all();
  const abilityIds = (results || []).map((r) => r.ability_id);
  return formatKitResponse(kit, abilityIds, catalog, publicBaseUrl);
}

export function listStarterKits(catalog, publicBaseUrl = 'https://skilltome.xyz') {
  return STARTER_KITS.map((kitDef) => resolveStarterKit(kitDef, catalog, publicBaseUrl));
}

export async function getPublicKitBySlug(db, slug, catalog, publicBaseUrl) {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  if (!/^[a-z0-9-]{4,32}$/.test(cleanSlug)) return null;

  const starter = getStarterKitBySlug(cleanSlug);
  if (starter) {
    return resolveStarterKit(starter, catalog, publicBaseUrl);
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
  return formatKitResponse(kit, abilityIds, catalog, publicBaseUrl, kit.owner_name || 'Skilltome user');
}

export async function addKitItem(db, user, abilityId, catalog, publicBaseUrl, nowMs = Date.now()) {
  const knownIds = new Set((catalog?.items || []).map((i) => i.id));
  const id = String(abilityId || '').trim();
  if (!knownIds.has(id)) {
    return { ok: false, status: 400, error: `Unknown abilityId "${id}"` };
  }

  const kit = await ensureUserKit(db, user, nowMs);
  const { results } = await db
    .prepare('SELECT ability_id FROM kit_items WHERE kit_id = ?')
    .bind(kit.id)
    .all();
  const existingIds = new Set((results || []).map((r) => r.ability_id));
  if (!existingIds.has(id) && existingIds.size >= MAX_KIT_ITEMS) {
    return { ok: false, status: 400, error: `Kit limit reached (max ${MAX_KIT_ITEMS} abilities)` };
  }

  await db
    .prepare('INSERT OR IGNORE INTO kit_items (kit_id, ability_id, added_at) VALUES (?, ?, ?)')
    .bind(kit.id, id, nowMs)
    .run();
  await db
    .prepare('UPDATE kits SET updated_at = ? WHERE id = ?')
    .bind(nowMs, kit.id)
    .run();

  return { ok: true, status: 200, kit: await getUserKit(db, user, catalog, publicBaseUrl) };
}

export async function removeKitItem(db, user, abilityId, catalog, publicBaseUrl, nowMs = Date.now()) {
  const id = String(abilityId || '').trim();
  const kit = await ensureUserKit(db, user, nowMs);
  await db
    .prepare('DELETE FROM kit_items WHERE kit_id = ? AND ability_id = ?')
    .bind(kit.id, id)
    .run();
  await db
    .prepare('UPDATE kits SET updated_at = ? WHERE id = ?')
    .bind(nowMs, kit.id)
    .run();

  return { ok: true, status: 200, kit: await getUserKit(db, user, catalog, publicBaseUrl) };
}

export async function mergeKitItems(db, user, rawIds, catalog, publicBaseUrl, nowMs = Date.now()) {
  if (!Array.isArray(rawIds)) {
    return { ok: false, status: 400, error: 'abilityIds must be an array' };
  }
  const knownIds = new Set((catalog?.items || []).map((i) => i.id));
  const kit = await ensureUserKit(db, user, nowMs);
  const { results } = await db
    .prepare('SELECT ability_id FROM kit_items WHERE kit_id = ?')
    .bind(kit.id)
    .all();
  const currentSet = new Set((results || []).map((r) => r.ability_id));
  const uniqueIncoming = Array.from(
    new Set(rawIds.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean))
  )
    .filter((id) => knownIds.has(id) && !currentSet.has(id))
    .slice(0, MAX_MERGE_ITEMS);

  const remaining = Math.max(0, MAX_KIT_ITEMS - currentSet.size);
  const toInsert = uniqueIncoming.slice(0, remaining);
  if (toInsert.length > 0) {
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
  }

  return {
    ok: true,
    status: 200,
    added: toInsert.length,
    kit: await getUserKit(db, user, catalog, publicBaseUrl),
  };
}

export async function updateKitSettings(db, user, body, catalog, publicBaseUrl, nowMs = Date.now()) {
  const kit = await ensureUserKit(db, user, nowMs);
  let nextName = kit.name;
  let nextPublic = kit.is_public;

  if (body?.name !== undefined) {
    const trimmed = String(body.name || '').trim();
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

  return { ok: true, status: 200, kit: await getUserKit(db, user, catalog, publicBaseUrl) };
}
