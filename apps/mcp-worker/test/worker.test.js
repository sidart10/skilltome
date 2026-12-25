import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyUserAgent, createWorkerHandler } from '../src/worker.js';
import { createAuth, isTrustedOrigin } from '../src/auth.js';
import { createMemoryD1, createRateLimiter } from '../src/telemetry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const catalogPath = path.resolve(__dirname, '../../web/src/data/catalog.json');
const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));

function makeTestWorker(overrides = {}) {
  const db = overrides.db ?? createMemoryD1();
  const rateLimiter = overrides.rateLimiter ?? createRateLimiter({ windowMs: 60_000, maxRequests: 50 });
  const now = overrides.now ?? (() => Date.parse('2026-12-20T12:00:00Z'));
  const worker = createWorkerHandler({ catalog, rateLimiter, now });
  const env = {
    TELEMETRY_DB: db,
    PUBLIC_BASE_URL: 'https://skilltome.xyz',
    MCP_BASE_URL: 'https://mcp.skilltome.xyz',
  };
  return { worker, env, db, rateLimiter };
}

async function rpcCall(worker, env, payload) {
  const req = new Request('https://skilltome.dev/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
  const res = await worker.fetch(req, env);
  const body = await res.json();
  return { res, body };
}

describe('@skilltome/mcp-worker — health, catalog & CORS', () => {
  it('serves /health, /api/v1/catalog.json, GET /mcp discovery, and OPTIONS CORS preflight', async () => {
    const { worker, env } = makeTestWorker();

    const preflight = await worker.fetch(new Request('https://skilltome.dev/mcp', { method: 'OPTIONS' }), env);
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');

    const healthRes = await worker.fetch(new Request('https://skilltome.dev/health'), env);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.catalogCount, catalog.items.length);
    assert.equal(health.hasTelemetryDb, true);

    const catRes = await worker.fetch(new Request('https://skilltome.dev/api/v1/catalog.json'), env);
    assert.equal(catRes.status, 200);
    const catBody = await catRes.json();
    assert.equal(catBody.version, '1.0');
    assert.equal(catBody.items.length, catalog.items.length);

    const discRes = await worker.fetch(new Request('https://skilltome.dev/mcp'), env);
    assert.equal(discRes.status, 200);
    const disc = await discRes.json();
    assert.equal(disc.transport, 'streamable-http');
    assert.equal(disc.endpoint, 'https://mcp.skilltome.xyz/mcp');
    assert.ok(
      preflight.headers.get('access-control-allow-headers')?.includes('Mcp-Session-Id')
    );
    assert.deepEqual(
      disc.tools.map((t) => t.name),
      [
        'search_abilities',
        'inspect_ability',
        'list_categories',
        'get_install_guide',
        'load_ability',
        'get_my_kit',
        'save_to_kit',
        'remove_from_kit',
      ]
    );
  });
});

describe('@skilltome/mcp-worker — MCP JSON-RPC 2.0 against compiled catalog.json', () => {
  it('handles initialize and tools/list cleanly', async () => {
    const { worker, env } = makeTestWorker();

    const init = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', clientInfo: { name: 'test-client', version: '1.0' } },
    });
    assert.equal(init.res.status, 200);
    assert.equal(init.body.id, 1);
    assert.equal(init.body.result.serverInfo.name, 'skilltome');
    assert.ok(init.body.result.capabilities.tools);

    const list = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    assert.equal(list.res.status, 200);
    assert.equal(list.body.result.tools.length, 8);
    assert.deepEqual(
      list.body.result.tools.map((t) => t.name),
      [
        'search_abilities',
        'inspect_ability',
        'list_categories',
        'get_install_guide',
        'load_ability',
        'get_my_kit',
        'save_to_kit',
        'remove_from_kit',
      ]
    );
  });

  it('filters search_abilities by query, category, type, platform, and limit', async () => {
    const { worker, env } = makeTestWorker();

    // Query search
    const byQuery = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'search_abilities',
        arguments: { query: 'transcript', limit: 5 },
      },
    });
    const qData = byQuery.body.result.structuredContent;
    assert.ok(qData.items.some((item) => item.id === 'audio-transcriber'));
    assert.ok(qData.items.length <= 5);

    // Category + type + platform filter
    const byCategory = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'search_abilities',
        arguments: { category: 'product', type: 'skill', platform: 'cursor', limit: 3 },
      },
    });
    const cData = byCategory.body.result.structuredContent;
    assert.ok(cData.returned > 0 && cData.returned <= 3);
    for (const item of cData.items) {
      assert.equal(item.category, 'product');
      assert.equal(item.type, 'skill');
      assert.ok(['native', 'adapted'].includes(item.compatibility.cursor));
    }
  });

  it('finds abilities from multi-word phrases on MCP search and REST search', async () => {
    const { worker, env } = makeTestWorker();
    const found = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'search_abilities', arguments: { query: 'deploying to vercel' } },
    });
    assert.equal(found.body.result.structuredContent.items[0]?.id, 'vercel-deploy');

    const rest = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/search?q=deploying%20to%20vercel'),
      env
    );
    assert.equal(rest.status, 200);
    assert.equal((await rest.json()).items[0]?.id, 'vercel-deploy');
  });

  it('inspects full verified metadata for an ability via inspect_ability', async () => {
    const { worker, env } = makeTestWorker();
    const target = catalog.items[0];

    const inspected = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 20,
      method: 'tools/call',
      params: {
        name: 'inspect_ability',
        arguments: { id: target.id },
      },
    });
    assert.equal(inspected.res.status, 200);
    assert.notEqual(inspected.body.result.isError, true);
    const data = inspected.body.result.structuredContent;
    assert.equal(data.id, target.id);
    assert.equal(data.displayName, target.storefront.displayName);
    assert.equal(data.license, target.source.license);
    assert.equal(data.pinnedSource.commit, target.source.commit);
    assert.ok(data.pinnedSource.githubUrl.startsWith('https://github.com/'));
    assert.ok(Array.isArray(data.highlights) && data.highlights.length >= 2);
    assert.equal(data.downloadUrls.bundleUrl, `https://skilltome.xyz/bundles/${target.id}.skill`);
    assert.equal(data.downloadUrls.pageUrl, `https://skilltome.xyz/ability/${target.id}`);
  });

  it('returns live dynamic categories and counts via list_categories', async () => {
    const { worker, env } = makeTestWorker();
    const res = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 30,
      method: 'tools/call',
      params: { name: 'list_categories', arguments: {} },
    });
    const data = res.body.result.structuredContent;
    assert.equal(data.totalAbilities, catalog.items.length);
    const sum = data.categories.reduce((acc, row) => acc + row.count, 0);
    assert.equal(sum, catalog.items.length);
    assert.ok(data.categories.length >= 3);
  });

  it('returns everyday, MCP, and CLI install steps via get_install_guide', async () => {
    const { worker, env } = makeTestWorker();
    const target = catalog.items[0];

    const res = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 40,
      method: 'tools/call',
      params: {
        name: 'get_install_guide',
        arguments: { id: target.id, platform: 'codex' },
      },
    });
    const data = res.body.result.structuredContent;
    assert.equal(data.id, target.id);
    assert.equal(data.platform, 'codex');
    assert.ok(data.everyday.downloadUrl.endsWith(`/${target.id}.skill`));
    assert.equal(data.mcp.endpoint, 'https://mcp.skilltome.xyz/mcp');
    assert.equal(data.cli.command, null);
    assert.equal(data.cli.verifyCommand, null);

    const claudeRes = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 41,
      method: 'tools/call',
      params: {
        name: 'get_install_guide',
        arguments: { id: target.id, platform: 'claude' },
      },
    });
    const claudeData = claudeRes.body.result.structuredContent;
    assert.ok(
      ['native', 'adapted'].includes(claudeData.compatibilityStatus),
      `Expected native or adapted for claude, got ${claudeData.compatibilityStatus}`
    );
    assert.ok(claudeData.everyday.downloadUrl.endsWith(`/${target.id}.skill`));
    assert.equal(claudeData.mcp.endpoint, 'https://mcp.skilltome.xyz/mcp');
    assert.equal(claudeData.cli.command, null);
    assert.equal(claudeData.cli.verifyCommand, null);

    const copilotRes = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 42,
      method: 'tools/call',
      params: {
        name: 'get_install_guide',
        arguments: { id: target.id, platform: 'copilot-cli' },
      },
    });
    assert.equal(copilotRes.body.result.structuredContent.cli.command, null);

    const antigravityRes = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 43,
      method: 'tools/call',
      params: {
        name: 'get_install_guide',
        arguments: { id: target.id, platform: 'antigravity' },
      },
    });
    const agData = antigravityRes.body.result.structuredContent;
    assert.ok(agData.everyday.downloadUrl.endsWith(`/${target.id}.skill`));
    assert.equal(agData.cli.command, null);
    assert.match(agData.everyday.summary, /\.agents\/skills\//);
    assert.equal(agData.mcp.configSnippet.mcpServers.skilltome.serverUrl, 'https://mcp.skilltome.xyz/mcp');
    assert.equal(agData.mcp.configSnippet.mcpServers.skilltome.url, undefined);

    // JSON-RPC notifications (no id) return HTTP 202 empty body
    const notifRes = await worker.fetch(
      new Request('https://skilltome.dev/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }),
      }),
      env
    );
    assert.equal(notifRes.status, 202);
  });

  it('returns clean JSON-RPC and tool errors on invalid inputs', async () => {
    const { worker, env } = makeTestWorker();

    // Malformed JSON
    const badJson = await rpcCall(worker, env, '{not valid json');
    assert.equal(badJson.res.status, 400);
    assert.equal(badJson.body.error.code, -32700);

    // Unknown method
    const badMethod = await rpcCall(worker, env, { jsonrpc: '2.0', id: 50, method: 'unknown/method' });
    assert.equal(badMethod.body.error.code, -32601);

    // Unknown tool
    const badTool = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 51,
      method: 'tools/call',
      params: { name: 'nonexistent_tool', arguments: {} },
    });
    assert.equal(badTool.body.error.code, -32602);

    // Invalid component type filter
    const badType = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 52,
      method: 'tools/call',
      params: { name: 'search_abilities', arguments: { type: 'malware' } },
    });
    assert.equal(badType.body.error.code, -32602);

    // Missing required id on inspect_ability
    const missingId = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 53,
      method: 'tools/call',
      params: { name: 'inspect_ability', arguments: {} },
    });
    assert.equal(missingId.body.error.code, -32602);

    // Unknown ability id returns isError: true
    const unknownAbility = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 54,
      method: 'tools/call',
      params: { name: 'inspect_ability', arguments: { id: 'does-not-exist-anywhere' } },
    });
    assert.equal(unknownAbility.body.result.isError, true);
  });
});

