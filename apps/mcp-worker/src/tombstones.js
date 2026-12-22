import { buildLifecycleAdvice, resolveAbilityLifecycle } from './lifecycle.js';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const MAX_ALIAS_HOPS = 8;

const NOTICE_STYLE_CSS =
  'body{font-family:system-ui,-apple-system,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1.25rem;line-height:1.5}h1{font-size:1.35rem;margin:0 0 .5rem}code{padding:.1rem .35rem;border-radius:4px}a{color:inherit}';
export const NOTICE_HTML_CSP =
  "default-src 'none'; style-src 'sha256-BYjA6W1D4txcJZ8MLPWsvqKXaI7YSKhpNpuSiGHIn8A='; frame-ancestors 'none'";

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isMissingTableError(err, tableName) {
  const msg = String(err?.message || err || '').toLowerCase();
  return msg.includes('no such table') && msg.includes(String(tableName).toLowerCase());
}

/**
 * Resolves a dynamic slug alias (`slug:<id>`) via D1 `canonical_aliases`
 * with multi-hop cycle protection so thousands of redirects work without Pages `_redirects`.
 */
export async function resolveCanonicalAlias(db, abilityId) {
  if (!db || typeof abilityId !== 'string' || !SLUG_RE.test(abilityId)) return null;
  const seen = new Set([abilityId]);
  let cursor = abilityId;
  let resolved = null;

  for (let hop = 0; hop < MAX_ALIAS_HOPS; hop++) {
    let row;
    try {
      row = await db
        .prepare('SELECT canonical_id FROM canonical_aliases WHERE alias_key = ?')
        .bind(`slug:${cursor}`)
        .first();
    } catch (err) {
      if (isMissingTableError(err, 'canonical_aliases')) return null;
      throw err;
    }
    const target = typeof row?.canonical_id === 'string' ? row.canonical_id.trim() : '';
    if (!target || !SLUG_RE.test(target)) break;
    if (seen.has(target)) {
      // Stop on redirect cycles rather than looping or emitting self-redirects
      return null;
    }
    seen.add(target);
    resolved = target;
    cursor = target;
  }

  return resolved;
}

/**
 * Walks `supersededBy` links across BOTH `lifecycleMap` and D1 `canonical_aliases`
 * with multi-hop cycle protection. Returns the final target slug, or `null` if a
 * cycle or self-redirect is detected.
 */
async function resolveSupersededTarget(startId, initialTarget, { lifecycleMap, db }) {
  const seen = new Set([startId]);
  let cursor = initialTarget;
  let lastValid = null;

  for (let hop = 0; hop < MAX_ALIAS_HOPS; hop++) {
    if (!cursor || !SLUG_RE.test(cursor) || seen.has(cursor)) {
      return null;
    }
    seen.add(cursor);
    lastValid = cursor;

    const lcNext = lifecycleMap instanceof Map ? lifecycleMap.get(cursor) : null;
    if (lcNext?.state === 'tombstoned' && lcNext.supersededBy) {
      cursor = lcNext.supersededBy;
      continue;
    }
    if (db) {
      let row;
      try {
        row = await db
          .prepare('SELECT canonical_id FROM canonical_aliases WHERE alias_key = ?')
          .bind(`slug:${cursor}`)
          .first();
      } catch (err) {
        if (!isMissingTableError(err, 'canonical_aliases')) throw err;
        row = null;
      }
      const nextAlias = typeof row?.canonical_id === 'string' ? row.canonical_id.trim() : '';
      if (nextAlias) {
        cursor = nextAlias;
        continue;
      }
    }
    return lastValid;
  }

  return null;
}

/**
 * Renders a minimal, XSS-safe, `noindex` HTML status page for quarantined,
 * tombstoned, or removed ability pages (zero leaked upstream details on `removed`).
 */
