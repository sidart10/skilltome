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
    'Content-Type, Accept, X-Skilltome-Do-Not-Track, Mcp-Session-Id, MCP-Protocol-Version',
});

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

async function resolveCatalog(env, options) {
  if (options.catalog) return options.catalog;
  if (env?.CATALOG_JSON) {
    return typeof env.CATALOG_JSON === 'string'
      ? JSON.parse(env.CATALOG_JSON)
      : env.CATALOG_JSON;
  }
  if (env?.CATALOG_URL && typeof fetch === 'function') {
    const res = await fetch(env.CATALOG_URL, {
      headers: { accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch catalog from ${env.CATALOG_URL}: ${res.status}`);
    }
    return res.json();
  }
  return { version: '1.0', generatedAt: new Date().toISOString(), items: [] };
}

/**
 * Creates a Cloudflare Worker fetch handler with optional injected dependencies
 * (catalog fixture, rate limiter, clock) for deterministic testing.
 * @param {{ catalog?: any, rateLimiter?: ReturnType<typeof createRateLimiter>, now?: () => number }} [options]
 */
export function createWorkerHandler(options = {}) {
  const rateLimiter = options.rateLimiter ?? createRateLimiter({ windowMs: 60_000, maxRequests: 120 });

  return {
    async fetch(request, env = {}, _ctx) {
      if (request.method === 'OPTIONS') {
        return emptyResponse(204);
      }

      const url = new URL(request.url);
      const pathname = url.pathname;
      const baseUrl = env?.PUBLIC_BASE_URL || `${url.protocol}//${url.host}`;
      const mcpBaseUrl = env?.MCP_BASE_URL || `${url.protocol}//${url.host}`;

      if (pathname === '/health' && request.method === 'GET') {
        const catalog = await resolveCatalog(env, options);
        return jsonResponse({
          status: 'ok',
          service: 'skilltome-mcp-worker',
          catalogCount: Array.isArray(catalog.items) ? catalog.items.length : 0,
          hasTelemetryDb: Boolean(env?.TELEMETRY_DB),
        });
      }

      if (pathname === '/api/v1/catalog.json' && request.method === 'GET') {
        const catalog = await resolveCatalog(env, options);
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

        const catalog = await resolveCatalog(env, options);
        const rpcResponse = handleMcpRpc(rpcPayload, catalog, { baseUrl, mcpBaseUrl });
        if (rpcResponse === null) {
          return emptyResponse(202);
        }
        return jsonResponse(rpcResponse, 200);
      }

      if (pathname === '/api/v1/telemetry/event' && request.method === 'POST') {
        const catalog = await resolveCatalog(env, options);
        const knownAbilityIds =
          Array.isArray(catalog.items) && catalog.items.length > 0
            ? new Set(catalog.items.map((item) => item.id))
            : null;
        const result = await handleTelemetryEvent(request, env, {
          rateLimiter,
          knownAbilityIds,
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
        return jsonResponse(result.body, result.status, {
          'cache-control': 'public, max-age=60',
        });
      }

      return jsonResponse({ error: 'Not found' }, 404);
    },
  };
}

const defaultHandler = createWorkerHandler();

export default {
  fetch(request, env, ctx) {
    return defaultHandler.fetch(request, env, ctx);
  },
};
