export const ALLOWED_EVENT_TYPES = Object.freeze([
  'view',
  'download',
  'kit_add',
  'cli_add',
  'mcp_inspect',
]);

export const ALLOWED_PLATFORMS = Object.freeze([
  'web',
  'claude',
  'claude-code',
  'codex',
  'cursor',
  'opencode',
  'gemini',
  'gemini-cli',
  'copilot-cli',
  'grokbot',
  'antigravity',
  'claude-desktop',
  'claude-web',
  'chatgpt',
  'gemini-web',
  'mcp',
  'cli',
  'unknown',
]);

const ABILITY_ID_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Formats a Date (or timestamp ms) as UTC YYYY-MM-DD.
 * @param {Date | number} [now]
 */
export function formatUtcDay(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  return date.toISOString().slice(0, 10);
}

/**
 * Lightweight in-memory fixed-window rate limiter.
 * Never persists keys or identifiers to any database.
 * @param {{ windowMs?: number, maxRequests?: number, now?: () => number }} [config]
 */
export function createRateLimiter(config = {}) {
  const windowMs = config.windowMs ?? 60_000;
  const maxRequests = config.maxRequests ?? 60;
  const nowFn = config.now ?? (() => Date.now());
  const buckets = new Map();

  return {
    check(bucketKey = 'global') {
      const now = nowFn();
      const current = buckets.get(bucketKey);
      if (!current || now >= current.resetAt) {
        const next = { count: 1, resetAt: now + windowMs };
        buckets.set(bucketKey, next);
        return { allowed: true, remaining: Math.max(0, maxRequests - 1), resetAt: next.resetAt };
      }
      if (current.count >= maxRequests) {
        return { allowed: false, remaining: 0, resetAt: current.resetAt };
      }
      current.count += 1;
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - current.count),
        resetAt: current.resetAt,
      };
    },
    reset() {
      buckets.clear();
    },
  };
}

/**
 * In-memory D1 mock adapter supporting Skilltome's telemetry SQL statements
 * for deterministic unit and integration testing without a live Cloudflare D1 binding.
 */
