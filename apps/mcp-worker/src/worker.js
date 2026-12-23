import { COMPONENT_TYPES, getStarterKitBySlug } from '@skilltome/schema';
import {
  createAuth,
  getEnabledProviders,
  hasBetterAuthSessionCookie,
  isProductionBaseUrl,
  isTrustedOrigin,
  resolveAuthenticatedUser,
} from './auth.js';
import {
  addKitItem,
  getPublicKitBySlug,
  getUserKit,
  listStarterKits,
  mergeKitItems,
  removeKitItem,
  updateKitSettings,
} from './kits.js';
import {
  SUPPRESSED_STATES,
  buildLifecycleAdvice,
  filterActiveCatalog,
  isAutoMergeEnabled,
  loadLifecycleMap,
  resolveAbilityLifecycle,
  serializePublicLifecycleOverrides,
  setAbilityLifecycle,
  setAutoMergeEnabled,
} from './lifecycle.js';
import {
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  getMcpDiscovery,
  handleMcpRequest,
  isCompatibleWithPlatform,
  renderFallbackShortDoc,
  writeMcpCallLog,
} from './mcp.js';
import {
  buildOAuthRedirectUrl,
  exchangeOAuthToken,
  getAuthorizationServerMetadata,
  getProtectedResourceMetadata,
  issueAuthorizationCode,
  listUserOAuthGrants,
  registerOAuthClient,
  revokeOAuthToken,
  revokeUserOAuthGrant,
  validateAuthorizeParams,
} from './oauth.js';
import {
  MAX_SUBMISSION_BYTES,
  createSubmission,
  listUserSubmissions,
  validateSubmissionCandidate,
} from './submissions.js';
import {
  checkAndIncrementQuota,
  getD1BudgetSnapshot,
  handleCronTrigger,
  recordD1BudgetUsage,
} from './scheduler.js';
import {
  checkDurableRateLimit,
  createRateLimiter,
  ephemeralClientBucketKey,
  formatUtcDay,
  handleTelemetryEvent,
  handleTelemetryTrending,
  normalizeClientIp,
  stableClientBucketKey,
} from './telemetry.js';
import {
  getAbilityFromMirror,
  isD1FtsEnabled,
  listCategoriesFromMirror,
  searchCatalogFts,
  syncCatalogToD1,
} from './catalog-fts.js';
import { isR2BundlesEnabled, serveR2Bundle } from './r2-bundles.js';
import { listPublicTombstones, resolveTombstoneOrRedirect } from './tombstones.js';
import {
  createPersonalMcpToken,
  listPersonalMcpTokens,
  revokePersonalMcpToken,
} from './tokens.js';

const ALLOW_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
const ALLOW_HEADERS =
  'Content-Type, Accept, Authorization, DNT, X-Skilltome-Do-Not-Track, Mcp-Session-Id, MCP-Protocol-Version';
const EXPOSE_HEADERS = 'WWW-Authenticate, Retry-After, MCP-Protocol-Version';

export function classifyUserAgent(ua) {
  const s = String(ua || '').toLowerCase();
  if (!s) return null;
  if (s.includes('claude')) return 'claude';
  if (s.includes('chatgpt') || s.includes('openai')) return 'chatgpt';
  if (s.includes('codex')) return 'codex';
  if (s.includes('cursor')) return 'cursor';
  if (s.includes('vscode') || s.includes('visual studio code')) return 'vscode';
  if (s.includes('mcp-inspector') || s.includes('inspector')) return 'mcp-inspector';
  if (s.includes('skilltome')) return 'skilltome';
  if (/\bgrok[_-](?:cli|build)\b/.test(s)) return 'grok-build';
  if (/\bgrok(?:[_-]?bot)?\b/.test(s)) return 'grok-bot';
  if (s.includes('curl/')) return 'curl';
  if (s.includes('node') || s.includes('undici')) return 'node';
  return 'other';
}

const CATALOG_CACHE_TTL_MS = 120_000;
const CATALOG_FAILURE_BACKOFF_MS = 30_000;
const CATALOG_FETCH_TIMEOUT_MS = 10_000;
const LIFECYCLE_CACHE_TTL_MS = 15_000;
const SHORT_DOC_CACHE_TTL_MS = 120_000;
const SHORT_DOC_CACHE_MAX = 256;
const SHORT_DOC_MAX_BYTES = 128_000;
const SHORT_DOC_FETCH_TIMEOUT_MS = 5_000;
const ALLOWED_LEGAL_VERSIONS = new Set(['2026-12-21']);
const PERSONAL_MCP_TOOLS = new Set(['get_my_kit', 'save_to_kit', 'remove_from_kit']);

const SECURITY_HEADERS = Object.freeze({
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
});

const NO_STORE_HEADERS = Object.freeze({
  'cache-control': 'no-store',
  pragma: 'no-cache',
});

function isPrivatePath(pathname, method) {
  if (pathname.startsWith('/api/auth/')) return true;
  if (pathname === '/api/v1/me') return true;
  if (pathname === '/api/v1/account' || pathname.startsWith('/api/v1/account/')) return true;
  if (pathname === '/api/v1/kit' || pathname.startsWith('/api/v1/kit/')) return true;
  if (pathname === '/api/v1/tokens' || pathname.startsWith('/api/v1/tokens/')) return true;
  if (pathname.startsWith('/api/v1/oauth/')) return true;
  if (pathname.startsWith('/api/v1/admin/')) return true;
  if (pathname === '/api/v1/submissions' && method === 'GET') return true;
  return false;
}

async function verifyAdminBearerToken(request, env) {
  const configured = typeof env?.ADMIN_API_TOKEN === 'string' ? env.ADMIN_API_TOKEN.trim() : '';
  if (configured.length < 24) {
    return { ok: false, status: 503, error: 'Admin API is not configured.' };
  }
  const authHeader = request?.headers?.get('authorization') || '';
  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  if (!match) {
    return { ok: false, status: 401, error: 'Admin bearer token required.' };
  }
  const presented = match[1];
  if (presented.startsWith('st_oauth_') || presented.startsWith('st_live_')) {
    return { ok: false, status: 401, error: 'User and OAuth tokens are not accepted on admin routes.' };
  }
  const enc = new TextEncoder();
  const [aBuf, bBuf] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(presented)),
    crypto.subtle.digest('SHA-256', enc.encode(configured)),
  ]);
  const a = new Uint8Array(aBuf);
  const b = new Uint8Array(bBuf);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    diff |= a[i] ^ b[i];
  }
  if (diff !== 0) {
    return { ok: false, status: 401, error: 'Invalid admin token.' };
  }
  return { ok: true };
}

function getCorsHeaders(request, env = {}, isPrivate = false) {
  const origin = request?.headers?.get('origin');
  if (origin && isTrustedOrigin(origin, env)) {
    return {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': ALLOW_METHODS,
      'access-control-allow-headers': ALLOW_HEADERS,
      'access-control-expose-headers': EXPOSE_HEADERS,
      vary: 'Origin',
    };
  }
  if (isPrivate) {
    return {
      'access-control-allow-methods': ALLOW_METHODS,
      'access-control-allow-headers': ALLOW_HEADERS,
      'access-control-expose-headers': EXPOSE_HEADERS,
      vary: 'Origin',
    };
  }
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': ALLOW_METHODS,
    'access-control-allow-headers': ALLOW_HEADERS,
    'access-control-expose-headers': EXPOSE_HEADERS,
    vary: 'Origin',
  };
}

function withHeaders(response, extraHeaders) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(extraHeaders)) {
    headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonResponse(body, status = 200, corsHeaders = {}, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...SECURITY_HEADERS,
      ...corsHeaders,
      ...extraHeaders,
    },
  });
}

