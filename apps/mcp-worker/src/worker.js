import { getStarterKitBySlug } from '@skilltome/schema';
import { createAuth, getEnabledProviders, isTrustedOrigin, resolveAuthenticatedUser } from './auth.js';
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
import { createSubmission, listUserSubmissions } from './submissions.js';
import {
  createRateLimiter,
  handleTelemetryEvent,
  handleTelemetryTrending,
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
const CATALOG_FETCH_TIMEOUT_MS = 10_000;

const NO_STORE_HEADERS = Object.freeze({
  'cache-control': 'no-store',
  pragma: 'no-cache',
});

function isPrivatePath(pathname, method) {
  if (pathname.startsWith('/api/auth/')) return true;
  if (pathname === '/api/v1/me') return true;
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

function withCors(response, corsHeaders) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(corsHeaders)) {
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
      ...corsHeaders,
      ...extraHeaders,
    },
  });
}

function emptyResponse(status = 204, corsHeaders = {}) {
  return new Response(null, {
    status,
    headers: { ...corsHeaders },
  });
}

function isTrustedCookieMutation(request, sessionInfo, env = {}) {
  if (sessionInfo?.authMethod !== 'session') return true;
  const origin = request.headers.get('origin');
  return Boolean(origin && isTrustedOrigin(origin, env));
}

/**
 * Creates a Cloudflare Worker fetch handler with optional injected dependencies
 * (catalog fixture, rate limiter, auth resolver, fetchImpl, clock) for deterministic testing.
 */
export function createWorkerHandler(options = {}) {
  const rateLimiter = options.rateLimiter ?? createRateLimiter({ windowMs: 60_000, maxRequests: 120 });
  const submissionLimiter =
    options.submissionLimiter ?? createRateLimiter({ windowMs: 60_000, maxRequests: 10 });
  const nowFn = options.now ?? (() => Date.now());
  const fetchFn = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const catalogCache = new Map();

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
      if (cached && now - cached.fetchedAt < CATALOG_CACHE_TTL_MS) {
        return cached.data;
      }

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
        catalogCache.set(cacheKey, { data, fetchedAt: now });
        return data;
      } catch (err) {
        if (cached) return cached.data;
        const wrapped = new Error(
          err instanceof Error ? err.message : 'Unable to fetch catalog upstream'
        );
        wrapped.status = 503;
        throw wrapped;
      }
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
        if (pathname === '/health' && request.method === 'GET') {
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
          const auth = createAuth(env);
          const authRes = await auth.handler(request);
          return withCors(authRes, { ...corsHeaders, ...NO_STORE_HEADERS });
        }

        // Current authenticated user
        if (pathname === '/api/v1/me' && request.method === 'GET') {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          return jsonResponse(
            sessionInfo
              ? { authenticated: true, user: sessionInfo.user, authMethod: sessionInfo.authMethod }
              : { authenticated: false, user: null },
            200,
            corsHeaders,
            NO_STORE_HEADERS
          );
        }

        // Cloud My Kit (authenticated)
        if (pathname === '/api/v1/kit' && (request.method === 'GET' || request.method === 'PATCH')) {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            return jsonResponse({ error: 'Authentication required' }, 401, corsHeaders, NO_STORE_HEADERS);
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
          let body;
          try {
            body = await request.json();
          } catch {
            return jsonResponse({ error: 'Invalid JSON body' }, 400, corsHeaders, NO_STORE_HEADERS);
          }
          const res = await updateKitSettings(
            env.TELEMETRY_DB,
            sessionInfo.user,
            body,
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
          let body;
          try {
            body = await request.json();
          } catch {
            return jsonResponse({ error: 'Invalid JSON body' }, 400, corsHeaders, NO_STORE_HEADERS);
          }
          const catalog = await resolveCatalog(env);
          const res = await addKitItem(
            env.TELEMETRY_DB,
            sessionInfo.user,
            body?.abilityId,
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
          let body;
          try {
            body = await request.json();
          } catch {
            return jsonResponse({ error: 'Invalid JSON body' }, 400, corsHeaders, NO_STORE_HEADERS);
          }
          const catalog = await resolveCatalog(env);
          const res = await mergeKitItems(
            env.TELEMETRY_DB,
            sessionInfo.user,
            body?.abilityIds,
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

        // Personal MCP Tokens (strictly browser session-auth only — MCP tokens cannot mint/revoke tokens)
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
          let body = {};
          try {
            body = await request.json();
          } catch {
            // Allow empty body -> default name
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

        // In-app Submissions (POST allows optional auth; GET requires auth)
        if (pathname === '/api/v1/submissions' && request.method === 'POST') {
          const clientKey = request.headers.get('cf-connecting-ip') || 'anonymous';
          const rate = submissionLimiter.check(`submissions:${clientKey}`);
          if (!rate.allowed) {
            return jsonResponse(
              { error: 'Too many submissions right now. Please try again in a minute.' },
              429,
              corsHeaders,
              NO_STORE_HEADERS
            );
          }
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (sessionInfo && !isTrustedCookieMutation(request, sessionInfo, env)) {
            return jsonResponse({ error: 'Untrusted request origin' }, 403, corsHeaders, NO_STORE_HEADERS);
          }
          const catalog = await resolveCatalog(env);
          const res = await createSubmission(request, env, {
            user: sessionInfo?.user ?? null,
            catalog,
            fetchImpl: fetchFn,
            nowMs: nowFn(),
          });
          return jsonResponse(res.body, res.status, corsHeaders, NO_STORE_HEADERS);
        }

        if (pathname === '/api/v1/submissions' && request.method === 'GET') {
          const sessionInfo = await resolveAuthenticatedUser(request, env, authOpts);
          if (!sessionInfo) {
            return jsonResponse({ error: 'Authentication required' }, 401, corsHeaders, NO_STORE_HEADERS);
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
          let rpcPayload;
          try {
            rpcPayload = await request.json();
          } catch {
            return jsonResponse(
              {
                jsonrpc: '2.0',
                id: null,
                error: { code: -32700, message: 'Parse error: invalid JSON body' },
              },
              400,
              corsHeaders
            );
          }

          const [catalog, sessionInfo] = await Promise.all([
            resolveCatalog(env),
            resolveAuthenticatedUser(request, env, authOpts),
          ]);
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
          const result = await handleTelemetryEvent(request, env, {
            rateLimiter,
            resolveKnownAbilityIds: async () => {
              const catalog = await resolveCatalog(env);
              return Array.isArray(catalog.items) && catalog.items.length > 0
                ? new Set(catalog.items.map((item) => item.id))
                : null;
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
  };
}

const defaultHandler = createWorkerHandler();

export default {
  fetch(request, env, ctx) {
    return defaultHandler.fetch(request, env, ctx);
  },
};
