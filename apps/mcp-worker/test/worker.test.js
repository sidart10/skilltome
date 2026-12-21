import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkerHandler } from '../src/worker.js';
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
      ['search_abilities', 'inspect_ability', 'list_categories', 'get_install_guide']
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
    assert.equal(init.body.result.serverInfo.name, 'skilltome-catalog-mcp');
    assert.ok(init.body.result.capabilities.tools);

    const list = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    assert.equal(list.res.status, 200);
    assert.equal(list.body.result.tools.length, 4);
    assert.deepEqual(
      list.body.result.tools.map((t) => t.name),
      ['search_abilities', 'inspect_ability', 'list_categories', 'get_install_guide']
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
    assert.ok(data.everyday.downloadUrl.endsWith(`/${target.id}.zip`));
    assert.equal(data.mcp.endpoint, 'https://mcp.skilltome.xyz/mcp');
    assert.equal(data.cli.command, `npx skilltome add ${target.id} --agent codex`);
    assert.equal(data.cli.verifyCommand, 'npx skilltome doctor');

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
    assert.equal(claudeData.cli.command, `npx skilltome add ${target.id} --agent claude`);
    assert.equal(claudeData.cli.verifyCommand, 'npx skilltome doctor');

    const copilotRes = await rpcCall(worker, env, {
      jsonrpc: '2.0',
      id: 42,
      method: 'tools/call',
      params: {
        name: 'get_install_guide',
        arguments: { id: target.id, platform: 'copilot-cli' },
      },
    });
    assert.equal(
      copilotRes.body.result.structuredContent.cli.command,
      `npx skilltome add ${target.id}`
    );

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
    assert.ok(agData.everyday.downloadUrl.endsWith(`/${target.id}.zip`));
    assert.equal(agData.cli.command, `npx skilltome add ${target.id} --agent antigravity`);
    assert.match(agData.everyday.summary, /\.agent\/skills\//);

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
    assert.equal(db.events.length, 1);

    // Assert zero PII stored in events or daily rollup
    const storedEvent = db.events[0];
    assert.deepEqual(Object.keys(storedEvent).sort(), [
      'ability_id',
      'day',
      'event_type',
      'id',
      'platform',
    ]);
    assert.equal(storedEvent.ability_id, idA);
    assert.equal(storedEvent.event_type, 'download');
    assert.equal(storedEvent.platform, 'claude-code');
    assert.equal(JSON.stringify(db.events).includes('203.0.113.42'), false);
    assert.equal(JSON.stringify(db.events).includes('user@example.com'), false);
    assert.equal(JSON.stringify(db.events).includes('usr_12345'), false);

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
    assert.equal(db.events.length, 2);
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
    assert.equal(db.events[0].day, '2026-12-20');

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
