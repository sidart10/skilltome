import { getMcpDiscovery, handleMcpRpc } from './mcp.js';
import {
  createRateLimiter,
  handleTelemetryEvent,
  handleTelemetryTrending,
} from './telemetry.js';

const CORS_HEADERS = Object.freeze({
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers':
    'Content-Type, Accept, DNT, X-Skilltome-Do-Not-Track, Mcp-Session-Id, MCP-Protocol-Version',
});

const CATALOG_CACHE_TTL_MS = 120_000;
const CATALOG_FETCH_TIMEOUT_MS = 10_000;

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function emptyResponse(status = 204) {
  return new Response(null, {
    status,
    headers: { ...CORS_HEADERS },
  });
}

/**
 * Creates a Cloudflare Worker fetch handler with optional injected dependencies
 * (catalog fixture, rate limiter, clock) for deterministic testing.
 * @param {{ catalog?: any, rateLimiter?: ReturnType<typeof createRateLimiter>, now?: () => number, fetchImpl?: typeof fetch }} [options]
 */
export function createWorkerHandler(options = {}) {
  const rateLimiter = options.rateLimiter ?? createRateLimiter({ windowMs: 60_000, maxRequests: 120 });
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
        if (cached) {
          return cached.data;
        }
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
    async fetch(request, env = {}, _ctx) {
      if (request.method === 'OPTIONS') {
        return emptyResponse(204);
      }

      const url = new URL(request.url);
      const pathname = url.pathname;
      const baseUrl = env?.PUBLIC_BASE_URL || `${url.protocol}//${url.host}`;
      const mcpBaseUrl = env?.MCP_BASE_URL || `${url.protocol}//${url.host}`;

      try {
        if (pathname === '/health' && request.method === 'GET') {
          const catalog = await resolveCatalog(env);
          return jsonResponse({
            status: 'ok',
            service: 'skilltome-mcp-worker',
            catalogCount: Array.isArray(catalog.items) ? catalog.items.length : 0,
            hasTelemetryDb: Boolean(env?.TELEMETRY_DB),
          });
        }

        if (pathname === '/api/v1/catalog.json' && request.method === 'GET') {
          const catalog = await resolveCatalog(env);
          return jsonResponse(catalog, 200, {
            'cache-control': 'public, max-age=300',
          });
        }

        if (pathname === '/mcp' && request.method === 'GET') {
          return jsonResponse(getMcpDiscovery(mcpBaseUrl));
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
              400
            );
          }

          const catalog = await resolveCatalog(env);
          const rpcResponse = handleMcpRpc(rpcPayload, catalog, { baseUrl, mcpBaseUrl });
          if (rpcResponse === null) {
            return emptyResponse(202);
          }
          return jsonResponse(rpcResponse, 200);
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
            return emptyResponse(204);
          }
          return jsonResponse(result.body, result.status);
        }

        if (pathname === '/api/v1/telemetry/trending' && request.method === 'GET') {
          const result = await handleTelemetryTrending(request, env, {
            now: options.now,
          });
          return jsonResponse(
            result.body,
            result.status,
            result.status === 200 ? { 'cache-control': 'public, max-age=60' } : {}
          );
        }

        return jsonResponse({ error: 'Not found' }, 404);
      } catch (err) {
        const status = err && typeof err.status === 'number' ? err.status : 503;
        return jsonResponse(
          { error: err instanceof Error ? err.message : 'Service temporarily unavailable' },
          status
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
