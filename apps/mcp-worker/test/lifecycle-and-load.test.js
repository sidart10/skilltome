import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkerHandler } from '../src/worker.js';
import { createMemoryD1, createRateLimiter } from '../src/telemetry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../migrations');
const catalogPath = path.resolve(__dirname, '../../web/src/data/catalog.json');
const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));

const ADMIN_TOKEN = 'adm_test_secret_token_0123456789abcdef';
const TEST_USER = { id: 'usr_lifecycle_1', name: 'Lifecycle Tester', email: 'lc@example.com' };

function makeEnv(db, overrides = {}) {
  return {
    TELEMETRY_DB: db,
    PUBLIC_BASE_URL: 'https://skilltome.xyz',
    MCP_BASE_URL: 'https://mcp.skilltome.xyz',
    ADMIN_API_TOKEN: ADMIN_TOKEN,
    ...overrides,
  };
}

function makeWorker(db, extraOptions = {}) {
  const rateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 200 });
  return createWorkerHandler({
    catalog,
    rateLimiter,
    now: () => Date.parse('2026-12-22T10:00:00Z'),
    resolveAuth: async (req) => {
      if (req.headers.get('cookie') === 'session=alice') {
        return { user: TEST_USER, authMethod: 'session', scopes: new Set(['kit:read', 'kit:write']) };
      }
      if (req.headers.get('authorization') === 'Bearer st_live_test_token_1234567890abcdef') {
        return { user: TEST_USER, authMethod: 'token', scopes: new Set(['kit:read', 'kit:write']) };
      }
      return null;
    },
    ...extraOptions,
  });
}

async function rpc(worker, env, payload, headers = {}) {
  const res = await worker.fetch(
    new Request('https://mcp.skilltome.xyz/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(payload),
    }),
    env
  );
  return { res, body: await res.json() };
}