export function renderLifecycleHtmlNotice({ id, state, reason = null, advice = null }) {
  const heading =
    state === 'quarantined'
      ? 'Paused for safety'
      : state === 'removed'
        ? 'Ability removed'
        : 'Ability no longer listed';
  const safeReason =
    state !== 'removed' && typeof reason === 'string' && reason.trim()
      ? `<p class="note">${escapeHtml(reason.trim())}</p>`
      : '';
  const safeAdvice = advice ? `<p class="note">${escapeHtml(advice)}</p>` : '';

  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="robots" content="noindex,nofollow">',
    `<title>${escapeHtml(heading)} — skilltome</title>`,
    `<style>${NOTICE_STYLE_CSS}</style>`,
    '</head>',
    '<body>',
    `<h1>${escapeHtml(heading)}</h1>`,
    `<p><code>${escapeHtml(id)}</code></p>`,
    safeReason,
    safeAdvice,
    '<p><a href="/">← Back to Skilltome</a></p>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

/**
 * Checks lifecycle state (`quarantined`, `tombstoned`, `removed`) AND dynamic D1
 * `canonical_aliases` redirects for `/ability/:id`, `/api/v1/abilities/:id.json`,
 * `/bundles/:id.:ext`, and `/s/:id`.
 * Returns `null` when normal active / drift-hold / 404 handling should continue.
 */
export async function resolveTombstoneOrRedirect({
  id,
  catalogItem = null,
  lifecycleMap = null,
  db = null,
  routeKind,
  ext = null,
  baseOrigin,
  acceptHeader = '',
}) {
  const cleanOrigin = String(baseOrigin || 'https://skilltome.xyz').replace(/\/+$/, '');
  const lc = resolveAbilityLifecycle(id, catalogItem, lifecycleMap);
  const advice = buildLifecycleAdvice(lc);
  const wantsHtml =
    routeKind === 'page' && /\btext\/html\b/i.test(String(acceptHeader || ''));

  const buildLocation = (targetId) => {
    const enc = encodeURIComponent(targetId);
    if (routeKind === 'api') return `${cleanOrigin}/api/v1/abilities/${enc}.json`;
    if (routeKind === 'bundle') return `${cleanOrigin}/bundles/${enc}.${ext}`;
    if (routeKind === 'short') return `${cleanOrigin}/s/${enc}`;
    return `${cleanOrigin}/ability/${enc}`;
  };

  if (lc.state === 'quarantined') {
    if (routeKind === 'bundle' || routeKind === 'short') {
      return {
        status: 410,
        contentType: routeKind === 'short' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
        body:
          routeKind === 'short'
            ? `${advice}\n`
            : { error: advice, status: 'quarantined', id, reason: lc.reason, effectiveAt: lc.effectiveAt },
        extraHeaders: { 'x-robots-tag': 'noindex' },
      };
    }
    return {
      status: 200,
      contentType: wantsHtml ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
      body: wantsHtml
        ? renderLifecycleHtmlNotice({ id, state: 'quarantined', reason: lc.reason, advice })
        : { status: 'quarantined', id, reason: lc.reason, effectiveAt: lc.effectiveAt, advice },
      extraHeaders: {
        'x-robots-tag': 'noindex',
        ...(wantsHtml ? { 'content-security-policy': NOTICE_HTML_CSP } : {}),
      },
    };
  }

  if (lc.state === 'removed') {
    if (routeKind === 'short') {
      return {
        status: 410,
        contentType: 'text/plain; charset=utf-8',
        body: `${advice}\n`,
        extraHeaders: { 'x-robots-tag': 'noindex' },
      };
    }
    return {
      status: 410,
      contentType: wantsHtml ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
      body: wantsHtml
        ? renderLifecycleHtmlNotice({ id, state: 'removed', reason: null, advice })
        : routeKind === 'bundle'
          ? { error: advice, status: 'removed', id, effectiveAt: lc.effectiveAt }
          : { status: 'removed', id, effectiveAt: lc.effectiveAt, advice },
      extraHeaders: {
        'x-robots-tag': 'noindex',
        ...(wantsHtml ? { 'content-security-policy': NOTICE_HTML_CSP } : {}),
      },
    };
  }

  if (lc.state === 'tombstoned') {
    if (lc.supersededBy) {
      const safeTarget = await resolveSupersededTarget(id, lc.supersededBy, { lifecycleMap, db });
      if (safeTarget && safeTarget !== id) {
        return {
          status: 301,
          redirectLocation: buildLocation(safeTarget),
          extraHeaders: { 'cache-control': 'public, max-age=60' },
        };
      }
    }
    if (routeKind === 'short') {
      return {
        status: 410,
        contentType: 'text/plain; charset=utf-8',
        body: `${advice}\n`,
        extraHeaders: { 'x-robots-tag': 'noindex' },
      };
    }
    return {
      status: 410,
      contentType: wantsHtml ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
      body: wantsHtml
        ? renderLifecycleHtmlNotice({ id, state: 'tombstoned', reason: lc.reason, advice })
        : routeKind === 'bundle'
          ? { error: advice, status: 'tombstoned', id, reason: lc.reason, effectiveAt: lc.effectiveAt }
          : { status: 'tombstoned', id, reason: lc.reason, effectiveAt: lc.effectiveAt, advice },
      extraHeaders: {
        'x-robots-tag': 'noindex',
        ...(wantsHtml ? { 'content-security-policy': NOTICE_HTML_CSP } : {}),
      },
    };
  }

  // Only consult dynamic alias table when no active catalog entry exists at this slug
  if (!catalogItem && db) {
    const aliasTarget = await resolveCanonicalAlias(db, id);
    if (aliasTarget && aliasTarget !== id) {
      return {
        status: 301,
        redirectLocation: buildLocation(aliasTarget),
        extraHeaders: { 'cache-control': 'public, max-age=60' },
      };
    }
  }

  return null;
}

/**
 * Lists paginated non-active lifecycle entries for `GET /api/v1/tombstones`.
 * Redacts `reason` and `supersededBy` on `removed` entries.
 */
export function listPublicTombstones(lifecycleMap, { limit = 50, offset = 0 } = {}) {
  const safeLimit = Number.isInteger(limit) && limit >= 1 && limit <= 200 ? limit : 50;
  const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
  const rows = [];
  if (lifecycleMap instanceof Map) {
    for (const [id, entry] of lifecycleMap.entries()) {
      if (entry.state === 'active' || entry.state === 'drift-hold') continue;
      const isRemoved = entry.state === 'removed';
      rows.push({
        id,
        state: entry.state,
        reason: isRemoved ? null : entry.reason,
        effectiveAt: entry.effectiveAt,
        supersededBy: entry.state === 'tombstoned' ? entry.supersededBy : null,
        advice: buildLifecycleAdvice(entry),
      });
    }
  }
  rows.sort((a, b) => (b.effectiveAt ?? 0) - (a.effectiveAt ?? 0) || a.id.localeCompare(b.id));
  const items = rows.slice(safeOffset, safeOffset + safeLimit);
  return {
    total: rows.length,
    limit: safeLimit,
    offset: safeOffset,
    items,
  };
}
