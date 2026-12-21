import { getStarterKitBySlug } from '@skilltome/schema';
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
import { getMcpDiscovery, handleMcpRpc } from './mcp.js';
import {
  MAX_SUBMISSION_BYTES,
  createSubmission,
  listUserSubmissions,
  validateSubmissionCandidate,
} from './submissions.js';
import {
  checkDurableRateLimit,
  createRateLimiter,
  ephemeralClientBucketKey,
  formatUtcDay,
  handleTelemetryEvent,
  handleTelemetryTrending,
  normalizeClientIp,
} from './telemetry.js';
import {
  createPersonalMcpToken,
  listPersonalMcpTokens,
  revokePersonalMcpToken,
} from './tokens.js';

const ALLOW_METHODS = 'GET, POST, PATCH, DELETE, OPTIONS';
const ALLOW_HEADERS =
  'Content-Type, Accept, Authorization, DNT, X-Skilltome-Do-Not-Track, Mcp-Session-Id, MCP-Protocol-Version';

const CATALOG_CACHE_TTL_MS = 120_000;
const CATALOG_FAILURE_BACKOFF_MS = 30_000;
const CATALOG_FETCH_TIMEOUT_MS = 10_000;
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
  if (pathname === '/api/v1/submissions' && method === 'GET') return true;
  return false;
}

function getCorsHeaders(request, env = {}, isPrivate = false) {
  const origin = request?.headers?.get('origin');
  if (origin && isTrustedOrigin(origin, env)) {
    return {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': ALLOW_METHODS,
      'access-control-allow-headers': ALLOW_HEADERS,
      vary: 'Origin',
    };
  }
  if (isPrivate) {
    return {
      'access-control-allow-methods': ALLOW_METHODS,
      'access-control-allow-headers': ALLOW_HEADERS,
      vary: 'Origin',
    };
  }
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': ALLOW_METHODS,
    'access-control-allow-headers': ALLOW_HEADERS,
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
  if (!db) return;
  const staleRateCutoff = nowMs - 86_400_000;
  const eventCutoffDay = formatUtcDay(nowMs - 30 * 86_400_000);
  const stmts = [
    db.prepare('DELETE FROM session WHERE expires_at < ?').bind(nowMs),
    db.prepare('DELETE FROM verification WHERE expires_at < ?').bind(nowMs),
    db.prepare('DELETE FROM rate_limit WHERE last_request < ?').bind(staleRateCutoff),
    db.prepare('DELETE FROM telemetry_events WHERE day < ?').bind(eventCutoffDay),
  ];
  try {
    if (typeof db.batch === 'function') {
      await db.batch(stmts);
    } else {
      for (const s of stmts) await s.run();
    }
  } catch (err) {
    console.error('Scheduled D1 cleanup error:', err);
  }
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
  const nowFn = options.now ?? (() => Date.now());
  const fetchFn = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const catalogCache = new Map();
  const catalogInFlight = new Map();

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
            signal: AbortSignal.timeout(CATALOG_FETCH_TIMEOUT_MS),
          });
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
      const authOpts = { resolveAuth: options.resolveAuth, ctx };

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
          if (request.method === 'GET') {
            const kit = await getUserKit(env.TELEMETRY_DB, sessionInfo.user, catalog, baseUrl);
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
            nowFn()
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
          const res = await addKitItem(
            env.TELEMETRY_DB,
            sessionInfo.user,
            parsed.data?.abilityId,
            catalog,
            baseUrl,
            nowFn()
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
          const res = await mergeKitItems(
            env.TELEMETRY_DB,
            sessionInfo.user,
            parsed.data?.abilityIds,
            catalog,
            baseUrl,
            nowFn()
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
          const res = await removeKitItem(
            env.TELEMETRY_DB,
            sessionInfo.user,
            kitItemMatch[1],
            catalog,
            baseUrl,
            nowFn()
          );
          return jsonResponse({ kit: res.kit }, res.status, corsHeaders, NO_STORE_HEADERS);
        }

        // Curated Starter Kits listing
        if (pathname === '/api/v1/kits' && request.method === 'GET') {
          const catalog = await resolveCatalog(env);
          const kits = listStarterKits(catalog, baseUrl);
          return jsonResponse({ version: '1.0', kits }, 200, corsHeaders, {
            'cache-control': 'public, max-age=60',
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
          const kit = await getPublicKitBySlug(
            env?.TELEMETRY_DB ?? null,
            cleanSlug,
            catalog,
            baseUrl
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
          return jsonResponse(catalog, 200, corsHeaders, {
            'cache-control': 'public, max-age=300',
          });
        }

        if (pathname === '/mcp' && request.method === 'GET') {
          return jsonResponse(getMcpDiscovery(mcpBaseUrl), 200, corsHeaders);
        }

        if (pathname === '/mcp' && request.method === 'POST') {
          const rawIp = request.headers.get('cf-connecting-ip');
          const ipKey = normalizeClientIp(rawIp);
          if (!mcpLimiter.check(`mcp:${ipKey}`).allowed) {
            return jsonResponse(
              {
                jsonrpc: '2.0',
                id: null,
                error: { code: -32000, message: 'Rate limit exceeded. Please retry shortly.' },
              },
              429,
              corsHeaders
            );
          }

          const parsed = await readJsonWithLimit(request, 16_384);
          if (!parsed.ok) {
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
            rpcPayload?.method === 'tools/call' ? rpcPayload?.params?.name : null;
          const needsAuth =
            PERSONAL_MCP_TOOLS.has(toolName) ||
            Boolean(request.headers.get('authorization')) ||
            hasBetterAuthSessionCookie(request.headers.get('cookie')) ||
            typeof options.resolveAuth === 'function';

          const catalog = await resolveCatalog(env);
          let sessionInfo = null;
          if (needsAuth) {
            sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
            if (!sessionInfo && request.headers.get('authorization')) {
              if (!mcpBadTokenLimiter.check(`badtok:${ipKey}`).allowed) {
                return jsonResponse(
                  {
                    jsonrpc: '2.0',
                    id: rpcPayload?.id ?? null,
                    error: { code: -32000, message: 'Too many invalid authentication attempts.' },
                  },
                  429,
                  corsHeaders
                );
              }
            }
          }

          if (sessionInfo?.authMethod === 'session' && !isTrustedCookieMutation(request, sessionInfo, env)) {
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
          const rpcResponse = await handleMcpRpc(rpcPayload, catalog, {
            baseUrl,
            mcpBaseUrl,
            authUser: sessionInfo?.user ?? null,
            db: env?.TELEMETRY_DB ?? null,
          });
          if (rpcResponse === null) {
            return emptyResponse(202, corsHeaders);
          }
          return jsonResponse(
            rpcResponse,
            200,
            corsHeaders,
            sessionInfo ? NO_STORE_HEADERS : {}
          );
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
          const result = await handleTelemetryTrending(request, env, {
            now: options.now,
          });
          return jsonResponse(
            result.body,
            result.status,
            corsHeaders,
            result.status === 200 ? { 'cache-control': 'public, max-age=60' } : {}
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
    },
    async scheduled(_event, env, ctx) {
      const work = runScheduledCleanup(env, nowFn());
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
