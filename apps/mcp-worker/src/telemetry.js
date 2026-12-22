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
  'grok-bot',
  'grok-build',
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

const MAX_RATE_LIMIT_BUCKETS = 5_000;

/**
 * Normalizes a client IP for abuse rate limiting: keeps IPv4 intact and truncates IPv6 to /64
 * so a single user rotating addresses within their /64 prefix shares one bucket.
 */
export function normalizeClientIp(rawIp) {
  const s = String(rawIp || '').trim().toLowerCase();
  if (!s) return 'anonymous';
  if (!s.includes(':')) return s;
  const parts = s.split(':');
  return parts.slice(0, 4).join(':') + '::/64';
}

/**
 * Computes a stable, secret-keyed HMAC bucket key for durable cross-isolate D1 rate limiting
 * without storing raw IP addresses.
 */
export async function stableClientBucketKey(rawIp, secret, prefix = 'ip', windowTag = '') {
  const norm = normalizeClientIp(rawIp);
  const enc = new TextEncoder();
  const keyMat = await crypto.subtle.importKey(
    'raw',
    enc.encode(String(secret || 'skilltome-fallback-key')),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', keyMat, enc.encode(`${prefix}:${windowTag}:${norm}`));
  const bytes = new Uint8Array(sig);
  let hex = '';
  for (let i = 0; i < 8; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return `${prefix}:${hex}`;
}

/**
 * Computes an ephemeral per-isolate hashed bucket key from a raw IP (zero PII persisted).
 */
export async function ephemeralClientBucketKey(rawIp, salt, prefix = 'ip') {
  const norm = normalizeClientIp(rawIp);
  const data = new TextEncoder().encode(`${salt}:${prefix}:${norm}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 8; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return `${prefix}:${hex}`;
}

/**
 * Durable D1 fixed-window rate limiter backed by the existing `rate_limit` table.
 * Uses a single atomic SQLite UPSERT ... RETURNING anchored to the window start timestamp.
 */
export async function checkDurableRateLimit(db, key, { windowMs = 60_000, maxRequests = 10, nowMs = Date.now() } = {}) {
  if (!db) return { allowed: true, remaining: maxRequests };
  const id = crypto.randomUUID();
  const row = await db
    .prepare(
      'INSERT INTO rate_limit (id, key, count, last_request) VALUES (?, ?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = CASE WHEN ? - rate_limit.last_request >= ? THEN 1 ELSE rate_limit.count + 1 END, last_request = CASE WHEN ? - rate_limit.last_request >= ? THEN ? ELSE rate_limit.last_request END RETURNING count, last_request'
    )
    .bind(id, key, nowMs, nowMs, windowMs, nowMs, windowMs, nowMs)
    .first();
  const nextCount = Number(row?.count ?? 1);
  if (nextCount > maxRequests) {
    return { allowed: false, remaining: 0 };
  }
  return { allowed: true, remaining: Math.max(0, maxRequests - nextCount) };
}

/**
 * Lightweight bounded in-memory fixed-window rate limiter.
 * Prunes expired entries and evicts oldest keys when full so isolates cannot OOM.
 * @param {{ windowMs?: number, maxRequests?: number, maxBuckets?: number, now?: () => number }} [config]
 */
export function createRateLimiter(config = {}) {
  const windowMs = config.windowMs ?? 60_000;
  const maxRequests = config.maxRequests ?? 60;
  const maxBuckets = config.maxBuckets ?? MAX_RATE_LIMIT_BUCKETS;
  const nowFn = config.now ?? (() => Date.now());
  const buckets = new Map();

  function pruneIfNeeded(now) {
    if (buckets.size < maxBuckets) return;
    for (const [k, v] of buckets) {
      if (now >= v.resetAt) buckets.delete(k);
    }
    while (buckets.size >= maxBuckets) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  }

  return {
    check(bucketKey = 'global') {
      const now = nowFn();
      const current = buckets.get(bucketKey);
      if (!current || now >= current.resetAt) {
        pruneIfNeeded(now);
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
  /** @type {Map<string, { id: string, key: string, count: number, last_request: number }>} */
  const rateLimits = new Map();
  const oauthClients = new Map();
  const oauthCodes = new Map();
  const oauthTokens = new Map();
  const mcpCallLogs = [];
  const abilityLifecycle = new Map();
  const canonicalAliases = new Map();
  const runtimeConfig = new Map([
    ['auto_merge_enabled', { key: 'auto_merge_enabled', value: '0', updated_at: 0 }],
  ]);
  const remoteMcpHealth = new Map();
  const budgetLedger = new Map();
  const quotaCounters = new Map();
  const schedulerRuns = [];
  let nextSchedulerRunId = 1;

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
          const hasExplicitPublic = normalized.includes('VALUES (?, ?, ?, ?, ?, ?, ?)');
          let id, user_id, slug, name, is_public, created_at, updated_at;
          if (hasExplicitPublic) {
            [id, user_id, slug, name, is_public, created_at, updated_at] = boundParams;
          } else {
            [id, user_id, slug, name, created_at, updated_at] = boundParams;
            const match = normalized.match(/VALUES\s*\(\s*\?,\s*\?,\s*\?,\s*\?,\s*(\d)/i);
            is_public = match ? Number(match[1]) : 0;
          }
          if ([...kits.values()].some((k) => k.slug === slug || k.user_id === user_id)) {
            throw new Error('UNIQUE constraint failed');
          }
          kits.set(id, { id, user_id, slug, name, is_public: Number(is_public), created_at, updated_at });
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
        if (normalized.startsWith('INSERT INTO mcp_tokens') && normalized.includes('SELECT ?, ?, ?, ?, ?, NULL, NULL, ?')) {
          const [id, user_id, name, token_prefix, token_hash, created_at, countUserId, maxAllowed] = boundParams;
          const activeCount = [...mcpTokens.values()].filter(
            (t) => t.user_id === countUserId && t.revoked_at === null
          ).length;
          if (activeCount >= Number(maxAllowed)) {
            return { success: true, meta: { changes: 0 } };
          }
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
          const repoLower = String(repo).toLowerCase();
          const dup = [...submissions.values()].some(
            (s) => s.ability_id === ability_id || (String(s.repo).toLowerCase() === repoLower && s.path === path)
          );
          if (dup) {
            throw new Error('UNIQUE constraint failed: submissions');
          }
          submissions.set(id, {
            id, user_id, ability_id, repo, path, commit_sha, component_type, category,
            license, display_name, tagline, highlights_json, manifest_json, status,
            github_issue_url, notes, created_at, updated_at,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('UPDATE submissions SET status = ?, github_issue_url = ?, notes = ?, updated_at = ? WHERE id = ?')) {
          const [status, github_issue_url, notes, updated_at, id] = boundParams;
          const s = submissions.get(id);
          if (s) {
            s.status = status;
            s.github_issue_url = github_issue_url;
            s.notes = notes;
            s.updated_at = updated_at;
          }
          return { success: true, meta: { changes: s ? 1 : 0 } };
        }
        if (normalized.startsWith('DELETE FROM submissions WHERE user_id = ?')) {
          const [user_id] = boundParams;
          let changes = 0;
          for (const [k, v] of submissions) {
            if (v.user_id === user_id) {
              submissions.delete(k);
              changes += 1;
            }
          }
          return { success: true, meta: { changes } };
        }
        if (normalized.startsWith('UPDATE user SET terms_accepted_at = ?, legal_version = ?, updated_at = ? WHERE id = ?')) {
          const [terms_accepted_at, legal_version, _updated_at, id] = boundParams;
          const u = users.get(id);
          if (u) {
            u.terms_accepted_at = terms_accepted_at;
            u.legal_version = legal_version;
          }
          return { success: true, meta: { changes: u ? 1 : 0 } };
        }
        if (normalized.startsWith('DELETE FROM user WHERE id = ?')) {
          const [id] = boundParams;
          const deleted = users.delete(id);
          for (const [k, v] of kits) {
            if (v.user_id === id) {
              kits.delete(k);
              for (const [ik, iv] of kitItems) {
                if (iv.kit_id === k) kitItems.delete(ik);
              }
            }
          }
          for (const [k, v] of mcpTokens) {
            if (v.user_id === id) mcpTokens.delete(k);
          }
          for (const [k, v] of oauthCodes) {
            if (v.user_id === id) oauthCodes.delete(k);
          }
          for (const [k, v] of oauthTokens) {
            if (v.user_id === id) oauthTokens.delete(k);
          }
          return { success: true, meta: { changes: deleted ? 1 : 0 } };
        }
        if (normalized.startsWith('INSERT OR IGNORE INTO oauth_clients') || normalized.startsWith('INSERT OR REPLACE INTO oauth_clients') || normalized.startsWith('INSERT INTO oauth_clients')) {
          const [client_id, client_name, redirect_uris_json, client_secret_hash, token_endpoint_auth_method, grant_types_json, scope, created_at, last_used_at = null] = boundParams;
          if (normalized.startsWith('INSERT OR IGNORE') && oauthClients.has(client_id)) {
            return { success: true, meta: { changes: 0 } };
          }
          oauthClients.set(client_id, {
            client_id, client_name, redirect_uris_json, client_secret_hash: client_secret_hash ?? null,
            token_endpoint_auth_method, grant_types_json, scope, created_at, last_used_at: last_used_at ?? null,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('UPDATE oauth_clients SET last_used_at = ? WHERE client_id = ?')) {
          const [last_used_at, client_id] = boundParams;
          const c = oauthClients.get(client_id);
          if (c) c.last_used_at = last_used_at;
          return { success: true, meta: { changes: c ? 1 : 0 } };
        }
        if (normalized.startsWith('INSERT INTO oauth_codes')) {
          const [code_hash, client_id, user_id, redirect_uri, scope, resource, code_challenge, code_challenge_method, expires_at, created_at] = boundParams;
          oauthCodes.set(code_hash, {
            code_hash, client_id, user_id, redirect_uri, scope, resource,
            code_challenge, code_challenge_method, expires_at, used_at: null, created_at,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL')) {
          const [used_at, code_hash] = boundParams;
          const row = oauthCodes.get(code_hash);
          if (row && row.used_at === null) {
            row.used_at = used_at;
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
        }
        if (normalized.startsWith('INSERT INTO oauth_tokens') && normalized.includes('WHERE EXISTS (SELECT 1 FROM oauth_tokens WHERE id = ? AND rotated_at IS NOT NULL)')) {
          const [id, user_id, client_id, family_id, access_token_hash, refresh_token_hash, scope, resource, expires_at, refresh_expires_at, created_at, source_token_id] = boundParams;
          const src = oauthTokens.get(source_token_id);
          if (!src || src.rotated_at === null || src.rotated_at === undefined) {
            return { success: true, meta: { changes: 0 } };
          }
          oauthTokens.set(id, {
            id, user_id, client_id, family_id: family_id ?? id,
            access_token_hash, refresh_token_hash: refresh_token_hash ?? null,
            scope, resource, expires_at, refresh_expires_at: refresh_expires_at ?? null,
            revoked_at: null, rotated_at: null, leeway_uses: 0, last_used_at: null, created_at,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('INSERT INTO oauth_tokens')) {
          const [id, user_id, client_id, family_id, access_token_hash, refresh_token_hash, scope, resource, expires_at, refresh_expires_at, created_at] = boundParams;
          oauthTokens.set(id, {
            id, user_id, client_id, family_id: family_id ?? id,
            access_token_hash, refresh_token_hash: refresh_token_hash ?? null,
            scope, resource, expires_at, refresh_expires_at: refresh_expires_at ?? null,
            revoked_at: null, rotated_at: null, leeway_uses: 0, last_used_at: null, created_at,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?), rotated_at = NULL WHERE user_id = ? AND client_id = ?')) {
          const [revoked_at, user_id, client_id] = boundParams;
          let changes = 0;
          for (const t of oauthTokens.values()) {
            if (t.user_id === user_id && t.client_id === client_id && (t.revoked_at === null || t.rotated_at !== null)) {
              if (t.revoked_at === null) t.revoked_at = revoked_at;
              t.rotated_at = null;
              changes += 1;
            }
          }
          return { success: true, meta: { changes } };
        }
        if (normalized.startsWith('UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?), rotated_at = NULL WHERE (family_id = ? OR id = ?) AND user_id = ? AND client_id = ?')) {
          const [revoked_at, family_id, id_fallback, user_id, client_id] = boundParams;
          let changes = 0;
          for (const t of oauthTokens.values()) {
            if ((t.family_id === family_id || t.id === id_fallback) && t.user_id === user_id && t.client_id === client_id && (t.revoked_at === null || t.rotated_at !== null)) {
              if (t.revoked_at === null) t.revoked_at = revoked_at;
              t.rotated_at = null;
              changes += 1;
            }
          }
          return { success: true, meta: { changes } };
        }
        if (normalized.startsWith('UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?), rotated_at = NULL WHERE (family_id = ? OR id = ?) AND user_id = ?')) {
          const [revoked_at, family_id, id_fallback, user_id] = boundParams;
          let changes = 0;
          for (const t of oauthTokens.values()) {
            if ((t.family_id === family_id || t.id === id_fallback) && t.user_id === user_id && (t.revoked_at === null || t.rotated_at !== null)) {
              if (t.revoked_at === null) t.revoked_at = revoked_at;
              t.rotated_at = null;
              changes += 1;
            }
          }
          return { success: true, meta: { changes } };
        }
        if (normalized.startsWith('UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?), rotated_at = NULL WHERE (family_id = ? OR id = ?) AND client_id = ?')) {
          const [revoked_at, family_id, id_fallback, client_id] = boundParams;
          let changes = 0;
          for (const t of oauthTokens.values()) {
            if ((t.family_id === family_id || t.id === id_fallback) && t.client_id === client_id && (t.revoked_at === null || t.rotated_at !== null)) {
              if (t.revoked_at === null) t.revoked_at = revoked_at;
              t.rotated_at = null;
              changes += 1;
            }
          }
          return { success: true, meta: { changes } };
        }
        if (normalized.startsWith('UPDATE oauth_tokens SET leeway_uses = leeway_uses + 1 WHERE id = ? AND revoked_at IS NOT NULL AND rotated_at IS NOT NULL AND leeway_uses < ?')) {
          const [id, maxUses] = boundParams;
          const t = oauthTokens.get(id);
          if (t && t.revoked_at !== null && t.rotated_at !== null && Number(t.leeway_uses || 0) < Number(maxUses)) {
            t.leeway_uses = Number(t.leeway_uses || 0) + 1;
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
        }
        if (normalized.startsWith('UPDATE oauth_tokens SET revoked_at = ?, rotated_at = ? WHERE id = ? AND revoked_at IS NULL')) {
          const [revoked_at, rotated_at, id] = boundParams;
          const t = oauthTokens.get(id);
          if (t && t.revoked_at === null) {
            t.revoked_at = revoked_at;
            t.rotated_at = rotated_at;
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
        }
        if (normalized.startsWith('UPDATE oauth_tokens SET last_used_at = ? WHERE id = ?')) {
          const [last_used_at, id] = boundParams;
          const t = oauthTokens.get(id);
          if (t) t.last_used_at = last_used_at;
          return { success: true, meta: { changes: t ? 1 : 0 } };
        }
        if (normalized.startsWith('INSERT INTO mcp_call_logs')) {
          const [id, created_at, endpoint, http_method, rpc_method, tool_name, auth_kind, actor_id, client_label, protocol_version, status, outcome, duration_ms] = boundParams;
          mcpCallLogs.push({
            id, created_at, endpoint, http_method, rpc_method, tool_name,
            auth_kind, actor_id, client_label, protocol_version, status, outcome, duration_ms,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('INSERT OR REPLACE INTO rate_limit')) {
          const [id, key, last_request] = boundParams;
          rateLimits.set(key, { id, key, count: 1, last_request });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('UPDATE rate_limit SET count = 1, last_request = ? WHERE key = ?')) {
          const [last_request, key] = boundParams;
          const r = rateLimits.get(key);
          if (r) {
            r.count = 1;
            r.last_request = last_request;
          }
          return { success: true, meta: { changes: r ? 1 : 0 } };
        }
        if (normalized.startsWith('UPDATE rate_limit SET count = ?, last_request = ? WHERE key = ?')) {
          const [count, last_request, key] = boundParams;
          const r = rateLimits.get(key);
          if (r) {
            r.count = count;
            r.last_request = last_request;
          }
          return { success: true, meta: { changes: r ? 1 : 0 } };
        }
        if (normalized.startsWith("UPDATE ability_lifecycle SET state = 'active'")) {
          const [reason, effective_at, updated_at, ability_id] = boundParams;
          const cur = abilityLifecycle.get(ability_id);
          if (!cur || cur.state !== 'drift-hold') return { success: true, meta: { changes: 0 } };
          abilityLifecycle.set(ability_id, {
            ability_id,
            state: 'active',
            reason: reason ?? null,
            effective_at,
            superseded_by: null,
            held_commit: null,
            updated_at,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('INSERT INTO ability_lifecycle') && normalized.includes("VALUES (?, 'quarantined'")) {
          const [ability_id, reason, effective_at, updated_at] = boundParams;
          const cur = abilityLifecycle.get(ability_id);
          if (cur && (cur.state === 'quarantined' || cur.state === 'removed')) {
            return { success: true, meta: { changes: 0 } };
          }
          abilityLifecycle.set(ability_id, {
            ability_id,
            state: 'quarantined',
            reason: reason ?? null,
            effective_at,
            superseded_by: null,
            held_commit: null,
            updated_at,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('INSERT INTO ability_lifecycle') && normalized.includes("VALUES (?, 'tombstoned'")) {
          const [ability_id, reason, effective_at, updated_at] = boundParams;
          const cur = abilityLifecycle.get(ability_id);
          if (cur && (cur.state === 'quarantined' || cur.state === 'removed' || cur.state === 'tombstoned')) {
            return { success: true, meta: { changes: 0 } };
          }
          abilityLifecycle.set(ability_id, {
            ability_id,
            state: 'tombstoned',
            reason: reason ?? null,
            effective_at,
            superseded_by: null,
            held_commit: null,
            updated_at,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('INSERT INTO ability_lifecycle') && normalized.includes("VALUES (?, 'drift-hold'")) {
          const [ability_id, reason, effective_at, updated_at] = boundParams;
          const cur = abilityLifecycle.get(ability_id);
          if (cur && cur.state !== 'active') {
            return { success: true, meta: { changes: 0 } };
          }
          abilityLifecycle.set(ability_id, {
            ability_id,
            state: 'drift-hold',
            reason: reason ?? null,
            effective_at,
            superseded_by: null,
            held_commit: null,
            updated_at,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('INSERT INTO ability_lifecycle')) {
          const [ability_id, state, reason, effective_at, superseded_by, held_commit, updated_at] =
            boundParams;
          abilityLifecycle.set(ability_id, {
            ability_id,
            state,
            reason: reason ?? null,
            effective_at,
            superseded_by: superseded_by ?? null,
            held_commit: held_commit ?? null,
            updated_at,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('DELETE FROM ability_lifecycle WHERE ability_id = ?')) {
          const [ability_id] = boundParams;
          const deleted = abilityLifecycle.delete(ability_id);
          return { success: true, meta: { changes: deleted ? 1 : 0 } };
        }
        if (normalized.startsWith('INSERT INTO runtime_config')) {
          const [key, value, updated_at] = boundParams;
          runtimeConfig.set(key, { key, value: String(value), updated_at });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('INSERT INTO remote_mcp_health')) {
          const [
            ability_id,
            remote_url,
            mcp_namespace,
            consecutive_failures,
            first_failure_at,
            last_ok_at,
            last_checked_at,
            last_status,
            last_error,
            tls_host_verified,
          ] = boundParams;
          remoteMcpHealth.set(ability_id, {
            ability_id,
            remote_url,
            mcp_namespace: mcp_namespace ?? null,
            consecutive_failures: Number(consecutive_failures || 0),
            first_failure_at: first_failure_at ?? null,
            last_ok_at: last_ok_at ?? null,
            last_checked_at,
            last_status: last_status ?? null,
            last_error: last_error ?? null,
            tls_host_verified: tls_host_verified ? 1 : 0,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('INSERT INTO budget_ledger')) {
          const [
            period_key,
            period_kind,
            stage2_calls,
            input_tokens,
            output_tokens,
            cache_read_tokens,
            cache_write_tokens,
            estimated_usd,
            soft_alert_sent,
            hard_stop_triggered,
            updated_at,
          ] = boundParams;
          budgetLedger.set(period_key, {
            period_key,
            period_kind,
            stage2_calls: Number(stage2_calls || 0),
            input_tokens: Number(input_tokens || 0),
            output_tokens: Number(output_tokens || 0),
            cache_read_tokens: Number(cache_read_tokens || 0),
            cache_write_tokens: Number(cache_write_tokens || 0),
            estimated_usd: Number(estimated_usd || 0),
            soft_alert_sent: soft_alert_sent ? 1 : 0,
            hard_stop_triggered: hard_stop_triggered ? 1 : 0,
            updated_at,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('INSERT INTO quota_counters')) {
          const [quota_key, updated_at, limit] = boundParams;
          const existing = quotaCounters.get(quota_key);
          if (!existing) {
            if (Number(limit ?? 1) <= 0) {
              return { success: true, meta: { changes: 0 } };
            }
            quotaCounters.set(quota_key, { quota_key, count: 1, updated_at });
            return { success: true, meta: { changes: 1 } };
          }
          if (limit !== undefined && existing.count >= Number(limit)) {
            return { success: true, meta: { changes: 0 } };
          }
          existing.count += 1;
          existing.updated_at = updated_at;
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith('INSERT INTO scheduler_runs')) {
          const [cron_expr, job_kind, started_at, status] = boundParams;
          const id = nextSchedulerRunId++;
          schedulerRuns.push({
            id,
            cron_expr,
            job_kind,
            started_at,
            finished_at: null,
            status,
            summary_json: null,
          });
          return { success: true, meta: { changes: 1, last_row_id: id } };
        }
        if (normalized.startsWith('UPDATE scheduler_runs SET finished_at = ?, status = ?, summary_json = ? WHERE id = ?')) {
          const [finished_at, status, summary_json, id] = boundParams;
          const row = schedulerRuns.find((r) => r.id === Number(id));
          if (row) {
            row.finished_at = finished_at;
            row.status = status;
            row.summary_json = summary_json ?? null;
          }
          return { success: true, meta: { changes: row ? 1 : 0 } };
        }
        if (normalized.startsWith('DELETE FROM quota_counters WHERE updated_at < ?')) {
          const [cutoff] = boundParams;
          let changes = 0;
          for (const [k, v] of quotaCounters) {
            if (v.updated_at < Number(cutoff)) {
              quotaCounters.delete(k);
              changes += 1;
            }
          }
          return { success: true, meta: { changes } };
        }
        if (normalized.startsWith('DELETE FROM scheduler_runs WHERE started_at < ?')) {
          const [cutoff] = boundParams;
          let changes = 0;
          for (let i = schedulerRuns.length - 1; i >= 0; i -= 1) {
            if (schedulerRuns[i].started_at < Number(cutoff)) {
              schedulerRuns.splice(i, 1);
              changes += 1;
            }
          }
          return { success: true, meta: { changes } };
        }
        if (normalized.startsWith('DELETE FROM mcp_call_logs WHERE actor_id = ?')) {
          const [actorId] = boundParams;
          let changes = 0;
          for (let i = mcpCallLogs.length - 1; i >= 0; i--) {
            if (mcpCallLogs[i].actor_id === actorId) {
              mcpCallLogs.splice(i, 1);
              changes += 1;
            }
          }
          return { success: true, meta: { changes } };
        }
        if (
          normalized.startsWith('DELETE FROM session') ||
          normalized.startsWith('DELETE FROM verification') ||
          normalized.startsWith('DELETE FROM rate_limit') ||
          normalized.startsWith('DELETE FROM telemetry_events') ||
          normalized.startsWith('DELETE FROM oauth_codes') ||
          normalized.startsWith('DELETE FROM oauth_tokens') ||
          normalized.startsWith('DELETE FROM oauth_clients') ||
          normalized.startsWith('DELETE FROM mcp_call_logs')
        ) {
          return { success: true, meta: { changes: 0 } };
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
        if (normalized.startsWith('SELECT t.id AS token_id') && normalized.includes('FROM mcp_tokens t JOIN user u')) {
          const [token_hash] = boundParams;
          const tok = [...mcpTokens.values()].find(
            (t) => t.token_hash === token_hash && t.revoked_at === null
          );
          if (!tok) return { success: true, results: [] };
          const u = users.get(tok.user_id);
          if (!u) return { success: true, results: [] };
          return {
            success: true,
            results: [{
              token_id: tok.id,
              last_used_at: tok.last_used_at ?? null,
              id: u.id,
              name: u.name,
              email: u.email,
              image: u.image,
              terms_accepted_at: u.terms_accepted_at ?? null,
              legal_version: u.legal_version ?? null,
            }],
          };
        }
        if (normalized.startsWith('INSERT INTO rate_limit (id, key, count, last_request) VALUES (?, ?, 1, ?) ON CONFLICT(key) DO UPDATE')) {
          const [id, key, initNow, cmpNow1, win1] = boundParams;
          const existing = rateLimits.get(key);
          if (!existing || Number(cmpNow1) - Number(existing.last_request) >= Number(win1)) {
            const next = { id: existing?.id || id, key, count: 1, last_request: Number(initNow) };
            rateLimits.set(key, next);
            return { success: true, results: [{ count: next.count, last_request: next.last_request }] };
          }
          existing.count = Number(existing.count) + 1;
          return { success: true, results: [{ count: existing.count, last_request: existing.last_request }] };
        }
        if (normalized.startsWith('SELECT id, count, last_request FROM rate_limit WHERE key = ?')) {
          const [key] = boundParams;
          const r = rateLimits.get(key);
          return { success: true, results: r ? [r] : [] };
        }
        if (normalized.startsWith('SELECT terms_accepted_at, legal_version FROM user WHERE id = ?')) {
          const [id] = boundParams;
          const u = users.get(id);
          return {
            success: true,
            results: u ? [{ terms_accepted_at: u.terms_accepted_at ?? null, legal_version: u.legal_version ?? null }] : [],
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
        if (normalized.includes('FROM oauth_clients WHERE client_id = ?')) {
          const [client_id] = boundParams;
          const c = oauthClients.get(client_id);
          return { success: true, results: c ? [c] : [] };
        }
        if (normalized.includes('FROM oauth_codes WHERE code_hash = ?')) {
          const [code_hash] = boundParams;
          const c = oauthCodes.get(code_hash);
          return { success: true, results: c ? [c] : [] };
        }
        if (normalized.includes('FROM oauth_tokens WHERE refresh_token_hash = ?')) {
          const [refresh_token_hash] = boundParams;
          const t = [...oauthTokens.values()].find((r) => r.refresh_token_hash === refresh_token_hash);
          return { success: true, results: t ? [t] : [] };
        }
        if (normalized.startsWith('SELECT revoked_at, rotated_at, leeway_uses FROM oauth_tokens WHERE id = ?')) {
          const [id] = boundParams;
          const t = oauthTokens.get(id);
          return {
            success: true,
            results: t ? [{ revoked_at: t.revoked_at, rotated_at: t.rotated_at ?? null, leeway_uses: t.leeway_uses ?? 0 }] : [],
          };
        }
        if (normalized.startsWith('SELECT id, family_id FROM oauth_tokens WHERE id = ? AND user_id = ?')) {
          const [id, user_id] = boundParams;
          const t = oauthTokens.get(id);
          return {
            success: true,
            results: t && t.user_id === user_id ? [{ id: t.id, family_id: t.family_id ?? t.id }] : [],
          };
        }
        if (normalized.includes('FROM oauth_tokens WHERE access_token_hash = ? OR refresh_token_hash = ?')) {
          const [access_hash, refresh_hash] = boundParams;
          const t = [...oauthTokens.values()].find(
            (r) => r.access_token_hash === access_hash || r.refresh_token_hash === refresh_hash
          );
          return { success: true, results: t ? [{ id: t.id, family_id: t.family_id ?? t.id, client_id: t.client_id }] : [] };
        }
        if (normalized.includes('FROM oauth_tokens t JOIN user u ON u.id = t.user_id JOIN oauth_clients c')) {
          const [access_hash] = boundParams;
          const t = [...oauthTokens.values()].find((r) => r.access_token_hash === access_hash);
          if (!t) return { success: true, results: [] };
          const u = users.get(t.user_id);
          const c = oauthClients.get(t.client_id);
          if (!u || !c) return { success: true, results: [] };
          return {
            success: true,
            results: [{
              token_id: t.id,
              user_id: t.user_id,
              client_id: t.client_id,
              family_id: t.family_id ?? t.id,
              scope: t.scope,
              resource: t.resource,
              expires_at: t.expires_at,
              revoked_at: t.revoked_at,
              rotated_at: t.rotated_at ?? null,
              last_used_at: t.last_used_at,
              client_name: c.client_name,
              name: u.name,
              email: u.email,
              image: u.image ?? null,
              terms_accepted_at: u.terms_accepted_at ?? null,
              legal_version: u.legal_version ?? null,
            }],
          };
        }
        if (normalized.startsWith('SELECT ability_id, state, reason, effective_at, superseded_by, held_commit, updated_at FROM ability_lifecycle')) {
          if (normalized.includes('WHERE ability_id = ?')) {
            const [ability_id] = boundParams;
            const row = abilityLifecycle.get(ability_id);
            return { success: true, results: row ? [{ ...row }] : [] };
          }
          const results = [...abilityLifecycle.values()]
            .sort((a, b) => a.ability_id.localeCompare(b.ability_id))
            .map((r) => ({ ...r }));
          return { success: true, results };
        }
        if (normalized.startsWith('SELECT canonical_id FROM canonical_aliases WHERE alias_key = ?')) {
          const [alias_key] = boundParams;
          const row = canonicalAliases.get(alias_key);
          return { success: true, results: row ? [{ canonical_id: row.canonical_id }] : [] };
        }
        if (normalized.startsWith('SELECT value FROM runtime_config WHERE key = ?')) {
          const [key] = boundParams;
          const row = runtimeConfig.get(key);
          return { success: true, results: row ? [{ value: row.value }] : [] };
        }
        if (normalized.startsWith('SELECT ability_id, remote_url, mcp_namespace, consecutive_failures, first_failure_at, last_ok_at, last_checked_at, last_status, last_error, tls_host_verified FROM remote_mcp_health')) {
          if (normalized.includes('WHERE ability_id = ?')) {
            const [ability_id] = boundParams;
            const row = remoteMcpHealth.get(ability_id);
            return { success: true, results: row ? [{ ...row }] : [] };
          }
          return { success: true, results: [...remoteMcpHealth.values()].map((r) => ({ ...r })) };
        }
        if (normalized.startsWith('SELECT period_key, period_kind, stage2_calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, estimated_usd, soft_alert_sent, hard_stop_triggered, updated_at FROM budget_ledger')) {
          if (normalized.includes('WHERE period_key = ?')) {
            const [period_key] = boundParams;
            const row = budgetLedger.get(period_key);
            return { success: true, results: row ? [{ ...row }] : [] };
          }
          return { success: true, results: [...budgetLedger.values()].map((r) => ({ ...r })) };
        }
        if (normalized.startsWith('INSERT INTO quota_counters') && normalized.includes('RETURNING count')) {
          const [quota_key, updated_at, limit] = boundParams;
          const existing = quotaCounters.get(quota_key);
          if (!existing) {
            if (Number(limit) <= 0) return { success: true, results: [] };
            const row = { quota_key, count: 1, updated_at };
            quotaCounters.set(quota_key, row);
            return { success: true, results: [{ count: 1 }] };
          }
          if (existing.count >= Number(limit)) {
            return { success: true, results: [] };
          }
          existing.count += 1;
          existing.updated_at = updated_at;
          return { success: true, results: [{ count: existing.count }] };
        }
        if (normalized.startsWith('SELECT quota_key, count, updated_at FROM quota_counters WHERE quota_key = ?')) {
          const [quota_key] = boundParams;
          const row = quotaCounters.get(quota_key);
          return { success: true, results: row ? [{ ...row }] : [] };
        }
        if (normalized.startsWith('SELECT id, cron_expr, job_kind, started_at, finished_at, status, summary_json FROM scheduler_runs')) {
          let results = [...schedulerRuns];
          let idx = 0;
          if (normalized.includes('WHERE job_kind = ?')) {
            const jobKind = boundParams[idx++];
            results = results.filter((r) => r.job_kind === jobKind);
          }
          results.sort((a, b) => b.started_at - a.started_at || b.id - a.id);
          if (normalized.includes('LIMIT ?')) {
            const limit = Number(boundParams[idx++]);
            if (Number.isFinite(limit)) results = results.slice(0, Math.max(0, limit));
          }
          return { success: true, results: results.map((r) => ({ ...r })) };
        }
        if (normalized.includes('FROM oauth_tokens t JOIN oauth_clients c ON c.client_id = t.client_id WHERE t.user_id = ?')) {
          const [user_id, nowCutoff] = boundParams;
          const results = [...oauthTokens.values()]
            .filter(
              (t) =>
                t.user_id === user_id &&
                t.revoked_at === null &&
                Number(t.refresh_expires_at ?? t.expires_at) > Number(nowCutoff ?? 0)
            )
            .sort((a, b) => b.created_at - a.created_at)
            .map((t) => ({
              id: t.id,
              client_id: t.client_id,
              family_id: t.family_id ?? t.id,
              client_name: oauthClients.get(t.client_id)?.client_name ?? t.client_id,
              scope: t.scope,
              resource: t.resource,
              created_at: t.created_at,
              last_used_at: t.last_used_at,
              expires_at: t.expires_at,
              refresh_expires_at: t.refresh_expires_at ?? null,
            }));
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
    oauthClients,
    oauthCodes,
    oauthTokens,
    mcpCallLogs,
    abilityLifecycle,
    runtimeConfig,
    remoteMcpHealth,
    budgetLedger,
    quotaCounters,
    schedulerRuns,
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

  let rawBody = options.rawBody;
  if (rawBody === undefined) {
    try {
      rawBody = await request.json();
    } catch {
      return { status: 400, body: { error: 'Invalid JSON payload' } };
    }
  }

  if (rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody) && rawBody.optOut === true) {
    return { status: 204, body: null };
  }

  if (options.rateLimiter) {
    const bucketKey = options.rateLimitKey || normalizeClientIp(request.headers.get('cf-connecting-ip'));
    const rate = options.rateLimiter.check(bucketKey);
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

  // Write solely to aggregated telemetry_daily (zero PII, zero unbounded raw-event table growth)
  await db
    .prepare(
      'INSERT INTO telemetry_daily (day, ability_id, event_type, platform, count) VALUES (?, ?, ?, ?, 1) ON CONFLICT(day, ability_id, event_type, platform) DO UPDATE SET count = count + 1'
    )
    .bind(day, abilityId, eventType, platform)
    .run();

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