function appendSetCookies(response, cookies) {
  if (!response || !Array.isArray(cookies) || cookies.length === 0) return response;
  const headers = new Headers(response.headers);
  const existingCookies =
    typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : headers.get('set-cookie')
        ? [headers.get('set-cookie')]
        : [];
  const existingNames = new Set(
    existingCookies
      .map((c) => String(c).split('=')[0].trim().toLowerCase())
      .filter(Boolean)
  );
  let added = false;
  for (const cookie of cookies) {
    if (typeof cookie !== 'string' || !cookie) continue;
    const name = cookie.split('=')[0].trim().toLowerCase();
    if (name && existingNames.has(name)) continue;
    headers.append('set-cookie', cookie);
    added = true;
  }
  if (!added) return response;
  if (!headers.get('cache-control')) {
    headers.set('cache-control', 'no-store');
    headers.set('pragma', 'no-cache');
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function emptyResponse(status = 204, corsHeaders = {}, extraHeaders = {}) {
  return new Response(null, {
    status,
    headers: { ...SECURITY_HEADERS, ...corsHeaders, ...extraHeaders },
  });
}

function isTrustedCookieMutation(request, sessionInfo, env = {}) {
  if (sessionInfo?.authMethod !== 'session') return true;
  const origin = request.headers.get('origin');
  return Boolean(origin && isTrustedOrigin(origin, env));
}

async function readTextWithLimit(request, maxBytes) {
  const lenHeader = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(lenHeader) && lenHeader > maxBytes) {
    return { ok: false, status: 413, error: 'Request payload is too large' };
  }
  if (!request.body || typeof request.body.getReader !== 'function') {
    const text = await request.text();
    const bytes = new TextEncoder().encode(text).byteLength;
    if (bytes > maxBytes) {
      return { ok: false, status: 413, error: 'Request payload is too large' };
    }
    return { ok: true, text };
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { ok: false, status: 413, error: 'Request payload is too large' };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: 'Unable to read request body' };
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

async function readJsonWithLimit(request, maxBytes) {
  const raw = await readTextWithLimit(request, maxBytes);
  if (!raw.ok) return raw;
  try {
    return { ok: true, data: JSON.parse(raw.text), text: raw.text };
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON body' };
  }
}

/**
 * Purges expired sessions, verification tokens, stale rate_limit rows, and old raw telemetry_events.
 */
export async function runScheduledCleanup(env, nowMs = Date.now()) {
  const db = env?.TELEMETRY_DB;
  if (!db) return { ok: false, skipped: true, reason: 'TELEMETRY_DB unavailable' };
  const staleRateCutoff = nowMs - 86_400_000;
  const eventCutoffDay = formatUtcDay(nowMs - 30 * 86_400_000);
  const logCutoffMs = nowMs - 90 * 86_400_000;
  const quotaCutoffMs = nowMs - 30 * 86_400_000;
  const revokedCutoffMs = nowMs - 30 * 86_400_000;
  const unusedClientCutoffMs = nowMs - 7 * 86_400_000;
  const usedClientCutoffMs = nowMs - 365 * 86_400_000;
  const stmts = [
    db.prepare('DELETE FROM session WHERE expires_at < ?').bind(nowMs),
    db.prepare('DELETE FROM verification WHERE expires_at < ?').bind(nowMs),
    db.prepare('DELETE FROM rate_limit WHERE last_request < ?').bind(staleRateCutoff),
    db.prepare('DELETE FROM telemetry_events WHERE day < ?').bind(eventCutoffDay),
    db.prepare('DELETE FROM oauth_codes WHERE expires_at < ?').bind(nowMs),
    db.prepare('DELETE FROM oauth_tokens WHERE COALESCE(refresh_expires_at, expires_at) < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)').bind(nowMs, revokedCutoffMs),
    db.prepare('DELETE FROM oauth_clients WHERE ((last_used_at IS NULL AND created_at < ?) OR (last_used_at IS NOT NULL AND last_used_at < ?)) AND NOT EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.client_id = oauth_clients.client_id AND t.revoked_at IS NULL AND COALESCE(t.refresh_expires_at, t.expires_at) > ?)').bind(unusedClientCutoffMs, usedClientCutoffMs, nowMs),
    db.prepare('DELETE FROM mcp_call_logs WHERE created_at < ?').bind(logCutoffMs),
  ];
  try {
    if (typeof db.batch === 'function') {
      await db.batch(stmts);
    } else {
      for (const s of stmts) await s.run();
    }
  } catch (err) {
    console.error('Scheduled D1 cleanup error:', err);
    return { ok: false, error: String(err?.message || err).slice(0, 200) };
  }
  for (const [tbl, sql, cutoff] of [
    ['quota_counters', 'DELETE FROM quota_counters WHERE updated_at < ?', quotaCutoffMs],
    ['scheduler_runs', 'DELETE FROM scheduler_runs WHERE started_at < ?', logCutoffMs],
  ]) {
    try {
      await db.prepare(sql).bind(cutoff).run();
    } catch (err) {
      if (!String(err?.message || err).toLowerCase().includes('no such table')) {
        console.error(`Scheduled cleanup error on ${tbl}:`, err);
      }
    }
  }
  return { ok: true, pruned: true };
}

/**
 * Creates a Cloudflare Worker fetch handler with optional injected dependencies
 * (catalog fixture, rate limiter, auth resolver, fetchImpl, clock) for deterministic testing.
 */
export function createWorkerHandler(options = {}) {
  const rateLimiter = options.rateLimiter ?? createRateLimiter({ windowMs: 60_000, maxRequests: 120 });
  const mcpLimiter = options.mcpLimiter ?? createRateLimiter({ windowMs: 60_000, maxRequests: 120 });
  const mcpBadTokenLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 30 });
  const submissionLimiter =
    options.submissionLimiter ?? createRateLimiter({ windowMs: 60_000, maxRequests: 10 });
  let isolateSalt = null;
  const getIsolateSalt = () => {
    if (!isolateSalt) isolateSalt = crypto.randomUUID();
    return isolateSalt;
  };
  const makeCimdRateLimitCheck = (request, env, nowMs) => {
    const hourTag = new Date(nowMs).toISOString().slice(0, 13);
    return async () => {
      if (!env?.TELEMETRY_DB) return true;
      const cimdKey = await stableClientBucketKey(
        request.headers.get('cf-connecting-ip'),
        env?.BETTER_AUTH_SECRET || getIsolateSalt(),
        'cimd',
        hourTag
      );
      return (
        await checkDurableRateLimit(env.TELEMETRY_DB, cimdKey, {
          windowMs: 3_600_000,
          maxRequests: 30,
          nowMs,
        })
      ).allowed;
    };
  };
  const nowFn = options.now ?? (() => Date.now());
  const fetchFn = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const catalogCache = new Map();
  const catalogInFlight = new Map();
  const lifecycleCache = { map: null, expiresAt: 0, generation: 0 };
  const lifecycleTtlMs = options.lifecycleCacheTtlMs ?? LIFECYCLE_CACHE_TTL_MS;
  const shortDocCache = new Map();

  function invalidateLifecycleCache() {
    lifecycleCache.map = null;
    lifecycleCache.expiresAt = 0;
    lifecycleCache.generation += 1;
  }

  async function resolveLifecycle(env) {
    return loadLifecycleMap(env?.TELEMETRY_DB ?? null, {
      cache: lifecycleCache,
      nowMs: nowFn(),
      ttlMs: lifecycleTtlMs,
    });
  }

  async function loadShortDocForAbility(item, baseOrigin, requestOrigin = null) {
    const cleanOrigin = String(baseOrigin || 'https://skilltome.xyz').replace(/\/+$/, '');
    let shortOrigin = null;
    try {
      shortOrigin = new URL(cleanOrigin).origin;
    } catch {
      shortOrigin = null;
    }
    const shortUrl = `${cleanOrigin}/s/${encodeURIComponent(item.id)}`;
    if (typeof options.fetchShortDoc === 'function') {
      return options.fetchShortDoc(item, shortUrl);
    }

    const cacheKey = `${cleanOrigin}|${item.id}|${item.source?.commit ?? ''}`;
    const now = nowFn();
    const cached = shortDocCache.get(cacheKey);
    if (cached && now < cached.expiresAt) {
      return cached.content;
    }

    // Never recursively fetch the Worker's own origin for `/s/:id`
    const isSameOrigin = Boolean(requestOrigin && shortOrigin && shortOrigin === requestOrigin);
    const shouldFetchRemote =
      !isSameOrigin && (!options.catalog || typeof options.fetchImpl === 'function');
    if (shouldFetchRemote && typeof fetchFn === 'function') {
      try {
        const res = await fetchFn(shortUrl, {
          headers: { accept: 'text/plain, text/markdown;q=0.9' },
          redirect: 'manual',
          signal: AbortSignal.timeout(SHORT_DOC_FETCH_TIMEOUT_MS),
        });
        if (res && ((res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect')) {
          await res.body?.cancel?.()?.catch?.(() => {});
        } else if (res && res.ok) {
          const ctype = (res.headers?.get?.('content-type') || '').trim().toLowerCase();
          if (/^text\/(?:plain|markdown)(?:;|$)/i.test(ctype)) {
            const raw = await readTextWithLimit(res, SHORT_DOC_MAX_BYTES);
            if (raw.ok && raw.text.trim() && !/<!doctype\s+html|<html[\s>]/i.test(raw.text)) {
              if (shortDocCache.size >= SHORT_DOC_CACHE_MAX) {
                const oldestKey = shortDocCache.keys().next().value;
                if (oldestKey !== undefined) shortDocCache.delete(oldestKey);
              }
              shortDocCache.set(cacheKey, {
                content: raw.text,
                expiresAt: now + SHORT_DOC_CACHE_TTL_MS,
              });
              return raw.text;
            }
          }
        }
      } catch {
        // Fall through to deterministic Markdown fallback
      }
    }
    return renderFallbackShortDoc(item, cleanOrigin);
  }

  async function resolveCatalog(env) {
    if (options.catalog) return options.catalog;
    if (env?.CATALOG_JSON) {
      return typeof env.CATALOG_JSON === 'string'
        ? JSON.parse(env.CATALOG_JSON)
        : env.CATALOG_JSON;
    }
    if (env?.CATALOG_URL && typeof fetchFn === 'function') {
      const cacheKey = String(env.CATALOG_URL);
      const cached = catalogCache.get(cacheKey);
      const now = nowFn();
      if (cached && now < cached.expiresAt) {
        return cached.data;
      }

      if (catalogInFlight.has(cacheKey)) {
        return catalogInFlight.get(cacheKey);
      }

      const promise = (async () => {
        try {
          const res = await fetchFn(cacheKey, {
            headers: { accept: 'application/json' },
            redirect: 'manual',
            signal: AbortSignal.timeout(CATALOG_FETCH_TIMEOUT_MS),
          });
          if (res && ((res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect')) {
            await res.body?.cancel?.()?.catch?.(() => {});
            throw new Error(`Refused redirect when fetching catalog from ${cacheKey}: ${res.status}`);
          }
          if (!res.ok) {
            throw new Error(`Failed to fetch catalog from ${cacheKey}: ${res.status}`);
          }
          const data = await res.json();
          if (!data || !Array.isArray(data.items)) {
            throw new Error(`Invalid catalog payload from ${cacheKey}`);
          }
          catalogCache.set(cacheKey, {
            data,
            idSet: new Set(data.items.map((item) => item.id)),
            fetchedAt: nowFn(),
            expiresAt: nowFn() + CATALOG_CACHE_TTL_MS,
          });
          return data;
        } catch (err) {
          if (cached) {
            // Back off retries for 30s when serving stale cache so upstream blips don't stampede
            catalogCache.set(cacheKey, {
              ...cached,
              expiresAt: nowFn() + CATALOG_FAILURE_BACKOFF_MS,
            });
            return cached.data;
          }
          const wrapped = new Error(
            err instanceof Error ? err.message : 'Unable to fetch catalog upstream'
          );
          wrapped.status = 503;
          throw wrapped;
        } finally {
          catalogInFlight.delete(cacheKey);
        }
      })();

      catalogInFlight.set(cacheKey, promise);
      return promise;
    }
    return { version: '1.0', generatedAt: new Date(nowFn()).toISOString(), items: [] };
  }

  return {
    async fetch(request, env = {}, ctx) {
      const url = new URL(request.url);
      const pathname = url.pathname;
      const privateRoute = isPrivatePath(pathname, request.method);
      const corsHeaders = getCorsHeaders(request, env, privateRoute);

      if (request.method === 'OPTIONS') {
        return emptyResponse(204, corsHeaders);
      }

      const baseUrl = env?.PUBLIC_BASE_URL || `${url.protocol}//${url.host}`;
      const mcpBaseUrl = env?.MCP_BASE_URL || `${url.protocol}//${url.host}`;
      const pendingSetCookies = [];
      const authOpts = {
        resolveAuth: options.resolveAuth,
        ctx,
        onSetCookies: (cookies) => {
          for (const c of cookies) pendingSetCookies.push(c);
        },
      };

      const response = await (async () => {
      try {
        if (pathname === '/health' && (request.method === 'GET' || request.method === 'HEAD')) {
          if (request.method === 'HEAD') {
            return emptyResponse(200, corsHeaders);
          }
          const catalog = await resolveCatalog(env);
          return jsonResponse(
            {
              status: 'ok',
              service: 'skilltome-mcp-worker',
              catalogCount: Array.isArray(catalog.items) ? catalog.items.length : 0,
              hasTelemetryDb: Boolean(env?.TELEMETRY_DB),
              hasAuth: Boolean(env?.TELEMETRY_DB && env?.BETTER_AUTH_SECRET),
            },
            200,
            corsHeaders
          );
        }

        // Better Auth provider discovery (never exposes secret values)
        if (pathname === '/api/v1/auth/providers' && request.method === 'GET') {
          return jsonResponse(getEnabledProviders(env), 200, corsHeaders, {
            'cache-control': 'public, max-age=60',
          });
        }

        // Better Auth routes (/api/auth/*)
        if (pathname.startsWith('/api/auth/')) {
          if (!env?.TELEMETRY_DB || !env?.BETTER_AUTH_SECRET) {
            return jsonResponse(
              { error: 'Authentication service is not configured yet' },
              503,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          const auth = createAuth(env, ctx);
          const authRes = await auth.handler(request);
          return withHeaders(authRes, { ...SECURITY_HEADERS, ...corsHeaders, ...NO_STORE_HEADERS });
        }

        // Current authenticated user (omit private email PII when called with Bearer MCP token)
        if (pathname === '/api/v1/me' && request.method === 'GET') {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            return jsonResponse(
              { authenticated: false, user: null },
              200,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          const safeUser =
            sessionInfo.authMethod === 'token'
              ? {
                  id: sessionInfo.user.id,
                  name: sessionInfo.user.name,
                  image: sessionInfo.user.image ?? null,
                }
              : sessionInfo.user;
          return jsonResponse(
            { authenticated: true, user: safeUser, authMethod: sessionInfo.authMethod },
            200,
            corsHeaders,
            NO_STORE_HEADERS
          );
        }

        // Server-side legal consent audit trail (browser session only)
        if (pathname === '/api/v1/account/consent' && request.method === 'POST') {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            return jsonResponse({ error: 'Authentication required' }, 401, corsHeaders, NO_STORE_HEADERS);
          }
          if (sessionInfo.authMethod !== 'session') {
            return jsonResponse(
              { error: 'Manage account consent from your signed-in browser session.' },
              403,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          if (!isTrustedCookieMutation(request, sessionInfo, env)) {
            return jsonResponse({ error: 'Untrusted request origin' }, 403, corsHeaders, NO_STORE_HEADERS);
          }
          if (!env?.TELEMETRY_DB) {
            return jsonResponse({ error: 'Database binding is not configured' }, 503, corsHeaders, NO_STORE_HEADERS);
          }
          const parsed = await readJsonWithLimit(request, 2_048);
          if (!parsed.ok) {
            return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders, NO_STORE_HEADERS);
          }
          const legalVersion =
            typeof parsed.data?.legalVersion === 'string' && ALLOWED_LEGAL_VERSIONS.has(parsed.data.legalVersion)
              ? parsed.data.legalVersion
              : null;
          if (!legalVersion || parsed.data?.accepted !== true) {
            return jsonResponse(
              { error: 'Expected { accepted: true, legalVersion: "2026-12-21" }' },
              400,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          const acceptedAt = nowFn();
          await env.TELEMETRY_DB
            .prepare('UPDATE user SET terms_accepted_at = ?, legal_version = ?, updated_at = ? WHERE id = ?')
            .bind(acceptedAt, legalVersion, acceptedAt, sessionInfo.user.id)
            .run();
          return jsonResponse(
            { ok: true, termsAcceptedAt: acceptedAt, legalVersion },
            200,
            corsHeaders,
            NO_STORE_HEADERS
          );
        }

        // Self-serve account & data deletion (GDPR Art. 17 — browser session only)
        if (pathname === '/api/v1/account' && request.method === 'DELETE') {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            return jsonResponse({ error: 'Authentication required' }, 401, corsHeaders, NO_STORE_HEADERS);
          }
          if (sessionInfo.authMethod !== 'session') {
            return jsonResponse(
              { error: 'Delete your account from your signed-in browser session at /account.' },
              403,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          if (!isTrustedCookieMutation(request, sessionInfo, env)) {
            return jsonResponse({ error: 'Untrusted request origin' }, 403, corsHeaders, NO_STORE_HEADERS);
          }
          if (!env?.TELEMETRY_DB) {
            return jsonResponse({ error: 'Database binding is not configured' }, 503, corsHeaders, NO_STORE_HEADERS);
          }
          const parsed = await readJsonWithLimit(request, 2_048);
          if (!parsed.ok) {
            return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders, NO_STORE_HEADERS);
          }
          if (parsed.data?.confirm !== 'DELETE') {
            return jsonResponse(
              { error: 'Confirmation required: pass { confirm: "DELETE" }.' },
              400,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          const db = env.TELEMETRY_DB;
          const stmts = [
            db.prepare('DELETE FROM submissions WHERE user_id = ?').bind(sessionInfo.user.id),
            db.prepare('DELETE FROM mcp_call_logs WHERE actor_id = ?').bind(sessionInfo.user.id),
            db.prepare('DELETE FROM user WHERE id = ?').bind(sessionInfo.user.id),
          ];
          if (typeof db.batch === 'function') {
            await db.batch(stmts);
          } else {
            for (const s of stmts) await s.run();
          }
          const isProd = isProductionBaseUrl(env.BETTER_AUTH_URL || mcpBaseUrl);
          const cookieAttr = isProd
            ? 'Path=/; Domain=.skilltome.xyz; HttpOnly; Secure; SameSite=Lax; Max-Age=0'
            : 'Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
          // Never re-emit a slid session cookie on an account-deletion response
          pendingSetCookies.length = 0;
          const res = jsonResponse({ ok: true, deleted: true }, 200, corsHeaders, NO_STORE_HEADERS);
          res.headers.append('set-cookie', `__Secure-better-auth.session_token=; ${cookieAttr}`);
          res.headers.append('set-cookie', `better-auth.session_token=; ${cookieAttr}`);
          return res;
        }

        // Cloud My Kit (GET allows session or token; PATCH requires browser session)
        if (pathname === '/api/v1/kit' && (request.method === 'GET' || request.method === 'PATCH')) {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            return jsonResponse({ error: 'Authentication required' }, 401, corsHeaders, NO_STORE_HEADERS);
          }
          if (request.method !== 'GET' && sessionInfo.authMethod !== 'session') {
            return jsonResponse(
              { error: 'Update Kit settings from your signed-in browser session at /account.' },
              403,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          if (request.method !== 'GET' && !isTrustedCookieMutation(request, sessionInfo, env)) {
            return jsonResponse({ error: 'Untrusted request origin' }, 403, corsHeaders, NO_STORE_HEADERS);
          }
          if (!env?.TELEMETRY_DB) {
            return jsonResponse({ error: 'Database binding is not configured' }, 503, corsHeaders, NO_STORE_HEADERS);
          }
          const catalog = await resolveCatalog(env);
          const lifecycleMap = await resolveLifecycle(env);
          if (request.method === 'GET') {
            const kit = await getUserKit(env.TELEMETRY_DB, sessionInfo.user, catalog, baseUrl, lifecycleMap);
            return jsonResponse({ kit }, 200, corsHeaders, NO_STORE_HEADERS);
          }
          const parsed = await readJsonWithLimit(request, 4_096);
          if (!parsed.ok) {
            return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders, NO_STORE_HEADERS);
          }
          const res = await updateKitSettings(
            env.TELEMETRY_DB,
            sessionInfo.user,
            parsed.data,
            catalog,
            baseUrl,
            nowFn(),
            lifecycleMap
          );
          return jsonResponse(
            res.ok ? { kit: res.kit } : { error: res.error },
            res.status,
            corsHeaders,
            NO_STORE_HEADERS
          );
        }

        if (pathname === '/api/v1/kit/items' && request.method === 'POST') {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            return jsonResponse({ error: 'Authentication required' }, 401, corsHeaders, NO_STORE_HEADERS);
          }
          if (!isTrustedCookieMutation(request, sessionInfo, env)) {
            return jsonResponse({ error: 'Untrusted request origin' }, 403, corsHeaders, NO_STORE_HEADERS);
          }
          if (!env?.TELEMETRY_DB) {
            return jsonResponse({ error: 'Database binding is not configured' }, 503, corsHeaders, NO_STORE_HEADERS);
          }
          const parsed = await readJsonWithLimit(request, 4_096);
          if (!parsed.ok) {
            return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders, NO_STORE_HEADERS);
          }
          const catalog = await resolveCatalog(env);
          const lifecycleMap = await resolveLifecycle(env);
          const res = await addKitItem(
            env.TELEMETRY_DB,
            sessionInfo.user,
            parsed.data?.abilityId,
            catalog,
            baseUrl,
            nowFn(),
            lifecycleMap
          );
          return jsonResponse(
            res.ok ? { kit: res.kit } : { error: res.error },
            res.status,
            corsHeaders,
            NO_STORE_HEADERS
          );
        }

        if (pathname === '/api/v1/kit/merge' && request.method === 'POST') {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            return jsonResponse({ error: 'Authentication required' }, 401, corsHeaders, NO_STORE_HEADERS);
          }
          if (!isTrustedCookieMutation(request, sessionInfo, env)) {
            return jsonResponse({ error: 'Untrusted request origin' }, 403, corsHeaders, NO_STORE_HEADERS);
          }
          if (!env?.TELEMETRY_DB) {
            return jsonResponse({ error: 'Database binding is not configured' }, 503, corsHeaders, NO_STORE_HEADERS);
          }
          const parsed = await readJsonWithLimit(request, 16_384);
          if (!parsed.ok) {
            return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders, NO_STORE_HEADERS);
          }
          const catalog = await resolveCatalog(env);
          const lifecycleMap = await resolveLifecycle(env);
          const res = await mergeKitItems(
            env.TELEMETRY_DB,
            sessionInfo.user,
            parsed.data?.abilityIds,
            catalog,
            baseUrl,
            nowFn(),
            lifecycleMap
          );
          return jsonResponse(
            res.ok ? { added: res.added, kit: res.kit } : { error: res.error },
            res.status,
            corsHeaders,
            NO_STORE_HEADERS
          );
        }

        const kitItemMatch = pathname.match(/^\/api\/v1\/kit\/items\/([a-z0-9-]+)$/);
        if (kitItemMatch && request.method === 'DELETE') {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            return jsonResponse({ error: 'Authentication required' }, 401, corsHeaders, NO_STORE_HEADERS);
          }
          if (!isTrustedCookieMutation(request, sessionInfo, env)) {
            return jsonResponse({ error: 'Untrusted request origin' }, 403, corsHeaders, NO_STORE_HEADERS);
          }
          if (!env?.TELEMETRY_DB) {
            return jsonResponse({ error: 'Database binding is not configured' }, 503, corsHeaders, NO_STORE_HEADERS);
          }
          const catalog = await resolveCatalog(env);
          const lifecycleMap = await resolveLifecycle(env);
          const res = await removeKitItem(
            env.TELEMETRY_DB,
            sessionInfo.user,
            kitItemMatch[1],
            catalog,
            baseUrl,
            nowFn(),
            lifecycleMap
          );
          return jsonResponse({ kit: res.kit }, res.status, corsHeaders, NO_STORE_HEADERS);
        }

        // Curated Starter Kits listing
        if (pathname === '/api/v1/kits' && request.method === 'GET') {
          const catalog = await resolveCatalog(env);
          const lifecycleMap = await resolveLifecycle(env);
          const kits = listStarterKits(catalog, baseUrl, lifecycleMap);
          return jsonResponse({ version: '1.0', kits }, 200, corsHeaders, {
            'cache-control': 'public, max-age=15',
          });
        }

        // Public shared Kit lookup (curated Starter Kits serve directly without D1)
        const publicKitMatch = pathname.match(/^\/api\/v1\/kits\/([a-zA-Z0-9-]+)$/);
        if (publicKitMatch && request.method === 'GET') {
          const cleanSlug = publicKitMatch[1].toLowerCase();
          if (!/^[a-z0-9-]{4,32}$/.test(cleanSlug)) {
            return jsonResponse({ error: 'Kit not found or private' }, 404, corsHeaders);
          }
          const isCurated = Boolean(getStarterKitBySlug(cleanSlug));
          if (!isCurated && !env?.TELEMETRY_DB) {
            return jsonResponse({ error: 'Database binding is not configured' }, 503, corsHeaders);
          }
          const catalog = await resolveCatalog(env);
          const lifecycleMap = await resolveLifecycle(env);
          const kit = await getPublicKitBySlug(
            env?.TELEMETRY_DB ?? null,
            cleanSlug,
            catalog,
            baseUrl,
            lifecycleMap
          );
          if (!kit) {
            return jsonResponse({ error: 'Kit not found or private' }, 404, corsHeaders);
          }
          return jsonResponse({ kit }, 200, corsHeaders, {
            'cache-control': isCurated ? 'public, max-age=60' : 'public, max-age=30',
          });
        }

        // Personal MCP Tokens (strictly browser session-auth only)
        if (pathname === '/api/v1/tokens' && (request.method === 'GET' || request.method === 'POST')) {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            return jsonResponse({ error: 'Authentication required' }, 401, corsHeaders, NO_STORE_HEADERS);
          }
          if (sessionInfo.authMethod !== 'session') {
            return jsonResponse(
              { error: 'Manage MCP tokens from your signed-in browser session at /account.' },
              403,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          if (request.method !== 'GET' && !isTrustedCookieMutation(request, sessionInfo, env)) {
            return jsonResponse({ error: 'Untrusted request origin' }, 403, corsHeaders, NO_STORE_HEADERS);
          }
          if (!env?.TELEMETRY_DB) {
            return jsonResponse({ error: 'Database binding is not configured' }, 503, corsHeaders, NO_STORE_HEADERS);
          }
          if (request.method === 'GET') {
            const tokens = await listPersonalMcpTokens(env.TELEMETRY_DB, sessionInfo.user);
            return jsonResponse({ tokens }, 200, corsHeaders, NO_STORE_HEADERS);
          }
          const raw = await readTextWithLimit(request, 4_096);
          if (!raw.ok) {
            return jsonResponse({ error: raw.error }, raw.status, corsHeaders, NO_STORE_HEADERS);
          }
          let body = {};
          if (raw.text.trim().length > 0) {
            try {
              body = JSON.parse(raw.text);
            } catch {
              return jsonResponse({ error: 'Invalid JSON body' }, 400, corsHeaders, NO_STORE_HEADERS);
            }
          }
          const res = await createPersonalMcpToken(
            env.TELEMETRY_DB,
            sessionInfo.user,
            body?.name,
            nowFn()
          );
          return jsonResponse(
            res.ok ? { token: res.tokenRecord } : { error: res.error },
            res.status,
            corsHeaders,
            NO_STORE_HEADERS
          );
        }

        const tokenDelMatch = pathname.match(/^\/api\/v1\/tokens\/([a-zA-Z0-9-]+)$/);
        if (tokenDelMatch && request.method === 'DELETE') {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            return jsonResponse({ error: 'Authentication required' }, 401, corsHeaders, NO_STORE_HEADERS);
          }
          if (sessionInfo.authMethod !== 'session') {
            return jsonResponse(
              { error: 'Revoke MCP tokens from your signed-in browser session at /account.' },
              403,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          if (!isTrustedCookieMutation(request, sessionInfo, env)) {
            return jsonResponse({ error: 'Untrusted request origin' }, 403, corsHeaders, NO_STORE_HEADERS);
          }
          if (!env?.TELEMETRY_DB) {
            return jsonResponse({ error: 'Database binding is not configured' }, 503, corsHeaders, NO_STORE_HEADERS);
          }
          const res = await revokePersonalMcpToken(
            env.TELEMETRY_DB,
            sessionInfo.user,
            tokenDelMatch[1],
            nowFn()
          );
          return jsonResponse(
            res.ok ? { ok: true, revokedId: res.revokedId } : { error: res.error },
            res.status,
            corsHeaders,
            NO_STORE_HEADERS
          );
        }

        // In-app Submissions (browser session required for D1 write / GitHub API handoff)
        if (pathname === '/api/v1/submissions' && request.method === 'POST') {
          const normIp = normalizeClientIp(request.headers.get('cf-connecting-ip'));
          const rate = submissionLimiter.check(`submissions:${normIp}`);
          if (!rate.allowed) {
            return jsonResponse(
              { error: 'Too many submissions right now. Please try again in a minute.' },
              429,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          const raw = await readTextWithLimit(request, MAX_SUBMISSION_BYTES);
          if (!raw.ok) {
            return jsonResponse({ error: raw.error }, raw.status, corsHeaders, NO_STORE_HEADERS);
          }

          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            let fallbackIssueUrl = null;
            try {
              const checked = validateSubmissionCandidate(JSON.parse(raw.text));
              if (checked.ok) fallbackIssueUrl = checked.fallback.url;
            } catch {}
            return jsonResponse(
              {
                error: 'Sign in with GitHub or Google to submit directly, or open the pre-filled GitHub issue.',
                ...(fallbackIssueUrl ? { fallbackIssueUrl } : {}),
              },
              401,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          if (sessionInfo.authMethod !== 'session') {
            return jsonResponse(
              { error: 'Submit repositories from your signed-in browser session at /submit.' },
              403,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          if (!isTrustedCookieMutation(request, sessionInfo, env)) {
            return jsonResponse({ error: 'Untrusted request origin' }, 403, corsHeaders, NO_STORE_HEADERS);
          }

          if (env?.TELEMETRY_DB) {
            const userLimit = await checkDurableRateLimit(
              env.TELEMETRY_DB,
              `sub:user:${sessionInfo.user.id}`,
              { windowMs: 3_600_000, maxRequests: 5, nowMs: nowFn() }
            );
            if (!userLimit.allowed) {
              return jsonResponse(
                { error: 'Hourly submission limit reached (5/hour). Please try again later.' },
                429,
                corsHeaders,
                NO_STORE_HEADERS
              );
            }
          }

          const catalog = await resolveCatalog(env);
          const res = await createSubmission(request, env, {
            user: sessionInfo.user,
            catalog,
            fetchImpl: fetchFn,
            nowMs: nowFn(),
            rawText: raw.text,
          });
          return jsonResponse(res.body, res.status, corsHeaders, NO_STORE_HEADERS);
        }

        if (pathname === '/api/v1/submissions' && request.method === 'GET') {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            return jsonResponse({ error: 'Authentication required' }, 401, corsHeaders, NO_STORE_HEADERS);
          }
          if (sessionInfo.authMethod !== 'session') {
            return jsonResponse(
              { error: 'View submissions from your signed-in browser session at /account.' },
              403,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          if (!env?.TELEMETRY_DB) {
            return jsonResponse({ error: 'Database binding is not configured' }, 503, corsHeaders, NO_STORE_HEADERS);
          }
          const submissions = await listUserSubmissions(env.TELEMETRY_DB, sessionInfo.user);
          return jsonResponse({ submissions }, 200, corsHeaders, NO_STORE_HEADERS);
        }

        if (pathname === '/api/v1/catalog.json' && request.method === 'GET') {
          const catalog = await resolveCatalog(env);
          const lifecycleMap = await resolveLifecycle(env);
          return jsonResponse(filterActiveCatalog(catalog, lifecycleMap), 200, corsHeaders, {
            'cache-control': 'public, max-age=15',
          });
        }

        if (pathname === '/api/v1/lifecycle' && request.method === 'GET') {
          const catalog = await resolveCatalog(env);
          const lifecycleMap = await resolveLifecycle(env);
          return jsonResponse(
            {
              generatedAt: new Date(nowFn()).toISOString(),
              overrides: serializePublicLifecycleOverrides(catalog, lifecycleMap),
            },
            200,
            corsHeaders,
            { 'cache-control': 'public, max-age=15' }
          );
        }

        if (pathname === '/api/v1/tombstones' && request.method === 'GET') {
          const lifecycleMap = await resolveLifecycle(env);
          const rawLimit = Number(url.searchParams.get('limit') ?? '50');
          const rawOffset = Number(url.searchParams.get('offset') ?? '0');
          const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(200, rawLimit) : 50;
          const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
          return jsonResponse(
            {
              generatedAt: new Date(nowFn()).toISOString(),
              ...listPublicTombstones(lifecycleMap, { limit, offset }),
            },
            200,
            corsHeaders,
            { 'cache-control': 'public, max-age=15' }
          );
        }

        if (pathname === '/api/v1/search' && request.method === 'GET') {
          const rawQuery = url.searchParams.get('q') ?? '';
          const category = url.searchParams.get('category') ?? '';
          const type = (url.searchParams.get('type') ?? '').trim();
          const platform = url.searchParams.get('platform') ?? '';
          if (type && !COMPONENT_TYPES.includes(type)) {
            return jsonResponse(
              { error: `type must be one of: ${COMPONENT_TYPES.join(', ')}` },
              400,
              corsHeaders
            );
          }
          const rawLimit = Number(url.searchParams.get('limit') ?? '20');
          const rawOffset = Number(url.searchParams.get('offset') ?? '0');
          const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(50, rawLimit) : 20;
          const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
          const lifecycleMap = await resolveLifecycle(env);

          if (isD1FtsEnabled(env)) {
            const ftsRes = await searchCatalogFts(env.TELEMETRY_DB, {
              query: rawQuery.slice(0, 200),
              category,
              type,
              platform,
              limit,
              offset,
              lifecycleMap,
            });
            return jsonResponse(
              {
                source: ftsRes.source,
                totalMatches: ftsRes.totalMatches,
                returned: ftsRes.returned,
                limit,
                offset,
                items: ftsRes.items,
              },
              200,
              corsHeaders,
              { 'cache-control': 'public, max-age=15' }
            );
          }

          const catalog = await resolveCatalog(env);
          const activeCatalog = filterActiveCatalog(catalog, lifecycleMap);
          const q = rawQuery.trim().slice(0, 200).toLowerCase();
          const cat = category.trim().toLowerCase();
          const plat = platform.trim().toLowerCase();
          const matched = (activeCatalog.items || []).filter((item) => {
            if (type && item.type !== type) return false;
            if (cat && String(item.storefront?.category || '').toLowerCase() !== cat) return false;
            if (plat && !isCompatibleWithPlatform(item, plat)) return false;
            if (!q) return true;
            const hay = [
              item.id,
              item.type,
              item.storefront?.displayName ?? '',
              item.storefront?.category ?? '',
              item.storefront?.tagline ?? '',
              item.storefront?.plainSummary ?? '',
              ...(item.storefront?.tags ?? []),
              item.source?.repo ?? '',
              item.source?.vendor ?? '',
            ]
              .join(' ')
              .toLowerCase();
            return hay.includes(q);
          });
          const sliced = matched.slice(offset, offset + limit);
          return jsonResponse(
            {
              source: 'catalog-json',
              totalMatches: matched.length,
              returned: sliced.length,
              limit,
              offset,
              items: sliced,
            },
            200,
            corsHeaders,
            { 'cache-control': 'public, max-age=15' }
          );
        }

        // Runtime-suppressed per-ability API, bundle, page, and short-doc routes
        const isGetOrHead = request.method === 'GET' || request.method === 'HEAD';
        const isHead = request.method === 'HEAD';
        const cleanBaseOrigin = baseUrl.replace(/\/+$/, '');
        let baseUrlOrigin = null;
        try {
          baseUrlOrigin = new URL(cleanBaseOrigin).origin;
        } catch {
          baseUrlOrigin = null;
        }
        const isSameBaseOrigin = Boolean(baseUrlOrigin && baseUrlOrigin === url.origin);

        const sendTombstoneResult = (res) => {
          if (res.redirectLocation) {
            return new Response(null, {
              status: res.status,
              headers: {
                ...SECURITY_HEADERS,
                ...corsHeaders,
                ...(res.extraHeaders || {}),
                location: res.redirectLocation,
              },
            });
          }
          const extraHeaders = {
            ...NO_STORE_HEADERS,
            ...(res.extraHeaders || {}),
            'content-type': res.contentType || 'application/json; charset=utf-8',
          };
          if (isHead) {
            return emptyResponse(res.status, corsHeaders, extraHeaders);
          }
          const serialized =
            typeof res.body === 'string' ? res.body : JSON.stringify(res.body, null, 2);
          return new Response(serialized, {
            status: res.status,
            headers: {
              ...SECURITY_HEADERS,
              ...corsHeaders,
              ...extraHeaders,
            },
          });
        };

        const abilityApiMatch = pathname.match(/^\/api\/v1\/abilities\/([a-z0-9][a-z0-9-]{1,62}[a-z0-9])\.json$/);
        if (abilityApiMatch && isGetOrHead) {
          const id = abilityApiMatch[1];
          const catalog = await resolveCatalog(env);
          const lifecycleMap = await resolveLifecycle(env);
          const item = (catalog.items || []).find((entry) => entry.id === id) ?? null;
          const tombstoneRes = await resolveTombstoneOrRedirect({
            id,
            catalogItem: item,
            lifecycleMap,
            db: env?.TELEMETRY_DB ?? null,
            routeKind: 'api',
            baseOrigin: cleanBaseOrigin,
          });
          if (tombstoneRes) return sendTombstoneResult(tombstoneRes);
          const lc = resolveAbilityLifecycle(id, item, lifecycleMap);
          const advice = buildLifecycleAdvice(lc);
          if (!item) {
            return isHead
              ? emptyResponse(404, corsHeaders)
              : jsonResponse({ error: 'Ability not found' }, 404, corsHeaders);
          }
          return isHead
            ? emptyResponse(200, corsHeaders, { 'cache-control': 'public, max-age=15' })
            : jsonResponse(
                {
                  version: catalog.version,
                  generatedAt: catalog.generatedAt,
                  status: lc.state,
                  ...(lc.state === 'drift-hold'
                    ? {
                        lifecycle: {
                          state: 'drift-hold',
                          reason: lc.reason,
                          effectiveAt: lc.effectiveAt,
                          heldCommit: lc.heldCommit,
                          advice,
                        },
                      }
                    : {}),
                  ability: item,
                },
                200,
                corsHeaders,
                { 'cache-control': 'public, max-age=15' }
              );
        }

        const bundleMatch = pathname.match(/^\/bundles\/([a-z0-9][a-z0-9-]{1,62}[a-z0-9])\.(skill|zip|mcpb)$/);
        if (bundleMatch && isGetOrHead) {
          const [, id, ext] = bundleMatch;
          const catalog = await resolveCatalog(env);
          const lifecycleMap = await resolveLifecycle(env);
          const item = (catalog.items || []).find((entry) => entry.id === id) ?? null;
          const tombstoneRes = await resolveTombstoneOrRedirect({
            id,
            catalogItem: item,
            lifecycleMap,
            db: env?.TELEMETRY_DB ?? null,
            routeKind: 'bundle',
            ext,
            baseOrigin: cleanBaseOrigin,
          });
          if (tombstoneRes) return sendTombstoneResult(tombstoneRes);
          if (!item) {
            return isHead
              ? emptyResponse(404, corsHeaders)
              : jsonResponse({ error: 'Bundle not found' }, 404, corsHeaders);
          }
          if (isR2BundlesEnabled(env)) {
            return serveR2Bundle(request, env, {
              item,
              id,
              ext,
              corsHeaders,
              securityHeaders: SECURITY_HEADERS,
            });
          }
          if (isSameBaseOrigin) {
            if (env?.ASSETS?.fetch) {
              return env.ASSETS.fetch(request);
            }
            return isHead
              ? emptyResponse(404, corsHeaders)
              : jsonResponse(
                  { error: 'Bundle asset is served from the Skilltome storefront origin.' },
                  404,
                  corsHeaders
                );
          }
          return new Response(null, {
            status: 302,
            headers: {
              ...SECURITY_HEADERS,
              ...corsHeaders,
              'cache-control': 'public, max-age=60',
              location: `${cleanBaseOrigin}/bundles/${encodeURIComponent(id)}.${ext}`,
            },
          });
        }

        const abilityPageMatch = pathname.match(/^\/ability\/([a-z0-9][a-z0-9-]{1,62}[a-z0-9])\/?$/);
        if (abilityPageMatch && isGetOrHead) {
          const id = abilityPageMatch[1];
          const catalog = await resolveCatalog(env);
          const lifecycleMap = await resolveLifecycle(env);
          const item = (catalog.items || []).find((entry) => entry.id === id) ?? null;
          const tombstoneRes = await resolveTombstoneOrRedirect({
            id,
            catalogItem: item,
            lifecycleMap,
            db: env?.TELEMETRY_DB ?? null,
            routeKind: 'page',
            baseOrigin: cleanBaseOrigin,
            acceptHeader: request.headers.get('accept') || '',
          });
          if (tombstoneRes) return sendTombstoneResult(tombstoneRes);
          if (!item) {
            return isHead
              ? emptyResponse(404, corsHeaders)
              : jsonResponse({ error: 'Ability not found' }, 404, corsHeaders);
          }
          if (isSameBaseOrigin) {
            if (env?.ASSETS?.fetch) {
              return env.ASSETS.fetch(request);
            }
            return isHead
              ? emptyResponse(404, corsHeaders)
              : jsonResponse(
                  { error: 'Ability page is served from the Skilltome storefront origin.' },
                  404,
                  corsHeaders
                );
          }
          return new Response(null, {
            status: 302,
            headers: {
              ...SECURITY_HEADERS,
              ...corsHeaders,
              'cache-control': 'public, max-age=60',
              location: `${cleanBaseOrigin}/ability/${encodeURIComponent(id)}`,
            },
          });
        }

        const shortDocMatch = pathname.match(/^\/s\/([a-z0-9][a-z0-9-]{1,62}[a-z0-9])$/);
        if (shortDocMatch && isGetOrHead) {
          const id = shortDocMatch[1];
          const catalog = await resolveCatalog(env);
          const lifecycleMap = await resolveLifecycle(env);
          const item = (catalog.items || []).find((entry) => entry.id === id) ?? null;
          const tombstoneRes = await resolveTombstoneOrRedirect({
            id,
            catalogItem: item,
            lifecycleMap,
            db: env?.TELEMETRY_DB ?? null,
            routeKind: 'short',
            baseOrigin: cleanBaseOrigin,
          });
          if (tombstoneRes) return sendTombstoneResult(tombstoneRes);
          if (!item) {
            return new Response(isHead ? null : 'Not found\n', {
              status: 404,
              headers: {
                ...SECURITY_HEADERS,
                ...corsHeaders,
                'content-type': 'text/plain; charset=utf-8',
              },
            });
          }
          if (isHead) {
            return emptyResponse(200, corsHeaders, {
              'cache-control': 'public, max-age=15',
              'content-type': 'text/plain; charset=utf-8',
            });
          }
          const fetchedDoc = await loadShortDocForAbility(item, baseUrl, url.origin);
          const rawDoc =
            typeof fetchedDoc === 'string' && fetchedDoc.trim().length > 0
              ? fetchedDoc
              : renderFallbackShortDoc(item, baseUrl);
          return new Response(rawDoc, {
            status: 200,
            headers: {
              ...SECURITY_HEADERS,
              ...corsHeaders,
              'cache-control': 'public, max-age=15',
              'content-type': 'text/plain; charset=utf-8',
            },
          });
        }

        // --- Strictly Admin-Token-Authenticated Internal Lifecycle & Kill Switch API ---
        if (pathname.startsWith('/api/v1/admin/')) {
          const authCheck = await verifyAdminBearerToken(request, env);
          if (!authCheck.ok) {
            return jsonResponse(
              { error: authCheck.error },
              authCheck.status,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          if (!env?.TELEMETRY_DB) {
            return jsonResponse(
              { error: 'Database binding is not configured' },
              503,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          if (pathname === '/api/v1/admin/config/auto-merge' && request.method === 'GET') {
            const autoMergeEnabled = await isAutoMergeEnabled(env.TELEMETRY_DB);
            return jsonResponse({ autoMergeEnabled }, 200, corsHeaders, NO_STORE_HEADERS);
          }
          if (pathname === '/api/v1/admin/config/auto-merge' && request.method === 'PUT') {
            const parsed = await readJsonWithLimit(request, 1_024);
            if (!parsed.ok) {
              return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders, NO_STORE_HEADERS);
            }
            const res = await setAutoMergeEnabled(env.TELEMETRY_DB, parsed.data?.enabled, nowFn());
            return jsonResponse(
              res.ok ? res : { error: res.error },
              res.status,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          if (pathname === '/api/v1/admin/lifecycle' && request.method === 'GET') {
            const map = await loadLifecycleMap(env.TELEMETRY_DB, { nowMs: nowFn(), ttlMs: 0 });
            return jsonResponse({ items: [...map.values()] }, 200, corsHeaders, NO_STORE_HEADERS);
          }
          const adminLcMatch = pathname.match(/^\/api\/v1\/admin\/lifecycle\/([a-z0-9][a-z0-9-]{1,62}[a-z0-9])$/);
          if (adminLcMatch && request.method === 'PUT') {
            const parsed = await readJsonWithLimit(request, 4_096);
            if (!parsed.ok) {
              return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders, NO_STORE_HEADERS);
            }
            const res = await setAbilityLifecycle(env.TELEMETRY_DB, {
              abilityId: adminLcMatch[1],
              state: parsed.data?.state,
              reason: parsed.data?.reason,
              supersededBy: parsed.data?.supersededBy,
              heldCommit: parsed.data?.heldCommit,
              nowMs: nowFn(),
            });
            if (res.ok) {
              invalidateLifecycleCache();
            }
            return jsonResponse(
              res.ok ? res : { error: res.error },
              res.status,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          if (pathname === '/api/v1/admin/budget' && request.method === 'GET') {
            const snapshot = await getD1BudgetSnapshot(env.TELEMETRY_DB, nowFn());
            return jsonResponse(snapshot, 200, corsHeaders, NO_STORE_HEADERS);
          }
          if (pathname === '/api/v1/admin/budget/record' && request.method === 'POST') {
            const parsed = await readJsonWithLimit(request, 2_048);
            if (!parsed.ok) {
              return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders, NO_STORE_HEADERS);
            }
            const snapshot = await recordD1BudgetUsage(env.TELEMETRY_DB, parsed.data, nowFn());
            return jsonResponse(snapshot, 200, corsHeaders, NO_STORE_HEADERS);
          }
          if (pathname === '/api/v1/admin/quota/consume' && request.method === 'POST') {
            const parsed = await readJsonWithLimit(request, 1_024);
            if (!parsed.ok) {
              return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders, NO_STORE_HEADERS);
            }
            const quotaKey = typeof parsed.data?.quotaKey === 'string' ? parsed.data.quotaKey.trim() : '';
            if (!/^[a-z0-9:._-]{3,80}$/i.test(quotaKey)) {
              return jsonResponse({ error: 'Invalid quotaKey' }, 400, corsHeaders, NO_STORE_HEADERS);
            }
            const rawLimit = Number(parsed.data?.limit ?? 50);
            const cappedLimit = Number.isInteger(rawLimit) && rawLimit >= 0 ? Math.min(500, rawLimit) : 50;
            const res = await checkAndIncrementQuota(env.TELEMETRY_DB, quotaKey, cappedLimit, nowFn());
            return jsonResponse(res, res.allowed ? 200 : 429, corsHeaders, NO_STORE_HEADERS);
          }
          if (pathname === '/api/v1/admin/catalog/sync' && request.method === 'POST') {
            const parsed = await readJsonWithLimit(request, 4_000_000);
            if (!parsed.ok) {
              return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders, NO_STORE_HEADERS);
            }
            if (!parsed.data || !Array.isArray(parsed.data.items)) {
              return jsonResponse(
                { error: 'Expected JSON body with items[] array.' },
                400,
                corsHeaders,
                NO_STORE_HEADERS
              );
            }
            const res = await syncCatalogToD1(env.TELEMETRY_DB, parsed.data, {
              nowMs: nowFn(),
              allowEmpty: parsed.data?.allowEmpty === true,
            });
            return jsonResponse(res, res.ok ? 200 : (res.status || 400), corsHeaders, NO_STORE_HEADERS);
          }
          return jsonResponse({ error: 'Not found' }, 404, corsHeaders, NO_STORE_HEADERS);
        }

        // --- OAuth 2.1 Discovery Metadata (RFC 9728 & RFC 8414) ---
        if (
          (pathname === '/.well-known/oauth-protected-resource' ||
            pathname === '/.well-known/oauth-protected-resource/mcp' ||
            pathname === '/.well-known/oauth-protected-resource/mcp/personal') &&
          request.method === 'GET'
        ) {
          const resourcePath =
            pathname === '/.well-known/oauth-protected-resource/mcp' ? '/mcp' : '/mcp/personal';
          return jsonResponse(
            getProtectedResourceMetadata(mcpBaseUrl, resourcePath, baseUrl),
            200,
            corsHeaders,
            { 'cache-control': 'public, max-age=3600' }
          );
        }

        if (pathname === '/.well-known/oauth-authorization-server' && request.method === 'GET') {
          return jsonResponse(getAuthorizationServerMetadata(mcpBaseUrl), 200, corsHeaders, {
            'cache-control': 'public, max-age=3600',
          });
        }

        // --- OAuth 2.1 Protocol Endpoints (RFC 7591 DCR, Authorize, Token, Revoke) ---
        if (pathname === '/oauth/register' && request.method === 'POST') {
          const nowMs = nowFn();
          const hourTag = new Date(nowMs).toISOString().slice(0, 13);
          const dayTag = formatUtcDay(nowMs);
          const regIpKey = await stableClientBucketKey(
            request.headers.get('cf-connecting-ip'),
            env?.BETTER_AUTH_SECRET || getIsolateSalt(),
            'dcr',
            hourTag
          );
          if (env?.TELEMETRY_DB) {
            const rl = await checkDurableRateLimit(env.TELEMETRY_DB, regIpKey, {
              windowMs: 3_600_000,
              maxRequests: 10,
              nowMs,
            });
            if (!rl.allowed) {
              return jsonResponse(
                { error: 'slow_down', error_description: 'Too many client registrations. Retry later.' },
                429,
                corsHeaders,
                { 'retry-after': '600', ...NO_STORE_HEADERS }
              );
            }
          }
          const parsed = await readJsonWithLimit(request, 16_384);
          if (!parsed.ok) {
            return jsonResponse(
              { error: 'invalid_client_metadata', error_description: parsed.error },
              parsed.status,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          const res = await registerOAuthClient(env?.TELEMETRY_DB, parsed.data, nowMs, {
            beforeInsert: env?.TELEMETRY_DB
              ? async () => {
                  const globalRl = await checkDurableRateLimit(env.TELEMETRY_DB, `global:dcr_day:${dayTag}`, {
                    windowMs: 86_400_000,
                    maxRequests: 200,
                    nowMs,
                  });
                  if (!globalRl.allowed) {
                    return {
                      ok: false,
                      status: 429,
                      body: { error: 'slow_down', error_description: 'Daily client registration capacity reached. Retry later.' },
                    };
                  }
                  return { ok: true };
                }
              : null,
          });
          return jsonResponse(res.body, res.status, corsHeaders, {
            ...(res.status === 429 ? { 'retry-after': '600' } : {}),
            ...NO_STORE_HEADERS,
          });
        }

        if (pathname === '/oauth/authorize' && request.method === 'GET') {
          if (!env?.TELEMETRY_DB) {
            return jsonResponse({ error: 'server_error', error_description: 'Database unavailable' }, 503, corsHeaders, NO_STORE_HEADERS);
          }
          const nowMs = nowFn();
          const checked = await validateAuthorizeParams(env.TELEMETRY_DB, url, mcpBaseUrl, {
            fetchImpl: fetchFn,
            nowMs,
            checkCimdRateLimit: makeCimdRateLimitCheck(request, env, nowMs),
          });
          if (!checked.ok) {
            return jsonResponse(
              { error: checked.error, error_description: checked.error_description },
              checked.status,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          const consentUrl = new URL(`${baseUrl.replace(/\/+$/, '')}/oauth/authorize`);
          for (const key of ['response_type', 'client_id', 'redirect_uri', 'scope', 'resource', 'code_challenge', 'code_challenge_method', 'state']) {
            const val = url.searchParams.get(key);
            if (val !== null) consentUrl.searchParams.set(key, val);
          }
          return new Response(null, {
            status: 302,
            headers: {
              ...SECURITY_HEADERS,
              ...NO_STORE_HEADERS,
              location: consentUrl.toString(),
            },
          });
        }

        if (pathname === '/oauth/token' && request.method === 'POST') {
          const tokIpKey = await ephemeralClientBucketKey(
            request.headers.get('cf-connecting-ip'),
            getIsolateSalt(),
            'otok'
          );
          if (!mcpLimiter.check(tokIpKey).allowed) {
            return jsonResponse(
              { error: 'slow_down', error_description: 'Rate limit exceeded' },
              429,
              corsHeaders,
              { 'retry-after': '60', ...NO_STORE_HEADERS }
            );
          }
          const raw = await readTextWithLimit(request, 16_384);
          if (!raw.ok) {
            return jsonResponse(
              { error: 'invalid_request', error_description: raw.error },
              raw.status,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          const ct = (request.headers.get('content-type') || '').toLowerCase();
          let params;
          if (ct.includes('application/json')) {
            try {
              params = JSON.parse(raw.text);
            } catch {
              return jsonResponse(
                { error: 'invalid_request', error_description: 'Invalid JSON body' },
                400,
                corsHeaders,
                NO_STORE_HEADERS
              );
            }
          } else {
            params = new URLSearchParams(raw.text);
          }
          const res = await exchangeOAuthToken(env?.TELEMETRY_DB, params, {
            mcpBaseUrl,
            nowMs: nowFn(),
          });
          return jsonResponse(res.body, res.status, corsHeaders, {
            ...(res.retryAfter ? { 'retry-after': String(res.retryAfter) } : {}),
            ...NO_STORE_HEADERS,
          });
        }

        if (pathname === '/oauth/revoke' && request.method === 'POST') {
          const revIpKey = await ephemeralClientBucketKey(
            request.headers.get('cf-connecting-ip'),
            getIsolateSalt(),
            'orev'
          );
          if (!mcpLimiter.check(revIpKey).allowed) {
            return jsonResponse(
              { error: 'slow_down', error_description: 'Rate limit exceeded' },
              429,
              corsHeaders,
              { 'retry-after': '60', ...NO_STORE_HEADERS }
            );
          }
          const raw = await readTextWithLimit(request, 8_192);
          if (!raw.ok) {
            return jsonResponse({ error: 'invalid_request' }, raw.status, corsHeaders, NO_STORE_HEADERS);
          }
          const ct = (request.headers.get('content-type') || '').toLowerCase();
          let token = '';
          let clientId = null;
          let clientSecret = null;
          if (ct.includes('application/json')) {
            try {
              const data = JSON.parse(raw.text);
              token = typeof data?.token === 'string' ? data.token : '';
              clientId = typeof data?.client_id === 'string' ? data.client_id : null;
              clientSecret = typeof data?.client_secret === 'string' ? data.client_secret : null;
            } catch {
              return jsonResponse({ error: 'invalid_request' }, 400, corsHeaders, NO_STORE_HEADERS);
            }
          } else {
            const sp = new URLSearchParams(raw.text);
            token = sp.get('token') || '';
            clientId = sp.get('client_id') || null;
            clientSecret = sp.get('client_secret') || null;
          }
          const revRes = await revokeOAuthToken(env?.TELEMETRY_DB, {
            token,
            clientId,
            clientSecret,
            nowMs: nowFn(),
          });
          return jsonResponse(revRes.body, revRes.status, corsHeaders, {
            ...(revRes.retryAfter ? { 'retry-after': String(revRes.retryAfter) } : {}),
            ...NO_STORE_HEADERS,
          });
        }

        // --- Private Browser OAuth Consent & Connected App Management ---
        if (pathname === '/api/v1/oauth/context' && request.method === 'GET') {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            return jsonResponse({ error: 'Authentication required' }, 401, corsHeaders, NO_STORE_HEADERS);
          }
          if (sessionInfo.authMethod !== 'session') {
            return jsonResponse({ error: 'Browser session required' }, 403, corsHeaders, NO_STORE_HEADERS);
          }
          if (!env?.TELEMETRY_DB) {
            return jsonResponse({ error: 'Database unavailable' }, 503, corsHeaders, NO_STORE_HEADERS);
          }
          const nowMs = nowFn();
          const checked = await validateAuthorizeParams(env.TELEMETRY_DB, url, mcpBaseUrl, {
            fetchImpl: fetchFn,
            nowMs,
            checkCimdRateLimit: makeCimdRateLimitCheck(request, env, nowMs),
          });
          if (!checked.ok) {
            return jsonResponse(
              { error: checked.error_description || checked.error },
              checked.status,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          let redirectHost = checked.params.redirectUri;
          try {
            const parsedUri = new URL(checked.params.redirectUri);
            redirectHost = parsedUri.host || parsedUri.protocol;
          } catch {}
          return jsonResponse(
            {
              clientId: checked.params.clientId,
              clientName: checked.params.clientName,
              redirectHost,
              scope: checked.params.scope,
              scopes: checked.params.scopes,
              resource: checked.params.resource,
            },
            200,
            corsHeaders,
            NO_STORE_HEADERS
          );
        }

        if (pathname === '/api/v1/oauth/approve' && request.method === 'POST') {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            return jsonResponse({ error: 'Authentication required' }, 401, corsHeaders, NO_STORE_HEADERS);
          }
          if (sessionInfo.authMethod !== 'session') {
            return jsonResponse({ error: 'Browser session required' }, 403, corsHeaders, NO_STORE_HEADERS);
          }
          if (!isTrustedCookieMutation(request, sessionInfo, env)) {
            return jsonResponse({ error: 'Untrusted request origin' }, 403, corsHeaders, NO_STORE_HEADERS);
          }
          if (!env?.TELEMETRY_DB) {
            return jsonResponse({ error: 'Database unavailable' }, 503, corsHeaders, NO_STORE_HEADERS);
          }
          const parsed = await readJsonWithLimit(request, 8_192);
          if (!parsed.ok) {
            return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders, NO_STORE_HEADERS);
          }
          const nowMs = nowFn();
          const checked = await validateAuthorizeParams(env.TELEMETRY_DB, parsed.data, mcpBaseUrl, {
            fetchImpl: fetchFn,
            nowMs,
            checkCimdRateLimit: makeCimdRateLimitCheck(request, env, nowMs),
          });
          if (!checked.ok) {
            return jsonResponse(
              { error: checked.error_description || checked.error },
              checked.status,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          if (parsed.data?.decision !== 'approve') {
            return jsonResponse(
              {
                redirectUrl: buildOAuthRedirectUrl(checked.params.redirectUri, {
                  error: 'access_denied',
                  error_description: 'The user declined this connection.',
                  state: checked.params.state || undefined,
                }),
              },
              200,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          const code = await issueAuthorizationCode(env.TELEMETRY_DB, {
            clientId: checked.params.clientId,
            userId: sessionInfo.user.id,
            redirectUri: checked.params.redirectUri,
            scope: checked.params.scope,
            resource: checked.params.resource,
            codeChallenge: checked.params.codeChallenge,
            nowMs: nowFn(),
          });
          return jsonResponse(
            {
              redirectUrl: buildOAuthRedirectUrl(checked.params.redirectUri, {
                code,
                state: checked.params.state || undefined,
              }),
            },
            200,
            corsHeaders,
            NO_STORE_HEADERS
          );
        }

        if (pathname === '/api/v1/oauth/grants' && request.method === 'GET') {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            return jsonResponse({ error: 'Authentication required' }, 401, corsHeaders, NO_STORE_HEADERS);
          }
          if (sessionInfo.authMethod !== 'session') {
            return jsonResponse({ error: 'Browser session required' }, 403, corsHeaders, NO_STORE_HEADERS);
          }
          if (!env?.TELEMETRY_DB) {
            return jsonResponse({ error: 'Database unavailable' }, 503, corsHeaders, NO_STORE_HEADERS);
          }
          const grants = await listUserOAuthGrants(env.TELEMETRY_DB, sessionInfo.user.id, nowFn());
          return jsonResponse({ grants }, 200, corsHeaders, NO_STORE_HEADERS);
        }

        if (pathname.startsWith('/api/v1/oauth/grants/') && request.method === 'DELETE') {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            return jsonResponse({ error: 'Authentication required' }, 401, corsHeaders, NO_STORE_HEADERS);
          }
          if (sessionInfo.authMethod !== 'session') {
            return jsonResponse({ error: 'Browser session required' }, 403, corsHeaders, NO_STORE_HEADERS);
          }
          if (!isTrustedCookieMutation(request, sessionInfo, env)) {
            return jsonResponse({ error: 'Untrusted request origin' }, 403, corsHeaders, NO_STORE_HEADERS);
          }
          if (!env?.TELEMETRY_DB) {
            return jsonResponse({ error: 'Database unavailable' }, 503, corsHeaders, NO_STORE_HEADERS);
          }
          let grantId = '';
          try {
            grantId = decodeURIComponent(pathname.slice('/api/v1/oauth/grants/'.length));
          } catch {
            return jsonResponse({ error: 'Invalid grant id' }, 400, corsHeaders, NO_STORE_HEADERS);
          }
          if (!grantId || grantId.includes('/')) {
            return jsonResponse({ error: 'Invalid grant id' }, 400, corsHeaders, NO_STORE_HEADERS);
          }
          const revoked = await revokeUserOAuthGrant(
            env.TELEMETRY_DB,
            sessionInfo.user.id,
            grantId,
            nowFn()
          );
          if (!revoked) {
            return jsonResponse({ error: 'Connected app not found' }, 404, corsHeaders, NO_STORE_HEADERS);
          }
          return jsonResponse({ revoked: true, id: grantId }, 200, corsHeaders, NO_STORE_HEADERS);
        }

        // --- Hosted MCP Endpoints (/mcp public+optional, /mcp/personal OAuth-first) ---
        if (pathname === '/mcp' || pathname === '/mcp/personal') {
          const isPersonalEndpoint = pathname === '/mcp/personal';
          const resourceMetaUrl = `${mcpBaseUrl.replace(/\/+$/, '')}/.well-known/oauth-protected-resource${pathname}`;
          const buildWwwAuth = (extra = '') =>
            `Bearer resource_metadata="${resourceMetaUrl}"${extra ? `, ${extra}` : ''}`;
          const startedAt = nowFn();
          const recordCall = (meta) => {
            if (!env?.TELEMETRY_DB) return;
            const logPromise = writeMcpCallLog(env.TELEMETRY_DB, {
              createdAt: startedAt,
              endpoint: pathname,
              httpMethod: request.method,
              rpcMethod: meta.rpcMethod ?? null,
              toolName: meta.toolName ?? null,
              authKind: meta.authKind ?? 'none',
              actorId: meta.actorId ?? null,
              clientLabel:
                meta.clientLabel ??
                classifyUserAgent(request.headers.get('user-agent')),
              protocolVersion:
                meta.protocolVersion ??
                request.headers.get('mcp-protocol-version') ??
                null,
              status: meta.status,
              outcome: meta.outcome,
              durationMs: Math.max(0, nowFn() - startedAt),
            });
            if (ctx?.waitUntil) {
              ctx.waitUntil(logPromise);
            } else {
              return logPromise;
            }
          };

          if (request.method === 'DELETE' || request.method === 'PUT' || request.method === 'PATCH') {
            await recordCall({ status: 405, outcome: 'method_not_allowed' });
            return jsonResponse(
              { error: { code: 'method_not_allowed', message: 'Stateless Streamable HTTP accepts POST only.' } },
              405,
              corsHeaders,
              { allow: 'POST, OPTIONS' }
            );
          }

          if (request.method === 'GET') {
            if (isPersonalEndpoint) {
              const hasAuth = Boolean(request.headers.get('authorization'));
              let sess = null;
              try {
                if (hasAuth || hasBetterAuthSessionCookie(request.headers.get('cookie'))) {
                  sess = await resolveAuthenticatedUser(request, env, {
                    ...authOpts,
                    allowOAuth: true,
                    expectedResource: `${mcpBaseUrl.replace(/\/+$/, '')}${pathname}`,
                    nowMs: nowFn(),
                  });
                }
              } catch (err) {
                if (err?.isAuthStoreError) {
                  await recordCall({ status: 503, outcome: 'authorization_unavailable' });
                  return jsonResponse(
                    { error: { code: 'authorization_unavailable', message: 'Authentication store temporarily unavailable' } },
                    503,
                    corsHeaders,
                    NO_STORE_HEADERS
                  );
                }
                throw err;
              }
              if (!sess) {
                await recordCall({ status: 401, outcome: hasAuth ? 'invalid_token' : 'auth_required' });
                return jsonResponse(
                  { error: { code: hasAuth ? 'invalid_token' : 'auth_required', message: 'Authenticate with OAuth 2.1 or a personal Skilltome token.' } },
                  401,
                  corsHeaders,
                  { 'www-authenticate': buildWwwAuth(hasAuth ? 'error="invalid_token"' : ''), ...NO_STORE_HEADERS }
                );
              }
              await recordCall({ status: 405, outcome: 'sse_not_supported', authKind: sess.authMethod, actorId: sess.user.id });
              return jsonResponse(
                { error: { code: 'method_not_allowed', message: 'Server does not open GET SSE streams; use POST.' } },
                405,
                corsHeaders,
                { allow: 'POST, OPTIONS', ...NO_STORE_HEADERS }
              );
            }

            const accept = (request.headers.get('accept') || '').toLowerCase();
            if (accept.includes('text/event-stream')) {
              await recordCall({ status: 405, outcome: 'sse_not_supported' });
              return jsonResponse(
                { error: { code: 'method_not_allowed', message: 'Server does not open GET SSE streams; use POST.' } },
                405,
                corsHeaders,
                { allow: 'POST, OPTIONS' }
              );
            }
            await recordCall({ status: 200, outcome: 'discovery' });
            return jsonResponse(getMcpDiscovery(mcpBaseUrl), 200, corsHeaders);
          }

          if (request.method === 'POST') {
            const rawIp = request.headers.get('cf-connecting-ip');
            const ipKey = normalizeClientIp(rawIp);
            if (!mcpLimiter.check(`mcp:${ipKey}`).allowed) {
              await recordCall({ status: 429, outcome: 'rate_limited' });
              return jsonResponse(
                {
                  jsonrpc: '2.0',
                  id: null,
                  error: { code: -32000, message: 'Rate limit exceeded. Please retry shortly.' },
                },
                429,
                corsHeaders,
                { 'retry-after': '60' }
              );
            }

            const contentType = (request.headers.get('content-type') || '').toLowerCase();
            if (!contentType.includes('application/json')) {
              await recordCall({ status: 415, outcome: 'unsupported_media_type' });
              return jsonResponse(
                { error: { code: 'unsupported_media_type', message: 'Content-Type must be application/json' } },
                415,
                corsHeaders
              );
            }

            const protoHeader = request.headers.get('mcp-protocol-version');
            if (protoHeader && !MCP_SUPPORTED_PROTOCOL_VERSIONS.includes(protoHeader.trim())) {
              await recordCall({
                status: 400,
                outcome: 'unsupported_protocol',
                protocolVersion: protoHeader.trim(),
                rpcMethod: request.headers.get('mcp-method') || null,
              });
              return jsonResponse(
                {
                  error: {
                    code: 'unsupported_protocol',
                    message: `Unsupported MCP-Protocol-Version "${protoHeader.trim()}". Supported: ${MCP_SUPPORTED_PROTOCOL_VERSIONS.join(', ')}`,
                  },
                },
                400,
                corsHeaders
              );
            }

            const parsed = await readJsonWithLimit(request, 16_384);
            if (!parsed.ok) {
              await recordCall({ status: parsed.status, outcome: parsed.status === 413 ? 'payload_too_large' : 'parse_error' });
              return jsonResponse(
                {
                  jsonrpc: '2.0',
                  id: null,
                  error: { code: parsed.status === 413 ? -32600 : -32700, message: parsed.error },
                },
                parsed.status,
                corsHeaders
              );
            }

            const rpcPayload = parsed.data;
            const toolName =
              rpcPayload && !Array.isArray(rpcPayload) && rpcPayload.method === 'tools/call'
                ? rpcPayload.params?.name
                : null;
            const hasAuthHeader = Boolean(request.headers.get('authorization'));
            const needsAuth =
              isPersonalEndpoint ||
              PERSONAL_MCP_TOOLS.has(toolName) ||
              hasAuthHeader ||
              hasBetterAuthSessionCookie(request.headers.get('cookie')) ||
              typeof options.resolveAuth === 'function';

            let sessionInfo = null;
            let authFailReason = null;
            if (needsAuth) {
              try {
                sessionInfo = await resolveAuthenticatedUser(request, env, {
                  ...authOpts,
                  allowOAuth: true,
                  expectedResource: `${mcpBaseUrl.replace(/\/+$/, '')}${pathname}`,
                  nowMs: nowFn(),
                  onAuthFailure: (reason) => {
                    authFailReason = reason;
                  },
                });
              } catch (err) {
                if (err?.isAuthStoreError) {
                  await recordCall({
                    status: 503,
                    outcome: 'authorization_unavailable',
                    rpcMethod: rpcPayload?.method ?? null,
                    toolName,
                  });
                  return jsonResponse(
                    {
                      error: {
                        code: 'authorization_unavailable',
                        message: 'Authentication store temporarily unavailable. Please retry shortly.',
                      },
                    },
                    503,
                    corsHeaders,
                    NO_STORE_HEADERS
                  );
                }
                throw err;
              }

              if (!sessionInfo && hasAuthHeader) {
                if (!mcpBadTokenLimiter.check(`badtok:${ipKey}`).allowed) {
                  await recordCall({
                    status: 429,
                    outcome: 'bad_token_rate_limited',
                    rpcMethod: rpcPayload?.method ?? null,
                    toolName,
                  });
                  return jsonResponse(
                    {
                      jsonrpc: '2.0',
                      id: rpcPayload?.id ?? null,
                      error: { code: -32000, message: 'Too many invalid authentication attempts.' },
                    },
                    429,
                    corsHeaders,
                    { 'retry-after': '60' }
                  );
                }
                const outcome = authFailReason || 'invalid_token';
                await recordCall({
                  status: 401,
                  outcome,
                  authKind: 'bearer_rejected',
                  rpcMethod: rpcPayload?.method ?? null,
                  toolName,
                });
                return jsonResponse(
                  {
                    error: {
                      code: 'invalid_token',
                      message:
                        outcome === 'audience_mismatch'
                          ? 'Access token audience does not match this MCP endpoint.'
                          : 'Access token is invalid, expired, or revoked.',
                    },
                  },
                  401,
                  corsHeaders,
                  { 'www-authenticate': buildWwwAuth('error="invalid_token"'), ...NO_STORE_HEADERS }
                );
              }
            }

            if (isPersonalEndpoint && !sessionInfo) {
              await recordCall({
                status: 401,
                outcome: 'auth_required',
                rpcMethod: rpcPayload?.method ?? null,
                toolName,
              });
              return jsonResponse(
                {
                  error: {
                    code: 'auth_required',
                    message: 'Authentication required. Sign in via OAuth 2.1 or pass Authorization: Bearer st_live_...',
                  },
                },
                401,
                corsHeaders,
                { 'www-authenticate': buildWwwAuth(), ...NO_STORE_HEADERS }
              );
            }

            if (sessionInfo?.authMethod === 'session' && !isTrustedCookieMutation(request, sessionInfo, env)) {
              await recordCall({
                status: 403,
                outcome: 'untrusted_origin',
                authKind: 'session',
                actorId: sessionInfo.user.id,
                rpcMethod: rpcPayload?.method ?? null,
                toolName,
              });
              return jsonResponse(
                {
                  jsonrpc: '2.0',
                  id: rpcPayload?.id ?? null,
                  error: { code: -32600, message: 'Untrusted request origin' },
                },
                403,
                corsHeaders,
                NO_STORE_HEADERS
              );
            }

            const useFts = isD1FtsEnabled(env);
            const ftsOnlyTool =
              toolName === 'search_abilities' ||
              toolName === 'inspect_ability' ||
              toolName === 'list_categories';
            const catalog =
              useFts && ftsOnlyTool
                ? { version: '1.0', generatedAt: '', items: [] }
                : await resolveCatalog(env);
            const lifecycleMap = await resolveLifecycle(env);
            const mcpRes = await handleMcpRequest(rpcPayload, catalog, {
              baseUrl,
              mcpBaseUrl,
              authUser: sessionInfo?.user ?? null,
              authScopes: sessionInfo?.scopes ?? null,
              db: env?.TELEMETRY_DB ?? null,
              lifecycleMap,
              loadShortDoc: (item) => loadShortDocForAbility(item, baseUrl, url.origin),
              ...(useFts
                ? {
                    ftsSearch: (params) =>
                      searchCatalogFts(env.TELEMETRY_DB, { ...params, lifecycleMap }),
                    mirrorLookup: (id) => getAbilityFromMirror(env.TELEMETRY_DB, id),
                    mirrorCategories: ({ type }) =>
                      listCategoriesFromMirror(env.TELEMETRY_DB, { type, lifecycleMap }),
                  }
                : {}),
            });

            await recordCall({
              status: mcpRes.status,
              outcome: mcpRes.outcome,
              rpcMethod: mcpRes.rpcMethod,
              toolName: mcpRes.toolName,
              authKind: sessionInfo?.authMethod ?? 'none',
              actorId: sessionInfo ? sessionInfo.user.id : null,
              clientLabel: sessionInfo?.clientId ?? mcpRes.clientInfoName ?? null,
              protocolVersion: mcpRes.protocolVersion,
            });

            if (mcpRes.rpc === null) {
              return emptyResponse(202, corsHeaders);
            }
            const extraHeaders = {
              ...(sessionInfo ? NO_STORE_HEADERS : {}),
              ...(mcpRes.insufficientScope
                ? { 'www-authenticate': buildWwwAuth(`error="insufficient_scope", scope="${mcpRes.insufficientScope}"`) }
                : {}),
            };
            return jsonResponse(mcpRes.rpc, mcpRes.status, corsHeaders, extraHeaders);
          }
        }

        if (pathname === '/api/v1/telemetry/event' && request.method === 'POST') {
          const parsed = await readJsonWithLimit(request, 4_096);
          if (!parsed.ok) {
            return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);
          }
          const rateLimitKey = await ephemeralClientBucketKey(
            request.headers.get('cf-connecting-ip'),
            getIsolateSalt(),
            'tel'
          );
          const result = await handleTelemetryEvent(request, env, {
            rateLimiter,
            rateLimitKey,
            rawBody: parsed.data,
            resolveKnownAbilityIds: async () => {
              const catalog = await resolveCatalog(env);
              return Array.isArray(catalog.items)
                ? new Set(catalog.items.map((item) => item.id))
                : new Set();
            },
            now: options.now,
          });
          if (result.status === 204) {
            return emptyResponse(204, corsHeaders);
          }
          return jsonResponse(result.body, result.status, corsHeaders);
        }

        if (pathname === '/api/v1/telemetry/trending' && request.method === 'GET') {
          const origLimitParam = url.searchParams.get('limit');
          const requestedLimit = origLimitParam === null ? 10 : Number(origLimitParam);
          const fetchUrl = new URL(request.url);
          const canBackfill = Number.isInteger(requestedLimit) && requestedLimit >= 1 && requestedLimit <= 50;
          if (canBackfill) {
            fetchUrl.searchParams.set('limit', '50');
          }
          const result = await handleTelemetryTrending(
            canBackfill ? new Request(fetchUrl.toString(), { method: 'GET', headers: request.headers }) : request,
            env,
            { now: options.now }
          );
          if (result.status === 200 && Array.isArray(result.body?.items)) {
            const catalog = await resolveCatalog(env);
            const lifecycleMap = await resolveLifecycle(env);
            const byId = new Map((catalog.items || []).map((i) => [i.id, i]));
            result.body = {
              ...result.body,
              items: result.body.items
                .filter((row) => {
                  const lc = resolveAbilityLifecycle(row.abilityId, byId.get(row.abilityId) ?? null, lifecycleMap);
                  return !SUPPRESSED_STATES.has(lc.state);
                })
                .slice(0, canBackfill ? requestedLimit : result.body.items.length),
            };
          }
          return jsonResponse(
            result.body,
            result.status,
            corsHeaders,
            result.status === 200 ? { 'cache-control': 'public, max-age=15' } : {}
          );
        }

        return jsonResponse({ error: 'Not found' }, 404, corsHeaders);
      } catch (err) {
        const status = err && typeof err.status === 'number' ? err.status : 503;
        if (status >= 500) {
          console.error('Worker request error:', err);
        }
        return jsonResponse(
          {
            error:
              status >= 500
                ? 'Service temporarily unavailable'
                : err instanceof Error
                  ? err.message
                  : 'Request failed',
          },
          status,
          corsHeaders
        );
      }
      })();
      return appendSetCookies(response, pendingSetCookies);
    },
    async scheduled(event, env, ctx) {
      const work = handleCronTrigger(event, env, {
        runCleanup: runScheduledCleanup,
        resolveCatalog,
        nowMs: nowFn(),
      });
      if (ctx?.waitUntil) {
        ctx.waitUntil(work);
      } else {
        await work;
      }
    },
  };
}

const defaultHandler = createWorkerHandler();

export default {
  fetch(request, env, ctx) {
    return defaultHandler.fetch(request, env, ctx);
  },
  scheduled(event, env, ctx) {
    return defaultHandler.scheduled(event, env, ctx);
  },
};