describe('@skilltome/mcp-worker — anonymous D1 telemetry API', () => {
  it('records valid events, strips all PII fields, and aggregates trending rollups', async () => {
    const { worker, env, db } = makeTestWorker();
    const idA = catalog.items[0].id;
    const idB = catalog.items[1].id;

    // Send event with extra PII fields that MUST be stripped
    const res1 = await worker.fetch(
      new Request('https://skilltome.dev/api/v1/telemetry/event', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'Mozilla/5.0 SecretBrowser',
          'x-forwarded-for': '203.0.113.42',
        },
        body: JSON.stringify({
          abilityId: idA,
          eventType: 'download',
          platform: 'claude-code',
          ip: '203.0.113.42',
          email: 'user@example.com',
          userId: 'usr_12345',
          userAgent: 'SecretBrowser',
        }),
      }),
      env
    );
    assert.equal(res1.status, 202);
    assert.equal(db.events.length, 0);
    assert.equal(db.daily.size, 1);

    // Assert zero PII stored in daily rollup (and zero raw telemetry_events rows written)
    const storedDaily = [...db.daily.values()][0];
    assert.deepEqual(Object.keys(storedDaily).sort(), [
      'ability_id',
      'count',
      'day',
      'event_type',
      'platform',
    ]);
    assert.equal(storedDaily.ability_id, idA);
    assert.equal(storedDaily.event_type, 'download');
    assert.equal(storedDaily.platform, 'claude-code');
    assert.equal(storedDaily.count, 1);
    assert.equal(JSON.stringify([...db.daily.values()]).includes('203.0.113.42'), false);
    assert.equal(JSON.stringify([...db.daily.values()]).includes('user@example.com'), false);
    assert.equal(JSON.stringify([...db.daily.values()]).includes('usr_12345'), false);

    // Record second download for idA and one cli_add for idB
    await worker.fetch(
      new Request('https://skilltome.dev/api/v1/telemetry/event', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ abilityId: idA, eventType: 'download', platform: 'cursor' }),
      }),
      env
    );
    await worker.fetch(
      new Request('https://skilltome.dev/api/v1/telemetry/event', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ abilityId: idB, eventType: 'cli_add', platform: 'codex' }),
      }),
      env
    );

    // Everyday platform aliases ("claude", "gemini") must be accepted with 202
    for (const aliasPlatform of ['claude', 'gemini']) {
      const aliasRes = await worker.fetch(
        new Request('https://skilltome.dev/api/v1/telemetry/event', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ abilityId: idB, eventType: 'view', platform: aliasPlatform }),
        }),
        env
      );
      assert.equal(aliasRes.status, 202, `Expected 202 for telemetry platform "${aliasPlatform}"`);
    }

    // Trending rollup orders idB (3) ahead of idA (2)
    const trendRes = await worker.fetch(
      new Request('https://skilltome.dev/api/v1/telemetry/trending?days=7&limit=10'),
      env
    );
    assert.equal(trendRes.status, 200);
    const trending = await trendRes.json();
    assert.equal(trending.items.length, 2);
    assert.deepEqual(trending.items[0], { abilityId: idB, count: 3 });
    assert.deepEqual(trending.items[1], { abilityId: idA, count: 2 });

    // Filtered by eventType
    const cliTrendRes = await worker.fetch(
      new Request('https://skilltome.dev/api/v1/telemetry/trending?eventType=cli_add'),
      env
    );
    const cliTrending = await cliTrendRes.json();
    assert.deepEqual(cliTrending.items, [{ abilityId: idB, count: 1 }]);
  });

  it('strictly honors X-Skilltome-Do-Not-Track header and optOut: true with zero DB writes', async () => {
    const { worker, env, db } = makeTestWorker();
    const idA = catalog.items[0].id;

    const headerOptOut = await worker.fetch(
      new Request('https://skilltome.dev/api/v1/telemetry/event', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Skilltome-Do-Not-Track': '1',
        },
        body: JSON.stringify({ abilityId: idA, eventType: 'view', platform: 'web' }),
      }),
      env
    );
    assert.equal(headerOptOut.status, 204);
    assert.equal(db.events.length, 0);
    assert.equal(db.daily.size, 0);

    const bodyOptOut = await worker.fetch(
      new Request('https://skilltome.dev/api/v1/telemetry/event', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          abilityId: idA,
          eventType: 'download',
          platform: 'web',
          optOut: true,
        }),
      }),
      env
    );
    assert.equal(bodyOptOut.status, 204);
    assert.equal(db.events.length, 0);
    assert.equal(db.daily.size, 0);
  });

  it('rejects invalid telemetry payloads with 400 and enforces rate limiting with 429', async () => {
    const rateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2 });
    const { worker, env, db } = makeTestWorker({ rateLimiter });
    const idA = catalog.items[0].id;

    // Invalid eventType
    const badEvent = await worker.fetch(
      new Request('https://skilltome.dev/api/v1/telemetry/event', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ abilityId: idA, eventType: 'track_user', platform: 'web' }),
      }),
      env
    );
    assert.equal(badEvent.status, 400);

    // Invalid platform
    const badPlatform = await worker.fetch(
      new Request('https://skilltome.dev/api/v1/telemetry/event', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ abilityId: idA, eventType: 'view', platform: 'evil-os' }),
      }),
      env
    );
    assert.equal(badPlatform.status, 400);

    // Invalid abilityId (using fresh bucket before rate-limit check)
    rateLimiter.reset();
    const badAbility = await worker.fetch(
      new Request('https://skilltome.dev/api/v1/telemetry/event', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ abilityId: 'not-in-catalog', eventType: 'view', platform: 'web' }),
      }),
      env
    );
    assert.equal(badAbility.status, 400);
    assert.equal(db.events.length, 0);

    // Rate limit: reset bucket after invalid-input checks, then verify 2 allowed and 3rd returns 429
    rateLimiter.reset();
    for (let i = 0; i < 2; i++) {
      const ok = await worker.fetch(
        new Request('https://skilltome.dev/api/v1/telemetry/event', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ abilityId: idA, eventType: 'view', platform: 'web' }),
        }),
        env
      );
      assert.equal(ok.status, 202);
    }

    const limited = await worker.fetch(
      new Request('https://skilltome.dev/api/v1/telemetry/event', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ abilityId: idA, eventType: 'view', platform: 'web' }),
      }),
      env
    );
    assert.equal(limited.status, 429);
    assert.equal(db.events.length, 0);
    const totalDaily = [...db.daily.values()].reduce((s, r) => s + r.count, 0);
    assert.equal(totalDaily, 2);
  });

  it('ignores client-supplied day, honors DNT: 1 without fetching catalog, caches CATALOG_URL, and returns 503+CORS on fetch failure (H5)', async () => {
    const { worker, env, db } = makeTestWorker({
      now: () => Date.parse('2026-12-20T12:00:00Z'),
    });
    const idA = catalog.items[0].id;

    // Client-supplied future day must be ignored
    const spoofRes = await worker.fetch(
      new Request('https://skilltome.dev/api/v1/telemetry/event', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          abilityId: idA,
          eventType: 'view',
          platform: 'web',
          day: '2099-12-31',
        }),
      }),
      env
    );
    assert.equal(spoofRes.status, 202);
    assert.equal([...db.daily.values()][0].day, '2026-12-20');

    // Catalog caching + DNT: 1 skips catalog fetch completely
    let fetchCalls = 0;
    let t = Date.parse('2026-12-20T12:00:00Z');
    const cachedWorker = createWorkerHandler({
      now: () => t,
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response(JSON.stringify(catalog), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const remoteEnv = { CATALOG_URL: 'https://skilltome.xyz/api/v1/catalog.json', TELEMETRY_DB: db };

    const dntRes = await cachedWorker.fetch(
      new Request('https://skilltome.dev/api/v1/telemetry/event', {
        method: 'POST',
        headers: { 'content-type': 'application/json', DNT: '1' },
        body: JSON.stringify({ abilityId: idA, eventType: 'view', platform: 'web' }),
      }),
      remoteEnv
    );
    assert.equal(dntRes.status, 204);
    assert.equal(fetchCalls, 0);

    const h1 = await cachedWorker.fetch(new Request('https://skilltome.dev/health'), remoteEnv);
    const h2 = await cachedWorker.fetch(new Request('https://skilltome.dev/health'), remoteEnv);
    assert.equal(h1.status, 200);
    assert.equal(h2.status, 200);
    assert.equal(fetchCalls, 1);

    // Upstream catalog failure returns 503 JSON with CORS headers (not unhandled 500)
    const failingWorker = createWorkerHandler({
      fetchImpl: async () => new Response('boom', { status: 502 }),
    });
    const failRes = await failingWorker.fetch(new Request('https://skilltome.dev/health'), remoteEnv);
    assert.equal(failRes.status, 503);
    assert.equal(failRes.headers.get('access-control-allow-origin'), '*');

    // Trending error (no DB) must not set cache-control header
    const noDbTrend = await cachedWorker.fetch(
      new Request('https://skilltome.dev/api/v1/telemetry/trending'),
      { CATALOG_URL: 'https://skilltome.xyz/api/v1/catalog.json' }
    );
    assert.equal(noDbTrend.status, 503);
    assert.equal(noDbTrend.headers.get('cache-control'), null);
  });
});