export function createMemoryD1() {
  /** @type {Array<{ id: number, ability_id: string, event_type: string, platform: string, day: string }>} */
  const events = [];
  /** @type {Map<string, { day: string, ability_id: string, event_type: string, platform: string, count: number }>} */
  const daily = new Map();
  /** @type {Map<string, { id: string, name: string, email: string, image: string | null }>} */
  const users = new Map();
  /** @type {Map<string, { id: string, user_id: string, slug: string, name: string, is_public: number, created_at: number, updated_at: number }>} */
  const kits = new Map();
  /** @type {Map<string, { kit_id: string, ability_id: string, added_at: number }>} */
  const kitItems = new Map();
  /** @type {Map<string, any>} */
  const mcpTokens = new Map();
  /** @type {Map<string, any>} */
  const submissions = new Map();

  function makeStatement(sql, boundParams = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    return {
      bind(...params) {
        return makeStatement(sql, params);
      },
      async run() {
        if (normalized.startsWith('INSERT INTO telemetry_events')) {
          const [ability_id, event_type, platform, day] = boundParams;
          events.push({ id: events.length + 1, ability_id, event_type, platform, day });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('INSERT INTO telemetry_daily')) {
          const [day, ability_id, event_type, platform] = boundParams;
          const key = `${day}|${ability_id}|${event_type}|${platform}`;
          const existing = daily.get(key);
          if (existing) existing.count += 1;
          else daily.set(key, { day, ability_id, event_type, platform, count: 1 });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('INSERT INTO kits')) {
          const [id, user_id, slug, name, created_at, updated_at] = boundParams;
          if ([...kits.values()].some((k) => k.slug === slug || k.user_id === user_id)) {
            throw new Error('UNIQUE constraint failed');
          }
          kits.set(id, { id, user_id, slug, name, is_public: 1, created_at, updated_at });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('UPDATE kits SET updated_at = ? WHERE id = ?')) {
          const [updated_at, id] = boundParams;
          const k = kits.get(id);
          if (k) k.updated_at = updated_at;
          return { success: true, meta: { changes: k ? 1 : 0 } };
        }
        if (normalized.startsWith('UPDATE kits SET name = ?, is_public = ?, updated_at = ? WHERE id = ?')) {
          const [name, is_public, updated_at, id] = boundParams;
          const k = kits.get(id);
          if (k) {
            k.name = name;
            k.is_public = is_public;
            k.updated_at = updated_at;
          }
          return { success: true, meta: { changes: k ? 1 : 0 } };
        }
        if (normalized.startsWith('INSERT OR IGNORE INTO kit_items')) {
          const [kit_id, ability_id, added_at] = boundParams;
          const key = `${kit_id}|${ability_id}`;
          if (!kitItems.has(key)) {
            kitItems.set(key, { kit_id, ability_id, added_at });
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
        }
        if (normalized.startsWith('DELETE FROM kit_items WHERE kit_id = ? AND ability_id = ?')) {
          const [kit_id, ability_id] = boundParams;
          const deleted = kitItems.delete(`${kit_id}|${ability_id}`);
          return { success: true, meta: { changes: deleted ? 1 : 0 } };
        }
        if (normalized.startsWith('INSERT INTO mcp_tokens')) {
          const [id, user_id, name, token_prefix, token_hash, created_at] = boundParams;
          mcpTokens.set(id, {
            id,
            user_id,
            name,
            token_prefix,
            token_hash,
            last_used_at: null,
            revoked_at: null,
            created_at,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?')) {
          const [last_used_at, id] = boundParams;
          const tok = mcpTokens.get(id);
          if (tok) tok.last_used_at = last_used_at;
          return { success: true, meta: { changes: tok ? 1 : 0 } };
        }
        if (normalized.startsWith('UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')) {
          const [revoked_at, id, user_id] = boundParams;
          const tok = mcpTokens.get(id);
          if (tok && tok.user_id === user_id && tok.revoked_at === null) {
            tok.revoked_at = revoked_at;
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
        }
        if (normalized.startsWith('INSERT INTO submissions')) {
          const [
            id, user_id, ability_id, repo, path, commit_sha, component_type, category,
            license, display_name, tagline, highlights_json, manifest_json, status,
            github_issue_url, notes, created_at, updated_at,
          ] = boundParams;
          submissions.set(id, {
            id, user_id, ability_id, repo, path, commit_sha, component_type, category,
            license, display_name, tagline, highlights_json, manifest_json, status,
            github_issue_url, notes, created_at, updated_at,
          });
          return { success: true, meta: { changes: 1 } };
        }
        throw new Error(`Unsupported D1 run statement in memory adapter: ${normalized}`);
      },
      async all() {
        if (normalized.startsWith('SELECT ability_id, SUM(count) AS total FROM telemetry_daily')) {
          const hasEventTypeFilter = normalized.includes('AND event_type = ?');
          const cutoffDay = boundParams[0];
          const eventTypeFilter = hasEventTypeFilter ? boundParams[1] : null;
          const limit = Number(hasEventTypeFilter ? boundParams[2] : boundParams[1]);
          const totals = new Map();
          for (const row of daily.values()) {
            if (row.day < cutoffDay) continue;
            if (eventTypeFilter && row.event_type !== eventTypeFilter) continue;
            totals.set(row.ability_id, (totals.get(row.ability_id) ?? 0) + row.count);
          }
          const results = [...totals.entries()]
            .map(([ability_id, total]) => ({ ability_id, total }))
            .sort((a, b) => b.total - a.total || a.ability_id.localeCompare(b.ability_id))
            .slice(0, limit);
          return { success: true, results };
        }
        if (normalized.includes('FROM kits WHERE user_id = ?')) {
          const [user_id] = boundParams;
          const results = [...kits.values()].filter((k) => k.user_id === user_id);
          return { success: true, results };
        }
        if (normalized.includes('FROM kits k LEFT JOIN user u')) {
          const [slug] = boundParams;
          const results = [...kits.values()]
            .filter((k) => k.slug === slug && k.is_public === 1)
            .map((k) => ({ ...k, owner_name: users.get(k.user_id)?.name ?? null }));
          return { success: true, results };
        }
        if (normalized.startsWith('SELECT ability_id FROM kit_items WHERE kit_id = ?')) {
          const [kit_id] = boundParams;
          const results = [...kitItems.values()]
            .filter((i) => i.kit_id === kit_id)
            .sort((a, b) => a.added_at - b.added_at)
            .map((i) => ({ ability_id: i.ability_id }));
          return { success: true, results };
        }
        if (normalized.startsWith('SELECT t.id AS token_id, u.id, u.name, u.email, u.image FROM mcp_tokens t JOIN user u')) {
          const [token_hash] = boundParams;
          const tok = [...mcpTokens.values()].find(
            (t) => t.token_hash === token_hash && t.revoked_at === null
          );
          if (!tok) return { success: true, results: [] };
          const u = users.get(tok.user_id);
          if (!u) return { success: true, results: [] };
          return {
            success: true,
            results: [{ token_id: tok.id, id: u.id, name: u.name, email: u.email, image: u.image }],
          };
        }
        if (normalized.startsWith('SELECT id FROM mcp_tokens WHERE user_id = ? AND revoked_at IS NULL')) {
          const [user_id] = boundParams;
          const results = [...mcpTokens.values()]
            .filter((t) => t.user_id === user_id && t.revoked_at === null)
            .map((t) => ({ id: t.id }));
          return { success: true, results };
        }
        if (normalized.startsWith('SELECT id, name, token_prefix, last_used_at, created_at FROM mcp_tokens WHERE user_id = ?')) {
          const [user_id] = boundParams;
          const results = [...mcpTokens.values()]
            .filter((t) => t.user_id === user_id && t.revoked_at === null)
            .sort((a, b) => b.created_at - a.created_at);
          return { success: true, results };
        }
        if (normalized.includes('FROM submissions WHERE user_id = ?')) {
          const [user_id] = boundParams;
          const results = [...submissions.values()]
            .filter((s) => s.user_id === user_id)
            .sort((a, b) => b.created_at - a.created_at)
            .slice(0, 30);
          return { success: true, results };
        }
        if (normalized.startsWith('SELECT id FROM submissions WHERE ability_id = ?')) {
          const [ability_id, repoLower, subPath] = boundParams;
          const results = [...submissions.values()]
            .filter((s) => s.ability_id === ability_id || (s.repo.toLowerCase() === repoLower && s.path === subPath))
            .slice(0, 1)
            .map((s) => ({ id: s.id }));
          return { success: true, results };
        }
        throw new Error(`Unsupported D1 all statement in memory adapter: ${normalized}`);
      },
      async first() {
        const { results } = await this.all();
        return results[0] ?? null;
      },
    };
  }

  return {
    events,
    daily,
    users,
    kits,
    kitItems,
    mcpTokens,
    submissions,
    prepare(sql) {
      return makeStatement(sql);
    },
    async batch(statements) {
      const out = [];
      for (const stmt of statements) {
        out.push(await stmt.run());
      }
      return out;
    },
  };
}

/**
 * Checks whether the request explicitly opts out of telemetry via header
 * (`X-Skilltome-Do-Not-Track: 1|true` or standard `DNT: 1`).
 * @param {Request} request
 */
export function hasOptOutHeader(request) {
  const headerVal = request.headers.get('x-skilltome-do-not-track');
  if (headerVal) {
    const norm = headerVal.trim().toLowerCase();
    if (norm === '1' || norm === 'true') return true;
  }
  const dnt = request.headers.get('dnt');
  if (dnt && dnt.trim() === '1') return true;
  return false;
}

/**
 * Validates and strips a raw telemetry event payload to the strict non-PII allowlist.
 * @param {unknown} payload
 * @param {{ knownAbilityIds?: Set<string> | null, now?: () => number }} [options]
 */
export function sanitizeTelemetryPayload(payload, options = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, error: 'Body must be a JSON object' };
  }

  if (payload.optOut === true) {
    return { valid: true, optOut: true };
  }

  const { abilityId, eventType, platform = 'unknown' } = payload;

  if (typeof abilityId !== 'string' || !ABILITY_ID_RE.test(abilityId)) {
    return { valid: false, error: 'abilityId must be a valid lowercase kebab-case slug' };
  }
  if (options.knownAbilityIds && !options.knownAbilityIds.has(abilityId)) {
    return { valid: false, error: `Unknown abilityId "${abilityId}"` };
  }
  if (typeof eventType !== 'string' || !ALLOWED_EVENT_TYPES.includes(eventType)) {
    return {
      valid: false,
      error: `eventType must be one of: ${ALLOWED_EVENT_TYPES.join(', ')}`,
    };
  }
  if (typeof platform !== 'string' || !ALLOWED_PLATFORMS.includes(platform)) {
    return {
      valid: false,
      error: `platform must be one of: ${ALLOWED_PLATFORMS.join(', ')}`,
    };
  }

  // Always derive day server-side so clients cannot poison trending rollups with future dates.
  const resolvedDay = formatUtcDay(options.now ? options.now() : Date.now());

  // Strictly allowlisted object — all extra/PII fields are discarded.
  return {
    valid: true,
    optOut: false,
    record: {
      abilityId,
      eventType,
      platform,
      day: resolvedDay,
    },
  };
}

/**
 * Handles POST /api/v1/telemetry/event.
 * Enforces opt-out headers, JSON parsing, body opt-out, and rate limiting BEFORE resolving catalog.
 * @param {Request} request
 * @param {{ TELEMETRY_DB?: any }} env
 * @param {{ rateLimiter?: ReturnType<typeof createRateLimiter>, knownAbilityIds?: Set<string> | null, resolveKnownAbilityIds?: () => Promise<Set<string> | null>, now?: () => number }} [options]
 */
export async function handleTelemetryEvent(request, env, options = {}) {
  if (hasOptOutHeader(request)) {
    return { status: 204, body: null };
  }

  let rawBody;
  try {
    rawBody = await request.json();
  } catch {
    return { status: 400, body: { error: 'Invalid JSON payload' } };
  }

  if (rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody) && rawBody.optOut === true) {
    return { status: 204, body: null };
  }

  if (options.rateLimiter) {
    const rate = options.rateLimiter.check('telemetry-event');
    if (!rate.allowed) {
      return {
        status: 429,
        body: { error: 'Rate limit exceeded. Please try again later.' },
      };
    }
  }

  // Syntactic check before touching any upstream catalog fetch
  const syntaxCheck = sanitizeTelemetryPayload(rawBody, {
    knownAbilityIds: null,
    now: options.now,
  });
  if (!syntaxCheck.valid) {
    return { status: 400, body: { error: syntaxCheck.error } };
  }

  const knownAbilityIds =
    options.knownAbilityIds !== undefined
      ? options.knownAbilityIds
      : options.resolveKnownAbilityIds
        ? await options.resolveKnownAbilityIds()
        : null;

  if (knownAbilityIds && !knownAbilityIds.has(syntaxCheck.record.abilityId)) {
    return { status: 400, body: { error: `Unknown abilityId "${syntaxCheck.record.abilityId}"` } };
  }

  const db = env?.TELEMETRY_DB;
  if (!db) {
    return { status: 503, body: { error: 'Telemetry database binding is not configured' } };
  }

  const { abilityId, eventType, platform, day } = syntaxCheck.record;

  const insertEvent = db
    .prepare(
      'INSERT INTO telemetry_events (ability_id, event_type, platform, day) VALUES (?, ?, ?, ?)'
    )
    .bind(abilityId, eventType, platform, day);

  const upsertDaily = db
    .prepare(
      'INSERT INTO telemetry_daily (day, ability_id, event_type, platform, count) VALUES (?, ?, ?, ?, 1) ON CONFLICT(day, ability_id, event_type, platform) DO UPDATE SET count = count + 1'
    )
    .bind(day, abilityId, eventType, platform);

  if (typeof db.batch === 'function') {
    await db.batch([insertEvent, upsertDaily]);
  } else {
    await insertEvent.run();
    await upsertDaily.run();
  }

  return {
    status: 202,
    body: {
      ok: true,
      recorded: { abilityId, eventType, platform, day },
    },
  };
}

/**
 * Handles GET /api/v1/telemetry/trending.
 * @param {Request} request
 * @param {{ TELEMETRY_DB?: any }} env
 * @param {{ now?: () => number }} [options]
 */
export async function handleTelemetryTrending(request, env, options = {}) {
  const db = env?.TELEMETRY_DB;
  if (!db) {
    return { status: 503, body: { error: 'Telemetry database binding is not configured' } };
  }

  const url = new URL(request.url);
  const daysParam = url.searchParams.get('days');
  const limitParam = url.searchParams.get('limit');
  const eventTypeParam = url.searchParams.get('eventType');

  const windowDays = daysParam === null ? 7 : Number(daysParam);
  const limit = limitParam === null ? 10 : Number(limitParam);

  if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 90) {
    return { status: 400, body: { error: 'days must be an integer between 1 and 90' } };
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    return { status: 400, body: { error: 'limit must be an integer between 1 and 50' } };
  }
  if (eventTypeParam !== null && !ALLOWED_EVENT_TYPES.includes(eventTypeParam)) {
    return {
      status: 400,
      body: { error: `eventType must be one of: ${ALLOWED_EVENT_TYPES.join(', ')}` },
    };
  }

  const nowMs = options.now ? options.now() : Date.now();
  const cutoffMs = nowMs - (windowDays - 1) * 24 * 60 * 60 * 1000;
  const cutoffDay = formatUtcDay(cutoffMs);

  const stmt = eventTypeParam
    ? db
        .prepare(
          'SELECT ability_id, SUM(count) AS total FROM telemetry_daily WHERE day >= ? AND event_type = ? GROUP BY ability_id ORDER BY total DESC, ability_id ASC LIMIT ?'
        )
        .bind(cutoffDay, eventTypeParam, limit)
    : db
        .prepare(
          'SELECT ability_id, SUM(count) AS total FROM telemetry_daily WHERE day >= ? GROUP BY ability_id ORDER BY total DESC, ability_id ASC LIMIT ?'
        )
        .bind(cutoffDay, limit);

  const queryRes = await stmt.all();
  const items = (queryRes.results ?? []).map((row) => ({
    abilityId: row.ability_id,
    count: Number(row.total),
  }));

  return {
    status: 200,
    body: {
      windowDays,
      cutoffDay,
      eventType: eventTypeParam ?? null,
      items,
    },
  };
}