describe('@skilltome/mcp-worker — load_ability, D1 migration 0007 & 5-state lifecycle engine', () => {
  it('applies migrations 0001-0007 sequentially on real SQLite with zero breakage and enforces CHECK constraints', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-d1-mig-'));
    const dbPath = path.join(tmp, 'test.sqlite');
    try {
      const files = fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql'))
        .sort();
      assert.ok(files.includes('0007_lifecycle_and_discovery.sql'));

      for (const file of files) {
        const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
        execFileSync('sqlite3', [dbPath], { input: sql, stdio: ['pipe', 'pipe', 'pipe'] });
      }
      // Verify 0007 is idempotent when re-applied
      const mig0007 = fs.readFileSync(path.join(migrationsDir, '0007_lifecycle_and_discovery.sql'), 'utf8');
      execFileSync('sqlite3', [dbPath], { input: mig0007, stdio: ['pipe', 'pipe', 'pipe'] });

      const tables = execFileSync('sqlite3', [dbPath, '.tables'], { encoding: 'utf8' });
      for (const tbl of [
        'user',
        'kits',
        'kit_items',
        'oauth_tokens',
        'mcp_call_logs',
        'ability_lifecycle',
        'runtime_config',
        'canonical_aliases',
        'seen_repos',
      ]) {
        assert.ok(tables.includes(tbl), `Missing table "${tbl}" in migrated DB`);
      }

      const defaultFlag = execFileSync(
        'sqlite3',
        [dbPath, "SELECT value FROM runtime_config WHERE key = 'auto_merge_enabled';"],
        { encoding: 'utf8' }
      ).trim();
      assert.equal(defaultFlag, '0', 'auto_merge_enabled must default to disabled (0)');

      for (const state of ['active', 'drift-hold', 'quarantined', 'tombstoned', 'removed']) {
        execFileSync('sqlite3', [
          dbPath,
          `INSERT OR REPLACE INTO ability_lifecycle (ability_id, state, reason, effective_at, updated_at) VALUES ('sample-${state}', '${state}', 'test', 1000, 1000);`,
        ]);
      }

      assert.throws(() => {
        execFileSync(
          'sqlite3',
          [
            dbPath,
            "INSERT INTO ability_lifecycle (ability_id, state, effective_at, updated_at) VALUES ('bad-state', 'bogus', 1000, 1000);",
          ],
          { stdio: ['pipe', 'pipe', 'pipe'] }
        );
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('serves load_ability on /mcp and /mcp/personal with verbatim short doc + fallback, blocks suppressed states, and logs zero PII', async () => {
    const db = createMemoryD1();
    db.users.set(TEST_USER.id, TEST_USER);
    const env = makeEnv(db);
    const target = catalog.items[0];
    const worker = makeWorker(db, {
      fetchShortDoc: async (item) =>
        item.id === target.id ? '# Verbatim Test Skill\n\nFollow step 1 cleanly.\n' : null,
    });

    // Public /mcp call returns verbatim short doc
    const pubCall = await rpc(worker, env, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'load_ability', arguments: { id: target.id } },
    });
    assert.equal(pubCall.res.status, 200);
    const data = pubCall.body.result.structuredContent;
    assert.equal(data.id, target.id);
    assert.equal(data.status, 'active');
    assert.equal(data.contentType, 'text/plain; charset=utf-8');
    assert.equal(data.shortUrl, `https://skilltome.xyz/s/${target.id}`);
    assert.equal(data.content, '# Verbatim Test Skill\n\nFollow step 1 cleanly.\n');
    assert.equal(data.warning, null);

    // Authenticated /mcp/personal call works and logs tool_name without content or ability id
    const personalRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp/personal', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer st_live_test_token_1234567890abcdef',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'load_ability', arguments: { id: catalog.items[1].id } },
        }),
      }),
      env
    );
    assert.equal(personalRes.status, 200);
    const personalJson = await personalRes.json();
    assert.match(personalJson.result.structuredContent.content, /^---\n/);

    assert.equal(db.mcpCallLogs.length, 2);
    assert.equal(db.mcpCallLogs[1].tool_name, 'load_ability');
    assert.equal(JSON.stringify(db.mcpCallLogs[1]).includes('Verbatim Test Skill'), false);
    assert.equal(JSON.stringify(db.mcpCallLogs[1]).includes(catalog.items[1].id), false);

    // Verify GET /s/:id works before quarantine
    const shortRes = await worker.fetch(new Request(`https://mcp.skilltome.xyz/s/${target.id}`), env);
    assert.equal(shortRes.status, 200);
    assert.match(shortRes.headers.get('content-type') || '', /text\/plain/);
    assert.equal(await shortRes.text(), '# Verbatim Test Skill\n\nFollow step 1 cleanly.\n');
  });

  it('suppresses quarantined, tombstoned, and removed items immediately across MCP, REST, bundles, trending, and preserves My Kit', async () => {
    const db = createMemoryD1();
    db.users.set(TEST_USER.id, TEST_USER);
    const env = makeEnv(db);
    const worker = makeWorker(db);
    const [itemQ, itemT, itemR, itemReplacement, itemHold] = catalog.items;

    // Seed My Kit with items that will transition to quarantined, tombstoned, removed, and drift-hold
    for (const item of [itemQ, itemT, itemR, itemHold]) {
      const saveRes = await worker.fetch(
        new Request('https://mcp.skilltome.xyz/api/v1/kit/items', {
          method: 'POST',
          headers: {
            cookie: 'session=alice',
            origin: 'https://skilltome.xyz',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ abilityId: item.id }),
        }),
        env
      );
      assert.equal(saveRes.status, 200);
    }

    // Seed telemetry trending for quarantined item
    await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/telemetry/event', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ abilityId: itemQ.id, eventType: 'view', platform: 'web' }),
      }),
      env
    );

    // Admin kill switch defaults to false, rejects user token & missing auth, and toggles cleanly
    assert.equal(
      (await worker.fetch(new Request('https://mcp.skilltome.xyz/api/v1/admin/config/auto-merge'), env)).status,
      401
    );
    assert.equal(
      (
        await worker.fetch(new Request('https://mcp.skilltome.xyz/api/v1/admin/config/auto-merge'), {
          ...env,
          ADMIN_API_TOKEN: '',
        })
      ).status,
      503
    );
    assert.equal(
      (
        await worker.fetch(
          new Request('https://mcp.skilltome.xyz/api/v1/admin/config/auto-merge', {
            headers: { authorization: 'Bearer st_live_test_token_1234567890abcdef' },
          }),
          env
        )
      ).status,
      401
    );
    const getFlag0 = await (
      await worker.fetch(
        new Request('https://mcp.skilltome.xyz/api/v1/admin/config/auto-merge', {
          headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
        }),
        env
      )
    ).json();
    assert.equal(getFlag0.autoMergeEnabled, false);

    const setFlag1 = await (
      await worker.fetch(
        new Request('https://mcp.skilltome.xyz/api/v1/admin/config/auto-merge', {
          method: 'PUT',
          headers: {
            authorization: `Bearer ${ADMIN_TOKEN}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ enabled: true }),
        }),
        env
      )
    ).json();
    assert.equal(setFlag1.autoMergeEnabled, true);

    // Transition lifecycle states via admin API
    const adminPut = (id, body) =>
      worker.fetch(
        new Request(`https://mcp.skilltome.xyz/api/v1/admin/lifecycle/${id}`, {
          method: 'PUT',
          headers: {
            authorization: `Bearer ${ADMIN_TOKEN}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
        }),
        env
      );

    assert.equal(
      (await adminPut(itemQ.id, { state: 'quarantined', reason: 'Critical rule hit on pinned SHA' })).status,
      200
    );
    assert.equal(
      (await adminPut(itemT.id, { state: 'tombstoned', reason: 'Superseded by canonical', supersededBy: itemReplacement.id })).status,
      200
    );
    assert.equal((await adminPut(itemR.id, { state: 'removed', reason: 'Confidential takedown reason' })).status, 200);
    assert.equal(
      (await adminPut(itemHold.id, { state: 'drift-hold', reason: 'New SHA failed check', heldCommit: 'a'.repeat(40) })).status,
      200
    );

    // 1. REST catalog & trending exclude quarantined/tombstoned/removed immediately
    const catRes = await (await worker.fetch(new Request('https://mcp.skilltome.xyz/api/v1/catalog.json'), env)).json();
    const catIds = new Set(catRes.items.map((i) => i.id));
    assert.equal(catIds.has(itemQ.id), false);
    assert.equal(catIds.has(itemT.id), false);
    assert.equal(catIds.has(itemR.id), false);
    assert.equal(catIds.has(itemHold.id), true);

    const trendRes = await (
      await worker.fetch(new Request('https://mcp.skilltome.xyz/api/v1/telemetry/trending'), env)
    ).json();
    assert.equal(trendRes.items.some((r) => r.abilityId === itemQ.id), false);

    // Public lifecycle endpoint redacts removed reason
    const lcPublic = await (await worker.fetch(new Request('https://mcp.skilltome.xyz/api/v1/lifecycle'), env)).json();
    assert.equal(lcPublic.overrides[itemQ.id].state, 'quarantined');
    assert.equal(lcPublic.overrides[itemR.id].reason, null);

    // 2. Bundle / short-doc / ability endpoints
    for (const ext of ['skill', 'zip', 'mcpb']) {
      const bq = await worker.fetch(new Request(`https://mcp.skilltome.xyz/bundles/${itemQ.id}.${ext}`), env);
      assert.equal(bq.status, 410);
      const br = await worker.fetch(new Request(`https://mcp.skilltome.xyz/bundles/${itemR.id}.${ext}`), env);
      assert.equal(br.status, 410);
      assert.equal((await br.text()).includes('Confidential takedown'), false);
    }

    const qApi = await worker.fetch(new Request(`https://mcp.skilltome.xyz/api/v1/abilities/${itemQ.id}.json`), env);
    assert.equal(qApi.status, 200);
    const qApiJson = await qApi.json();
    assert.equal(qApiJson.status, 'quarantined');
    assert.equal(qApiJson.downloads, undefined);

    const qPage = await worker.fetch(new Request(`https://mcp.skilltome.xyz/ability/${itemQ.id}`), env);
    assert.equal(qPage.status, 200);
    assert.equal(qPage.headers.get('x-robots-tag'), 'noindex');

    const tBundle = await worker.fetch(new Request(`https://mcp.skilltome.xyz/bundles/${itemT.id}.skill`), env);
    assert.equal(tBundle.status, 301);
    assert.equal(tBundle.headers.get('location'), `https://skilltome.xyz/bundles/${itemReplacement.id}.skill`);

    const tPage = await worker.fetch(new Request(`https://mcp.skilltome.xyz/ability/${itemT.id}`), env);
    assert.equal(tPage.status, 301);
    assert.equal(tPage.headers.get('location'), `https://skilltome.xyz/ability/${itemReplacement.id}`);

    const tShort = await worker.fetch(new Request(`https://mcp.skilltome.xyz/s/${itemT.id}`), env);
    assert.equal(tShort.status, 301);
    assert.equal(tShort.headers.get('location'), `https://skilltome.xyz/s/${itemReplacement.id}`);

    const rShort = await worker.fetch(new Request(`https://mcp.skilltome.xyz/s/${itemR.id}`), env);
    assert.equal(rShort.status, 410);

    // 3. MCP tools suppress quarantined/removed/tombstoned & warn on drift-hold
    for (const badId of [itemQ.id, itemT.id, itemR.id]) {
      for (const toolName of ['load_ability', 'inspect_ability', 'get_install_guide']) {
        const res = await rpc(worker, env, {
          jsonrpc: '2.0',
          id: `${toolName}-${badId}`,
          method: 'tools/call',
          params: { name: toolName, arguments: { id: badId } },
        });
        assert.equal(res.body.result.isError, true, `${toolName} must refuse ${badId}`);
        assert.equal(res.body.result.structuredContent, undefined);
      }
    }

    const holdLoad = await rpc(worker, env, {
      jsonrpc: '2.0',
      id: 'load-hold',
      method: 'tools/call',
      params: { name: 'load_ability', arguments: { id: itemHold.id } },
    });
    assert.equal(holdLoad.body.result.structuredContent.status, 'drift-hold');
    assert.ok(holdLoad.body.result.structuredContent.warning);

    const searchRes = await rpc(worker, env, {
      jsonrpc: '2.0',
      id: 'search-q',
      method: 'tools/call',
      params: { name: 'search_abilities', arguments: { query: itemQ.id, limit: 50 } },
    });
    assert.equal(searchRes.body.result.structuredContent.items.some((i) => i.id === itemQ.id), false);

    // 4. My Kit preserves ALL saved rows with explicit statuses & redacts removed item content
    const kitRes = await (
      await worker.fetch(
        new Request('https://mcp.skilltome.xyz/api/v1/kit', {
          headers: { cookie: 'session=alice' },
        }),
        env
      )
    ).json();
    assert.deepEqual(kitRes.kit.abilityIds, [itemQ.id, itemT.id, itemR.id, itemHold.id]);
    assert.equal(kitRes.kit.items.length, 4);
    const statusById = new Map(kitRes.kit.itemStatuses.map((s) => [s.id, s]));
    assert.equal(statusById.get(itemQ.id).status, 'quarantined');
    assert.equal(statusById.get(itemT.id).status, 'tombstoned');
    assert.equal(statusById.get(itemT.id).supersededBy, itemReplacement.id);
    assert.equal(statusById.get(itemR.id).status, 'removed');
    assert.equal(statusById.get(itemR.id).reason, null);
    assert.equal(kitRes.kit.items[2].storefront.displayName, 'Removed item');
    assert.equal(statusById.get(itemHold.id).status, 'drift-hold');

    // Re-adding quarantined item is rejected (410), while removing it succeeds
    const reAddQ = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/kit/items', {
        method: 'POST',
        headers: {
          cookie: 'session=alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ abilityId: itemQ.id }),
      }),
      env
    );
    assert.equal(reAddQ.status, 410);

    const delQ = await worker.fetch(
      new Request(`https://mcp.skilltome.xyz/api/v1/kit/items/${itemQ.id}`, {
        method: 'DELETE',
        headers: { cookie: 'session=alice', origin: 'https://skilltome.xyz' },
      }),
      env
    );
    assert.equal(delQ.status, 200);
    assert.equal((await delQ.json()).kit.abilityIds.includes(itemQ.id), false);

    // HEAD support on lifecycle routes
    const headQ = await worker.fetch(
      new Request(`https://mcp.skilltome.xyz/bundles/${itemQ.id}.skill`, { method: 'HEAD' }),
      env
    );
    assert.equal(headQ.status, 410);
    assert.equal(await headQ.text(), '');

    // Reject st_oauth_ and session cookies on admin routes, verify private CORS + NO_STORE_HEADERS
    const oauthAdm = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/admin/lifecycle', {
        headers: {
          authorization: 'Bearer st_oauth_test_token_1234567890abcdef',
          origin: 'https://evil.example',
        },
      }),
      env
    );
    assert.equal(oauthAdm.status, 401);
    assert.equal(oauthAdm.headers.get('access-control-allow-origin'), null);
    assert.match(oauthAdm.headers.get('cache-control') || '', /no-store/);

    const cookieAdm = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/admin/lifecycle', {
        headers: { cookie: 'session=alice' },
      }),
      env
    );
    assert.equal(cookieAdm.status, 401);

    // Reject indirect redirect cycles (a -> b -> a), self-ref, non-tombstoned supersededBy, and non-hold heldCommit
    assert.equal(
      (await adminPut(itemReplacement.id, { state: 'tombstoned', supersededBy: itemT.id })).status,
      400
    );
    assert.equal(
      (await adminPut(itemReplacement.id, { state: 'tombstoned', supersededBy: itemReplacement.id })).status,
      400
    );
    assert.equal(
      (await adminPut(itemReplacement.id, { state: 'active', supersededBy: itemQ.id })).status,
      400
    );
    assert.equal(
      (await adminPut(itemReplacement.id, { state: 'active', heldCommit: 'b'.repeat(40) })).status,
      400
    );

    // Same-origin guard prevents 302 self-redirect loops & self-fetch recursion
    const sameOriginWorker = makeWorker(db);
    const sameOriginEnv = { ...env, PUBLIC_BASE_URL: 'https://mcp.skilltome.xyz' };
    const activeItem = catalog.items[10];
    const selfBundle = await sameOriginWorker.fetch(
      new Request(`https://mcp.skilltome.xyz/bundles/${activeItem.id}.skill`),
      sameOriginEnv
    );
    assert.notEqual(selfBundle.status, 302);
    const selfPage = await sameOriginWorker.fetch(
      new Request(`https://mcp.skilltome.xyz/ability/${activeItem.id}`),
      sameOriginEnv
    );
    assert.notEqual(selfPage.status, 302);
    const selfShort = await sameOriginWorker.fetch(
      new Request(`https://mcp.skilltome.xyz/s/${activeItem.id}`),
      sameOriginEnv
    );
    assert.equal(selfShort.status, 200);
    assert.match(await selfShort.text(), /^---\n/);

    // Trending backfills suppressed top-ranked item to honor requested limit
    const trendItem2 = catalog.items[11];
    for (let i = 0; i < 3; i++) {
      await worker.fetch(
        new Request('https://mcp.skilltome.xyz/api/v1/telemetry/event', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ abilityId: trendItem2.id, eventType: 'view', platform: 'web' }),
        }),
        env
      );
    }
    const backfilled = await (
      await worker.fetch(new Request('https://mcp.skilltome.xyz/api/v1/telemetry/trending?limit=1'), env)
    ).json();
    assert.equal(backfilled.items.length, 1);
    assert.equal(backfilled.items[0].abilityId, trendItem2.id);

    // Real fetchImpl path for loadShortDocForAbility: reject JSON/HTML content-type, cache text/plain, fallback on null
    let fetchCalls = 0;
    let nextCtype = 'application/json';
    let nextBody = '{"nope":true}';
    const fetchWorker = makeWorker(db, {
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response(nextBody, { status: 200, headers: { 'content-type': nextCtype } });
      },
    });
    const jsonFallback = await (
      await fetchWorker.fetch(new Request(`https://mcp.skilltome.xyz/s/${activeItem.id}`), env)
    ).text();
    assert.match(jsonFallback, /^---\n/, 'application/json must be rejected and fall back');
    nextCtype = 'text/plain; charset=utf-8';
    nextBody = '# Cached Raw Doc\n\nServed cleanly.\n';
    const doc1 = await (
      await fetchWorker.fetch(new Request(`https://mcp.skilltome.xyz/s/${activeItem.id}`), env)
    ).text();
    const doc2 = await (
      await fetchWorker.fetch(new Request(`https://mcp.skilltome.xyz/s/${activeItem.id}`), env)
    ).text();
    assert.equal(doc1, nextBody);
    assert.equal(doc2, nextBody);
    assert.equal(fetchCalls, 2, 'Second valid text/plain fetch must hit shortDocCache');
  });
});