describe('@skilltome/mcp-worker — Wave 2 Better Auth, Cloud Kit, MCP tokens & submissions', () => {
  const TEST_USER = { id: 'usr_alice', name: 'Alice Maker', email: 'alice@example.com', image: null };
  const OTHER_USER = { id: 'usr_bob', name: 'Bob Builder', email: 'bob@example.com', image: null };

  function makeWave2Env(options = {}) {
    const db = options.db ?? createMemoryD1();
    db.users.set(TEST_USER.id, TEST_USER);
    db.users.set(OTHER_USER.id, OTHER_USER);
    const worker = createWorkerHandler({
      catalog,
      now: () => Date.parse('2026-12-20T12:00:00Z'),
      fetchImpl: options.fetchImpl,
      resolveAuth: options.resolveAuth,
    });
    const env = {
      TELEMETRY_DB: db,
      PUBLIC_BASE_URL: 'https://skilltome.xyz',
      MCP_BASE_URL: 'https://mcp.skilltome.xyz',
      BETTER_AUTH_SECRET: 'test-only-secret-not-real-0123456789abcdef',
      ...(options.env || {}),
    };
    return { worker, env, db };
  }

  it('echoes trusted Origin with credentials CORS and falls back to wildcard for untrusted origins', async () => {
    const { worker, env } = makeWave2Env();

    const trustedRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/auth/providers', {
        headers: { Origin: 'https://skilltome.xyz' },
      }),
      env
    );
    assert.equal(trustedRes.status, 200);
    assert.equal(trustedRes.headers.get('access-control-allow-origin'), 'https://skilltome.xyz');
    assert.equal(trustedRes.headers.get('access-control-allow-credentials'), 'true');
    const providers = await trustedRes.json();
    assert.deepEqual(providers, { emailPassword: false, github: false, google: false });

    const untrustedRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/auth/providers', {
        headers: { Origin: 'https://evil.example.com' },
      }),
      env
    );
    assert.equal(untrustedRes.headers.get('access-control-allow-origin'), '*');
    assert.equal(untrustedRes.headers.get('access-control-allow-credentials'), null);

    // Unauthenticated /api/v1/me and /api/v1/kit return no-store and omit wildcard CORS
    const meAnon = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/me', {
        headers: { Origin: 'https://evil.example.com' },
      }),
      env
    );
    assert.equal(meAnon.headers.get('access-control-allow-origin'), null);
    assert.equal(meAnon.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await meAnon.json(), { authenticated: false, user: null });

    const kitAnon = await worker.fetch(new Request('https://mcp.skilltome.xyz/api/v1/kit'), env);
    assert.equal(kitAnon.status, 401);
    assert.equal(kitAnon.headers.get('cache-control'), 'no-store');

    // Production origin policy blocks localhost unless ALLOW_DEV_ORIGINS === 'true'
    assert.equal(isTrustedOrigin('http://localhost:3000', env), false);
    assert.equal(isTrustedOrigin('http://localhost:3000', { ...env, ALLOW_DEV_ORIGINS: 'true' }), true);
    assert.equal(isTrustedOrigin('https://skilltome.xyz', env), true);

    // Real Better Auth config check: rate limit enabled (database) + SameSite=Lax + no localhost
    const auth = createAuth(env);
    assert.equal(auth.options.rateLimit.enabled, true);
    assert.equal(auth.options.rateLimit.storage, 'database');
    assert.equal(auth.options.advanced.defaultCookieAttributes.sameSite, 'lax');
    assert.equal(auth.options.advanced.defaultCookieAttributes.secure, true);
    assert.equal(auth.options.trustedOrigins.some((o) => o.includes('localhost')), false);
  });

  it('supports Cloud Kit CRUD, merge, unknown-ID rejection, public/private visibility, and CSRF Origin checks', async () => {
    const sessionAuth = async (req) =>
      req.headers.get('cookie') === 'session=alice'
        ? { user: TEST_USER, authMethod: 'session' }
        : null;
    const { worker, env } = makeWave2Env({ resolveAuth: sessionAuth });
    const idA = catalog.items[0].id;
    const idB = catalog.items[1].id;

    // Cross-site cookie mutation without trusted Origin must be blocked (403)
    const csrfBlocked = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/kit/items', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://evil.example.com',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ abilityId: idA }),
      }),
      env
    );
    assert.equal(csrfBlocked.status, 403);

    // Add valid item with trusted Origin
    const addRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/kit/items', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ abilityId: idA }),
      }),
      env
    );
    assert.equal(addRes.status, 200);
    const { kit: kit1 } = await addRes.json();
    assert.deepEqual(kit1.abilityIds, [idA]);
    assert.equal(kit1.shareUrl, `https://skilltome.xyz/kit?id=${kit1.slug}`);

    // Unknown abilityId rejected with 400
    const badAdd = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/kit/items', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ abilityId: 'nonexistent-ability' }),
      }),
      env
    );
    assert.equal(badAdd.status, 400);

    // Merge local guest items
    const mergeRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/kit/merge', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ abilityIds: [idA, idB, 'bogus-id'] }),
      }),
      env
    );
    assert.equal(mergeRes.status, 200);
    const merged = await mergeRes.json();
    assert.equal(merged.added, 1);
    assert.deepEqual(merged.kit.abilityIds, [idA, idB]);

    // Malformed Authorization header with valid session cookie must NOT fall back to cookie session
    const workerRealAuth = createWorkerHandler({ catalog });
    const badBearer = await workerRealAuth.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/kit', {
        headers: {
          authorization: 'Bearer st_live_INVALID',
          cookie: 'better-auth.session_token=fake',
        },
      }),
      env
    );
    assert.equal(badBearer.status, 401);

    // Cross-site cookie mutations on POST /mcp and POST /api/v1/submissions are blocked (403)
    const csrfMcp = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://evil.example.com',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 77, method: 'tools/call', params: { name: 'get_my_kit', arguments: {} } }),
      }),
      env
    );
    assert.equal(csrfMcp.status, 403);

    const csrfSub = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/submissions', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://evil.example.com',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ manifest: {} }),
      }),
      env
    );
    assert.equal(csrfSub.status, 403);

    // Privacy-by-default: newly created Kits are PRIVATE (isPublic: false) and return 404 publicly
    assert.equal(kit1.isPublic, false);
    const defaultHidden = await worker.fetch(
      new Request(`https://mcp.skilltome.xyz/api/v1/kits/${kit1.slug}`),
      env
    );
    assert.equal(defaultHidden.status, 404);

    // Explicitly switch to Public -> public lookup works
    const pubPatch = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/kit', {
        method: 'PATCH',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ isPublic: true }),
      }),
      env
    );
    assert.equal(pubPatch.status, 200);

    const pubOk = await worker.fetch(
      new Request(`https://mcp.skilltome.xyz/api/v1/kits/${kit1.slug}`),
      env
    );
    assert.equal(pubOk.status, 200);
    const pubBody = await pubOk.json();
    assert.equal(pubBody.kit.ownerName, TEST_USER.name);
    assert.deepEqual(pubBody.kit.abilityIds, [idA, idB]);

    // Switch to private -> public lookup returns 404
    const privPatch = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/kit', {
        method: 'PATCH',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ isPublic: false }),
      }),
      env
    );
    assert.equal(privPatch.status, 200);
    const pubHidden = await worker.fetch(
      new Request(`https://mcp.skilltome.xyz/api/v1/kits/${kit1.slug}`),
      env
    );
    assert.equal(pubHidden.status, 404);

    // Delete item
    const delRes = await worker.fetch(
      new Request(`https://mcp.skilltome.xyz/api/v1/kit/items/${idA}`, {
        method: 'DELETE',
        headers: { cookie: 'session=alice', origin: 'https://skilltome.xyz' },
      }),
      env
    );
    assert.equal(delRes.status, 200);
    assert.deepEqual((await delRes.json()).kit.abilityIds, [idB]);

    // Private Kit get_my_kit emits `--kit me` instead of slug
    const privMcp = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 78, method: 'tools/call', params: { name: 'get_my_kit', arguments: {} } }),
      }),
      env
    );
    const privKit = (await privMcp.json()).result.structuredContent;
    assert.equal(privKit.isPublic, false);
    assert.equal(JSON.stringify(privKit).includes('npx'), false);
  });

  it('stores MCP tokens as SHA-256 hashes only, blocks token self-management (403), and authenticates personal MCP tools', async () => {
    const db = createMemoryD1();
    db.users.set(TEST_USER.id, TEST_USER);
    // Use real auth resolver for Bearer tokens, cookie session fallback via custom handler
    const env = {
      TELEMETRY_DB: db,
      PUBLIC_BASE_URL: 'https://skilltome.xyz',
      MCP_BASE_URL: 'https://mcp.skilltome.xyz',
      BETTER_AUTH_SECRET: 'test-only-secret-not-real-0123456789abcdef',
    };

    // Unauthenticated personal MCP tool returns isError: true with setupUrl
    const workerReal = createWorkerHandler({ catalog });
    const unauthMcp = await workerReal.fetch(
      new Request('https://mcp.skilltome.xyz/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 90,
          method: 'tools/call',
          params: { name: 'get_my_kit', arguments: {} },
        }),
      }),
      env
    );
    const unauthBody = await unauthMcp.json();
    assert.equal(unauthBody.result.isError, true);
    assert.equal(unauthBody.result.structuredContent, undefined);
    assert.equal(JSON.parse(unauthBody.result.content[0].text).setupUrl, 'https://skilltome.xyz/account');

    // Create token using browser session
    const sessionWorker = createWorkerHandler({
      catalog,
      resolveAuth: async (req) =>
        req.headers.get('cookie') === 'session=alice'
          ? { user: TEST_USER, authMethod: 'session' }
          : null,
    });
    const createRes = await sessionWorker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/tokens', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Laptop MCP' }),
      }),
      env
    );
    assert.equal(createRes.status, 201);
    const { token: created } = await createRes.json();
    assert.match(created.token, /^st_live_[a-f0-9]{48}$/);

    // Verify plaintext token is NEVER stored in D1 mcp_tokens table
    assert.equal(JSON.stringify([...db.mcpTokens.values()]).includes(created.token), false);
    const storedRow = [...db.mcpTokens.values()][0];
    assert.match(storedRow.token_hash, /^[a-f0-9]{64}$/);

    // List tokens omits raw token
    const listRes = await sessionWorker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/tokens', {
        headers: { cookie: 'session=alice' },
      }),
      env
    );
    const listJson = await listRes.json();
    assert.equal(listJson.tokens.length, 1);
    assert.equal(listJson.tokens[0].token, undefined);

    // Bearer MCP token CANNOT mint or revoke tokens (403 escalation guard)
    const tokenMintBlocked = await workerReal.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/tokens', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${created.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Escalation Attempt' }),
      }),
      env
    );
    assert.equal(tokenMintBlocked.status, 403);

    const tokenRevokeBlocked = await workerReal.fetch(
      new Request(`https://mcp.skilltome.xyz/api/v1/tokens/${created.id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${created.token}` },
      }),
      env
    );
    assert.equal(tokenRevokeBlocked.status, 403);

    // Bearer MCP token unlocks save_to_kit, get_my_kit, and remove_from_kit on POST /mcp
    const idA = catalog.items[0].id;
    const saveRpc = await workerReal.fetch(
      new Request('https://mcp.skilltome.xyz/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${created.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 91,
          method: 'tools/call',
          params: { name: 'save_to_kit', arguments: { id: idA } },
        }),
      }),
      env
    );
    const saveBody = await saveRpc.json();
    assert.notEqual(saveBody.result.isError, true);
    assert.equal(saveBody.result.structuredContent.saved, idA);

    const getRpc = await workerReal.fetch(
      new Request('https://mcp.skilltome.xyz/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${created.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 92,
          method: 'tools/call',
          params: { name: 'get_my_kit', arguments: { platform: 'antigravity' } },
        }),
      }),
      env
    );
    const getBody = await getRpc.json();
    assert.deepEqual(getBody.result.structuredContent.abilityIds, [idA]);
    assert.equal(JSON.stringify(getBody).includes('npx'), false);

    const rmRpc = await workerReal.fetch(
      new Request('https://mcp.skilltome.xyz/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${created.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 93,
          method: 'tools/call',
          params: { name: 'remove_from_kit', arguments: { id: idA } },
        }),
      }),
      env
    );
    const rmBody = await rmRpc.json();
    assert.equal(rmBody.result.structuredContent.totalItems, 0);

    // Revoke token via browser session -> Bearer stops working immediately
    const revRes = await sessionWorker.fetch(
      new Request(`https://mcp.skilltome.xyz/api/v1/tokens/${created.id}`, {
        method: 'DELETE',
        headers: { cookie: 'session=alice', origin: 'https://skilltome.xyz' },
      }),
      env
    );
    assert.equal(revRes.status, 200);

    const afterRevoke = await workerReal.fetch(
      new Request('https://mcp.skilltome.xyz/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${created.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 94,
          method: 'tools/call',
          params: { name: 'get_my_kit', arguments: {} },
        }),
      }),
      env
    );
    assert.equal(afterRevoke.status, 401);
    assert.match(afterRevoke.headers.get('www-authenticate') || '', /error="invalid_token"/);
    assert.equal((await afterRevoke.json()).error?.code, 'invalid_token');
  });

  it('validates and persists in-app submissions, rejects duplicates (409), and returns GitHub issue handoff when configured', async () => {
    const ghCalls = [];
    const { worker, env, db } = makeWave2Env({
      resolveAuth: async (req) =>
        req.headers.get('cookie') === 'session=alice'
          ? { user: TEST_USER, authMethod: 'session' }
          : null,
      fetchImpl: async (url, init) => {
        ghCalls.push({ url: String(url), init });
        return new Response(
          JSON.stringify({ html_url: 'https://github.com/sidart10/skilltome/issues/99' }),
          { status: 201, headers: { 'content-type': 'application/json' } }
        );
      },
      env: { GITHUB_SUBMISSIONS_TOKEN: 'ghp_test_token_value' },
    });

    const newManifest = {
      id: 'brand-new-demo-skill',
      type: 'skill',
      source: {
        repo: 'example-org/demo-skills',
        path: 'skills/brand-new-demo',
        commit: '0'.repeat(40),
        license: 'MIT',
      },
      storefront: {
        displayName: 'Brand New Demo Skill',
        category: 'everyday',
        tagline: 'Organizes messy checklists into clean daily steps.',
        highlights: ['Clear steps', 'Fast setup'],
        artifactSeed: 'frosted-orb-ring',
      },
    };

    // Unauthenticated POST returns 401 + fallbackIssueUrl (zero D1/GitHub write)
    const unauthSub = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/submissions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ manifest: newManifest }),
      }),
      env
    );
    assert.equal(unauthSub.status, 401);
    const unauthSubBody = await unauthSub.json();
    assert.match(unauthSubBody.fallbackIssueUrl || '', /^https:\/\/github\.com\/sidart10\/skilltome\/issues\/new\?/);
    assert.equal(ghCalls.length, 0);
    assert.equal(db.submissions.size, 0);

    // Valid authenticated submission creates D1 record + opens GitHub issue (and strips unknown fields)
    const createRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/submissions', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ manifest: { ...newManifest, evilExtraField: 'drop-me' } }),
      }),
      env
    );
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.submission.status, 'issue_opened');
    assert.equal(
      created.submission.githubIssueUrl,
      'https://github.com/sidart10/skilltome/issues/99'
    );
    assert.equal(ghCalls.length, 1);
    assert.equal(db.submissions.size, 1);
    assert.equal([...db.submissions.values()][0].manifest_json.includes('evilExtraField'), false);

    // Duplicate queued submission returns 409 without opening another GitHub issue
    const dupQueued = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/submissions', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ manifest: newManifest }),
      }),
      env
    );
    assert.equal(dupQueued.status, 409);
    assert.equal(ghCalls.length, 1);

    // Authenticated GET returns user's submissions
    const listRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/submissions', {
        headers: { cookie: 'session=alice' },
      }),
      env
    );
    assert.equal(listRes.status, 200);
    const listed = await listRes.json();
    assert.equal(listed.submissions.length, 1);
    assert.equal(listed.submissions[0].abilityId, 'brand-new-demo-skill');

    // Duplicate of an already-published catalog item returns 409 (authenticated)
    const existing = catalog.items[0];
    const dupRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/submissions', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          manifest: {
            id: existing.id,
            type: existing.type,
            source: existing.source,
            storefront: existing.storefront,
          },
        }),
      }),
      env
    );
    assert.equal(dupRes.status, 409);

    // Non-permissive license rejected with 400 (authenticated)
    const badLic = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/submissions', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          manifest: {
            ...newManifest,
            id: 'gpl-demo-skill',
            source: { ...newManifest.source, license: 'GPL-3.0-only' },
          },
        }),
      }),
      env
    );
    assert.equal(badLic.status, 400);
  });

  it('serves curated Starter Kits at GET /api/v1/kits and GET /api/v1/kits/:slug even without D1', async () => {
    const worker = createWorkerHandler({
      catalog,
      now: () => Date.parse('2026-12-21T00:00:00Z'),
    });
    const noDbEnv = {
      PUBLIC_BASE_URL: 'https://skilltome.xyz',
      MCP_BASE_URL: 'https://mcp.skilltome.xyz',
    };

    const listRes = await worker.fetch(new Request('https://mcp.skilltome.xyz/api/v1/kits'), noDbEnv);
    assert.equal(listRes.status, 200);
    assert.match(listRes.headers.get('cache-control') || '', /public/);
    const listJson = await listRes.json();
    assert.ok(Array.isArray(listJson.kits) && listJson.kits.length >= 6);

    const founderRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/kits/founder-kit'),
      noDbEnv
    );
    assert.equal(founderRes.status, 200);
    const founderJson = await founderRes.json();
    assert.equal(founderJson.kit.slug, 'founder-kit');
    assert.equal(founderJson.kit.isCurated, true);
    assert.equal(founderJson.kit.isPublic, true);
    assert.equal(founderJson.kit.abilityIds.length, 6);
    assert.equal(founderJson.kit.items.length, 6);

    // Non-curated slug with DB returns 404
    const { worker: dbWorker, env: dbEnv } = makeWave2Env();
    const missingRes = await dbWorker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/kits/does-not-exist'),
      dbEnv
    );
    assert.equal(missingRes.status, 404);
  });

  it('enforces Wave A/B hardening: HEAD /health, security headers, token scoping, consent, deletion, malformed JSON, and constructor prototype safety', async () => {
    const db = createMemoryD1();
    db.users.set(TEST_USER.id, { ...TEST_USER });
    const env = {
      TELEMETRY_DB: db,
      PUBLIC_BASE_URL: 'https://skilltome.xyz',
      MCP_BASE_URL: 'https://mcp.skilltome.xyz',
      BETTER_AUTH_SECRET: 'test-only-secret-not-real-0123456789abcdef',
    };
    const worker = createWorkerHandler({
      catalog,
      now: () => Date.parse('2026-12-21T12:00:00Z'),
      resolveAuth: async (req) => {
        if (req.headers.get('cookie') === 'session=alice') {
          return { user: TEST_USER, authMethod: 'session' };
        }
        if (req.headers.get('authorization') === 'Bearer st_live_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') {
          return { user: TEST_USER, authMethod: 'token', tokenId: 'tok_1' };
        }
        return null;
      },
    });

    // HEAD /health returns 200 with Worker security headers
    const headHealth = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/health', { method: 'HEAD' }),
      env
    );
    assert.equal(headHealth.status, 200);
    assert.equal(headHealth.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(headHealth.headers.get('x-frame-options'), 'DENY');
    assert.match(headHealth.headers.get('strict-transport-security') || '', /max-age=/);

    // st_live_ Bearer token scoping: omits email on /api/v1/me, blocks PATCH /api/v1/kit & /api/v1/submissions
    const tokMe = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/me', {
        headers: { authorization: 'Bearer st_live_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
      }),
      env
    );
    assert.equal(tokMe.status, 200);
    const tokMeBody = await tokMe.json();
    assert.equal(tokMeBody.user.email, undefined);

    const tokPatchKit = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/kit', {
        method: 'PATCH',
        headers: {
          authorization: 'Bearer st_live_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ isPublic: true }),
      }),
      env
    );
    assert.equal(tokPatchKit.status, 403);

    const tokGetSubs = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/submissions', {
        headers: { authorization: 'Bearer st_live_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
      }),
      env
    );
    assert.equal(tokGetSubs.status, 403);

    // Malformed JSON on POST /api/v1/tokens MUST return 400 (never silently mint token)
    const badTokJson = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/tokens', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: '{invalid-json',
      }),
      env
    );
    assert.equal(badTokJson.status, 400);
    assert.equal(db.mcpTokens.size, 0);

    // platform: "constructor" MUST NOT leak Function.prototype into get_install_guide
    const protoRpc = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 501,
          method: 'tools/call',
          params: {
            name: 'get_install_guide',
            arguments: { id: catalog.items[0].id, platform: 'constructor' },
          },
        }),
      }),
      env
    );
    const protoJson = await protoRpc.json();
    assert.equal(protoJson.result.structuredContent.compatibilityStatus, 'unknown');
    assert.equal(
      protoJson.result.structuredContent.everyday.summary.includes('native code'),
      false
    );

    // Reject invalid/future legalVersion
    const badConsentRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/account/consent', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ accepted: true, legalVersion: '9999-99-99' }),
      }),
      env
    );
    assert.equal(badConsentRes.status, 400);

    // Server-side consent persistence + self-serve account deletion (GDPR Art. 17)
    const consentRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/account/consent', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ accepted: true, legalVersion: '2026-12-21' }),
      }),
      env
    );
    assert.equal(consentRes.status, 200);
    assert.equal(db.users.get(TEST_USER.id).legal_version, '2026-12-21');

    const consentResV2 = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/account/consent', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ accepted: true, legalVersion: '2026-12-24' }),
      }),
      env
    );
    assert.equal(consentResV2.status, 200);
    assert.equal(db.users.get(TEST_USER.id).legal_version, '2026-12-24');

    // Durable rate limit window start must stay anchored (no sliding lockout)
    const rlDb = createMemoryD1();
    const { checkDurableRateLimit } = await import('../src/telemetry.js');
    const t0 = 1_000_000;
    const r1 = await checkDurableRateLimit(rlDb, 'test:win', { windowMs: 1000, maxRequests: 2, nowMs: t0 });
    const r2 = await checkDurableRateLimit(rlDb, 'test:win', { windowMs: 1000, maxRequests: 2, nowMs: t0 + 600 });
    const r3 = await checkDurableRateLimit(rlDb, 'test:win', { windowMs: 1000, maxRequests: 2, nowMs: t0 + 700 });
    const r4 = await checkDurableRateLimit(rlDb, 'test:win', { windowMs: 1000, maxRequests: 2, nowMs: t0 + 1000 });
    assert.equal(r1.allowed, true);
    assert.equal(r2.allowed, true);
    assert.equal(r3.allowed, false);
    assert.equal(r4.allowed, true);

    const delRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/account', {
        method: 'DELETE',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ confirm: 'DELETE' }),
      }),
      env
    );
    assert.equal(delRes.status, 200);
    assert.equal(db.users.has(TEST_USER.id), false);
    assert.ok((delRes.headers.get('set-cookie') || '').includes('Max-Age=0'));
  });

  it('classifies grok-cli/* as grok-build, never grok-bot, and emits accurate install guides for grok-build, grok-bot, codex, antigravity, and .mcpb items', async () => {
    assert.equal(classifyUserAgent('grok-cli/0.4.2'), 'grok-build');
    assert.equal(classifyUserAgent('grok-build/1.0'), 'grok-build');
    assert.equal(classifyUserAgent('grok_cli/0.9'), 'grok-build');
    assert.equal(classifyUserAgent('Grok-Bot/1.0'), 'grok-bot');
    assert.equal(classifyUserAgent('grokbot/1.0'), 'grok-bot');
    assert.equal(classifyUserAgent('ngrok/3.0'), 'other');

    const { worker, env, db } = makeTestWorker();
    const res = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'grok-cli/0.4.2 (darwin; arm64)',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
      env
    );
    assert.equal(res.status, 200);
    assert.equal(db.mcpCallLogs.length, 1);
    assert.equal(db.mcpCallLogs[0].client_label, 'grok-build');

    const target = catalog.items[0];
    const gbCliRes = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'get_install_guide', arguments: { id: target.id, platform: 'grok-build' } },
    });
    const gbCli = gbCliRes.body.result.structuredContent;
    assert.match(gbCli.everyday.summary, /\.grok\/skills\//);
    assert.match(gbCli.mcp.summary, /\.grok\/config\.toml/);
    assert.match(gbCli.mcp.configSnippet.toml, /^\[mcp_servers\.skilltome\]/);
    assert.equal(gbCli.cli.command, null);

    const gbBotRes = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'get_install_guide', arguments: { id: target.id, platform: 'grok-bot' } },
    });
    const gbBot = gbBotRes.body.result.structuredContent;
    assert.equal(gbBot.everyday.downloadUrl, `https://skilltome.xyz/s/${target.id}`);
    assert.equal(JSON.stringify(gbBot).includes('grokbot://'), false);
    assert.ok(gbBot.everyday.steps.some((s) => s.includes(`https://skilltome.xyz/s/${target.id}`)));
    assert.ok(gbBot.everyday.steps.some((s) => s.includes('https://mcp.skilltome.xyz/mcp')));
    assert.equal(JSON.stringify(gbBot).includes('.grokbot'), false);
    assert.equal(gbBot.cli.command, null);

    const codexRes = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'get_install_guide', arguments: { id: target.id, platform: 'codex' } },
    });
    assert.match(codexRes.body.result.structuredContent.mcp.summary, /\.codex\/config\.toml/);
    assert.match(codexRes.body.result.structuredContent.mcp.configSnippet.toml, /^\[mcp_servers\.skilltome\]/);

    // Verify conditional .mcpb / non-SKILL.md handling in inspect_ability & get_install_guide
    const customCatalog = {
      ...catalog,
      items: [
        {
          ...target,
          id: 'fixture-mcpb-server',
          type: 'mcp',
          install: {
            hasSkillMd: false,
            mcpbUrl: 'https://skilltome.xyz/bundles/fixture-mcpb-server.mcpb',
          },
        },
        {
          ...target,
          id: 'fixture-no-skillmd',
          type: 'plugin',
          install: { hasSkillMd: false },
        },
      ],
    };
    const customWorker = createWorkerHandler({ catalog: customCatalog });

    const mcpbInspect = await rpcCall(customWorker, env, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'inspect_ability', arguments: { id: 'fixture-mcpb-server' } },
    });
    assert.equal(mcpbInspect.body.result.structuredContent.downloadUrls.skillUrl, null);
    assert.equal(
      mcpbInspect.body.result.structuredContent.downloadUrls.zipUrl,
      'https://skilltome.xyz/bundles/fixture-mcpb-server.zip'
    );
    assert.equal(
      mcpbInspect.body.result.structuredContent.downloadUrls.mcpbUrl,
      'https://skilltome.xyz/bundles/fixture-mcpb-server.mcpb'
    );
    assert.equal(
      mcpbInspect.body.result.structuredContent.downloadUrls.shortUrl,
      'https://skilltome.xyz/s/fixture-mcpb-server'
    );

    const mcpbGuide = await rpcCall(customWorker, env, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'get_install_guide', arguments: { id: 'fixture-mcpb-server', platform: 'claude-desktop' } },
    });
    assert.equal(
      mcpbGuide.body.result.structuredContent.everyday.downloadUrl,
      'https://skilltome.xyz/bundles/fixture-mcpb-server.mcpb'
    );

    const noSkillGuide = await rpcCall(customWorker, env, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'get_install_guide', arguments: { id: 'fixture-no-skillmd', platform: 'claude-desktop' } },
    });
    assert.equal(
      noSkillGuide.body.result.structuredContent.everyday.downloadUrl,
      'https://skilltome.xyz/s/fixture-no-skillmd'
    );
    assert.equal(
      noSkillGuide.body.result.structuredContent.everyday.summary.includes('.skill'),
      false
    );

    // MCP items on CLI harnesses must not tell users to extract into skills/
    const mcpCodexGuide = await rpcCall(customWorker, env, {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'get_install_guide', arguments: { id: 'fixture-mcpb-server', platform: 'codex' } },
    });
    assert.equal(
      mcpCodexGuide.body.result.structuredContent.everyday.steps.join(' ').includes('.codex/skills/'),
      false
    );
    assert.equal(JSON.stringify(mcpCodexGuide.body).includes('npx skilltome'), false);

    // Canonical grok-bot filtering surfaces routines/remote MCPs/Grok plugins and excludes coding teams
    const grokRoutineSearch = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'search_abilities', arguments: { platform: 'grok-bot', type: 'routine', limit: 5 } },
    });
    assert.ok(grokRoutineSearch.body.result.structuredContent.returned >= 1);
    const grokTeamSearch = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 91,
      method: 'tools/call',
      params: { name: 'search_abilities', arguments: { platform: 'grok-bot', type: 'team', limit: 5 } },
    });
    assert.equal(grokTeamSearch.body.result.structuredContent.returned, 0);

    // get_my_kit still accepts a platform and never returns a terminal command
    const kitDb = createMemoryD1();
    const kitUser = { id: 'usr_kit_plat', name: 'Kit Plat', email: 'k@example.com' };
    kitDb.users.set(kitUser.id, kitUser);
    const { handleMcpRequest } = await import('../src/mcp.js');
    for (const plat of ['grok-bot', 'grok-build', 'chatgpt']) {
      const kRes = await handleMcpRequest(
        {
          jsonrpc: '2.0',
          id: `kit-${plat}`,
          method: 'tools/call',
          params: { name: 'get_my_kit', arguments: { platform: plat } },
        },
        catalog,
        { authUser: kitUser, authScopes: new Set(['kit:read']), db: kitDb }
      );
      assert.equal(kRes.outcome, 'ok');
      assert.equal(JSON.stringify(kRes.rpc).includes('npx'), false);
    }

    // Verify marketplace-listing returns null bundle downloads and native listingUrl in get_install_guide
    const mpCatalog = {
      ...catalog,
      items: [
        ...catalog.items,
        {
          id: 'fixture-grok-bot',
          type: 'agent',
          source: {
            kind: 'marketplace-listing',
            vendor: 'xAI',
            marketplace: 'grok-marketplace',
            listingUrl: 'https://x.ai/bot/SxqbG1NT5qEw7ggmHqQu_',
          },
          install: { hasSkillMd: false, marketplaceIds: { 'grok-bot-template': 'SxqbG1NT5qEw7ggmHqQu_' } },
          storefront: {
            displayName: 'Fixture Grok Bot',
            category: 'engineering',
            tagline: 'Pointer-only hosted bot fixture.',
            highlights: ['Grok Marketplace', 'Direct Add'],
            artifactSeed: 'frosted-orb-ring',
          },
          audit: {
            contentHash: 'e'.repeat(64),
            rubricVersion: '2.0',
            skillspectorRisk: 0,
            securityVerdict: 'pass',
            sourceScanned: false,
            craftScore: 79,
            tier: 'listed',
            harnessCompat: {
              'claude-code': 'unsupported',
              codex: 'unsupported',
              cursor: 'unsupported',
              opencode: 'unsupported',
              'gemini-cli': 'unsupported',
              'copilot-cli': 'unsupported',
              chatgpt: 'unsupported',
              antigravity: 'unsupported',
              'grok-bot': 'native',
              'grok-build': 'unsupported',
            },
          },
        },
      ],
    };
    const mpGuideRes = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 'mp-guide',
        method: 'tools/call',
        params: { name: 'get_install_guide', arguments: { id: 'fixture-grok-bot', platform: 'grok-bot' } },
      },
      mpCatalog,
      {}
    );
    const mpGuide = mpGuideRes.rpc.result.structuredContent;
    assert.equal(mpGuide.everyday.downloadUrl, 'https://x.ai/bot/SxqbG1NT5qEw7ggmHqQu_');
    assert.equal(mpGuide.license, null);
    assert.equal(mpGuide.cli.command, null);
    assert.equal(mpGuide.cli.verifyCommand, null);

    const mpInspectRes = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 'mp-inspect',
        method: 'tools/call',
        params: { name: 'inspect_ability', arguments: { id: 'fixture-grok-bot' } },
      },
      mpCatalog,
      {}
    );
    assert.equal(mpInspectRes.rpc.result.structuredContent.downloadUrls.bundleUrl, null);
    assert.equal(mpInspectRes.rpc.result.structuredContent.downloadUrls.zipUrl, null);

    // vscode alias + mcp-registry deeplink + --agent copilot
    const remoteMcpCatalog = {
      ...mpCatalog,
      items: [
        ...mpCatalog.items,
        {
          id: 'fixture-reg-mcp',
          type: 'mcp',
          source: { kind: 'remote-mcp', remoteUrl: 'https://mcp.example.com/mcp', vendor: 'Example', license: 'MIT' },
          install: { hasSkillMd: false, remoteUrl: 'https://mcp.example.com/mcp', marketplaceIds: { 'mcp-registry': 'com.example/mcp' } },
          storefront: {
            displayName: 'Fixture Reg MCP',
            category: 'engineering',
            tagline: 'Remote MCP fixture with Official Registry ID.',
            highlights: ['Hosted HTTPS', 'Registry ID'],
            artifactSeed: 'translucent-hex-prism',
          },
          audit: {
            contentHash: 'f'.repeat(64),
            rubricVersion: '2.0',
            skillspectorRisk: 0,
            securityVerdict: 'pass',
            sourceScanned: false,
            craftScore: 80,
            tier: 'listed',
            harnessCompat: {
              'claude-code': 'native',
              codex: 'native',
              cursor: 'native',
              opencode: 'native',
              'gemini-cli': 'native',
              'copilot-cli': 'native',
              chatgpt: 'native',
              antigravity: 'native',
              'grok-bot': 'native',
              'grok-build': 'native',
            },
          },
        },
      ],
    };
    const vsCodeGuideRes = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 'vscode-guide',
        method: 'tools/call',
        params: { name: 'get_install_guide', arguments: { id: 'fixture-reg-mcp', platform: 'vscode' } },
      },
      remoteMcpCatalog,
      {}
    );
    const vsCodeGuide = vsCodeGuideRes.rpc.result.structuredContent;
    assert.equal(
      vsCodeGuide.everyday.downloadUrl,
      'https://vscode.dev/redirect?url=vscode%3Amcp%2Fby-name%2Fcom.example%2Fmcp'
    );
    assert.equal(vsCodeGuide.cli.command, null);

    // cursor / grok-build remote-mcp returns cursor:// deeplink
    const cursorGuideRes = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 'cursor-guide',
        method: 'tools/call',
        params: { name: 'get_install_guide', arguments: { id: 'fixture-reg-mcp', platform: 'cursor' } },
      },
      remoteMcpCatalog,
      {}
    );
    assert.match(
      cursorGuideRes.rpc.result.structuredContent.everyday.downloadUrl,
      /^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=fixture-reg-mcp&config=/
    );

    // claude-desktop search_abilities excludes claude-code: unsupported Grok-only bot and includes Claude-compatible remote MCP
    const claudeDesktopSearchRes = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 'cd-search',
        method: 'tools/call',
        params: { name: 'search_abilities', arguments: { query: 'fixture', platform: 'claude-desktop', limit: 50 } },
      },
      remoteMcpCatalog,
      {}
    );
    const cdIds = claudeDesktopSearchRes.rpc.result.structuredContent.items.map((i) => i.id);
    assert.equal(cdIds.includes('fixture-grok-bot'), false, 'claude-desktop must exclude claude-code: unsupported Grok-only bot');
    assert.equal(cdIds.includes('fixture-reg-mcp'), true, 'claude-desktop must include Claude-compatible remote MCP');
  });
});
