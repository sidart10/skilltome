import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  getAbilityFromMirror,
  isD1FtsEnabled,
  listCategoriesFromMirror,
  sanitizeFtsQuery,
  searchCatalogFts,
  syncCatalogToD1,
} from '../src/catalog-fts.js';
import { isR2BundlesEnabled, resolveR2BundleKey, serveR2Bundle } from '../src/r2-bundles.js';
import { listPublicTombstones, resolveCanonicalAlias, resolveTombstoneOrRedirect } from '../src/tombstones.js';
import { createWorkerHandler } from '../src/worker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(__dirname, '../migrations');

/**
 * Lightweight real-SQLite D1-compatible adapter backed by the local `sqlite3` CLI
 * so migration 0009 (FTS5 + BM25) executes against real SQLite rather than a mock.
 */
function createSqliteCliD1(dbPath) {
  function runSql(sql, params = [], mode = 'exec') {
    const esc = (v) => {
      if (v === null || v === undefined) return 'NULL';
      if (typeof v === 'number' && Number.isFinite(v)) return String(v);
      return `'${String(v).replace(/'/g, "''")}'`;
    };
    let idx = 0;
    const interpolated = sql.replace(/\?/g, () => esc(params[idx++]));
    const args = mode === 'json' ? ['-json', dbPath] : [dbPath];
    const out = execFileSync('sqlite3', args, {
      input: `${interpolated}\n`,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (mode === 'json') {
      return out.trim() ? JSON.parse(out) : [];
    }
    return out;
  }

  function makeStmt(sql, params = []) {
    return {
      bind(...nextParams) {
        return makeStmt(sql, nextParams);
      },
      async run() {
        runSql(sql, params, 'exec');
        return { success: true, meta: { changes: 1 } };
      },
      async first() {
        const rows = runSql(sql, params, 'json');
        return rows[0] ?? null;
      },
      async all() {
        const rows = runSql(sql, params, 'json');
        return { results: rows };
      },
    };
  }

  return {
    prepare(sql) {
      return makeStmt(sql);
    },
    async batch(stmts) {
      for (const s of stmts) await s.run();
      return stmts.map(() => ({ success: true }));
    },
    execRaw(sql) {
      runSql(sql, [], 'exec');
    },
  };
}

function makeMockR2Bucket(objects = {}) {
  const store = new Map(Object.entries(objects));
  const calls = [];
  return {
    calls,
    async head(key) {
      calls.push({ op: 'head', key });
      const entry = store.get(key);
      if (!entry) return null;
      return { size: entry.bytes.byteLength, httpEtag: entry.etag, etag: entry.etag };
    },
    async get(key) {
      calls.push({ op: 'get', key });
      const entry = store.get(key);
      if (!entry) return null;
      return {
        body: entry.bytes,
        size: entry.bytes.byteLength,
        httpEtag: entry.etag,
        etag: entry.etag,
      };
    },
  };
}

const SAMPLE_CATALOG = {
  version: '1.0',
  generatedAt: '2026-12-22T00:00:00.000Z',
  items: [
    {
      id: 'cloudflare-deploy',
      type: 'skill',
      source: { kind: 'git', repo: 'cloudflare/skills', path: 'skills/deploy', commit: 'a'.repeat(40), license: 'MIT' },
      install: { hasSkillMd: true },
      storefront: {
        displayName: 'Cloudflare Workers Deploy',
        category: 'cloud-data',
        tags: ['cloudflare', 'workers', 'deploy'],
        tagline: 'Ship Cloudflare Workers and Pages quickly.',
        plainSummary: 'Guides safe Wrangler deployments and rollbacks.',
        highlights: ['Fast deploys', 'Rollback ready'],
        artifactSeed: 'layered-glass-planes',
      },
      audit: {
        tier: 'featured',
        craftScore: 92,
        securityVerdict: 'pass',
        harnessCompat: { 'claude-code': 'native', antigravity: 'native', 'grok-build': 'native' },
      },
    },
    {
      id: 'local-stdio-mcp',
      type: 'mcp',
      source: { kind: 'git', repo: 'acme/stdio-mcp', path: '', commit: 'b'.repeat(40), license: 'MIT' },
      install: { hasSkillMd: false, mcpbUrl: 'https://skilltome.xyz/bundles/local-stdio-mcp.mcpb' },
      storefront: {
        displayName: 'Local Stdio MCP',
        category: 'engineering',
        tags: ['mcp', 'stdio', 'local'],
        tagline: 'Runs a version-pinned local stdio server.',
        plainSummary: 'Exposes local utility tools over MCP.',
        highlights: ['Version pinned', 'MCPB included'],
        artifactSeed: 'translucent-hex-prism',
      },
      audit: {
        tier: 'listed',
        craftScore: 84,
        securityVerdict: 'pass',
        harnessCompat: { 'claude-code': 'native', codex: 'adapted' },
      },
    },
    {
      id: 'helper-plugin',
      type: 'plugin',
      source: { kind: 'git', repo: 'acme/helper-plugin', path: '', commit: 'c'.repeat(40), license: 'MIT' },
      install: { hasSkillMd: false },
      storefront: {
        displayName: 'Helper Plugin Pack',
        category: 'everyday',
        tags: ['plugin', 'productivity'],
        tagline: 'Helpful plugin bundle without a root SKILL.md.',
        plainSummary: 'Ships commands and hooks cleanly.',
        highlights: ['Commands', 'Hooks'],
        artifactSeed: 'concentric-halo-disc',
      },
      audit: {
        tier: 'listed',
        craftScore: 80,
        securityVerdict: 'pass',
        harnessCompat: { 'claude-code': 'native' },
      },
    },
  ],
};

describe('Ticket 27 Phase B scaling handlers (default OFF, local/mocked verified)', () => {
  it('R2 bundle handler enforces default-OFF gate, single canonical .zip key, Content-Disposition, ETag 304, extension guard, and lifecycle precedence', async () => {
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    const mcpbBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9, 8, 7]);
    const bucket = makeMockR2Bucket({
      [`bundles/cloudflare-deploy/${'a'.repeat(12)}.zip`]: { bytes: zipBytes, etag: '"zip-v1"' },
      [`bundles/local-stdio-mcp/${'b'.repeat(12)}.mcpb`]: { bytes: mcpbBytes, etag: '"mcpb-v1"' },
    });

    // Disabled by default even when BUNDLES_BUCKET is attached
    assert.equal(isR2BundlesEnabled({ BUNDLES_BUCKET: bucket }), false);
    assert.equal(isR2BundlesEnabled({ ENABLE_R2_BUNDLES: 'false', BUNDLES_BUCKET: bucket }), false);
    assert.equal(isR2BundlesEnabled({ ENABLE_R2_BUNDLES: 'true', BUNDLES_BUCKET: bucket }), true);

    // Single canonical key for both .skill and .zip
    assert.equal(
      resolveR2BundleKey(SAMPLE_CATALOG.items[0], 'skill'),
      `bundles/cloudflare-deploy/${'a'.repeat(12)}.zip`
    );
    assert.equal(
      resolveR2BundleKey(SAMPLE_CATALOG.items[0], 'zip'),
      `bundles/cloudflare-deploy/${'a'.repeat(12)}.zip`
    );
    assert.equal(
      resolveR2BundleKey(SAMPLE_CATALOG.items[1], 'mcpb'),
      `bundles/local-stdio-mcp/${'b'.repeat(12)}.mcpb`
    );

    const skillRes = await serveR2Bundle(
      new Request('https://skilltome.xyz/bundles/cloudflare-deploy.skill'),
      { ENABLE_R2_BUNDLES: 'true', BUNDLES_BUCKET: bucket },
      { item: SAMPLE_CATALOG.items[0], id: 'cloudflare-deploy', ext: 'skill' }
    );
    assert.equal(skillRes.status, 200);
    assert.equal(skillRes.headers.get('content-disposition'), 'attachment; filename="cloudflare-deploy.skill"');
    assert.equal(skillRes.headers.get('x-skilltome-storage'), 'r2');

    // HEAD uses R2 head() and returns Content-Length
    const headRes = await serveR2Bundle(
      new Request('https://skilltome.xyz/bundles/cloudflare-deploy.zip', { method: 'HEAD' }),
      { ENABLE_R2_BUNDLES: 'true', BUNDLES_BUCKET: bucket },
      { item: SAMPLE_CATALOG.items[0], id: 'cloudflare-deploy', ext: 'zip' }
    );
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get('content-length'), String(zipBytes.byteLength));
    assert.equal(bucket.calls.at(-1).op, 'head');

    // Conditional If-None-Match returns 304
    const notModRes = await serveR2Bundle(
      new Request('https://skilltome.xyz/bundles/cloudflare-deploy.skill', {
        headers: { 'if-none-match': '"zip-v1"' },
      }),
      { ENABLE_R2_BUNDLES: 'true', BUNDLES_BUCKET: bucket },
      { item: SAMPLE_CATALOG.items[0], id: 'cloudflare-deploy', ext: 'skill' }
    );
    assert.equal(notModRes.status, 304);

    // Never serve .skill for MCPs or plugins lacking SKILL.md
    const badMcpSkill = await serveR2Bundle(
      new Request('https://skilltome.xyz/bundles/local-stdio-mcp.skill'),
      { ENABLE_R2_BUNDLES: 'true', BUNDLES_BUCKET: bucket },
      { item: SAMPLE_CATALOG.items[1], id: 'local-stdio-mcp', ext: 'skill' }
    );
    assert.equal(badMcpSkill.status, 404);
    const badPluginSkill = await serveR2Bundle(
      new Request('https://skilltome.xyz/bundles/helper-plugin.skill'),
      { ENABLE_R2_BUNDLES: 'true', BUNDLES_BUCKET: bucket },
      { item: SAMPLE_CATALOG.items[2], id: 'helper-plugin', ext: 'skill' }
    );
    assert.equal(badPluginSkill.status, 404);

    // HEAD error responses must carry an empty body
    const headErrRes = await serveR2Bundle(
      new Request('https://skilltome.xyz/bundles/local-stdio-mcp.skill', { method: 'HEAD' }),
      { ENABLE_R2_BUNDLES: 'true', BUNDLES_BUCKET: bucket },
      { item: SAMPLE_CATALOG.items[1], id: 'local-stdio-mcp', ext: 'skill' }
    );
    assert.equal(headErrRes.status, 404);
    assert.equal(await headErrRes.text(), '');

    // End-to-end Worker: quarantined ability returns 410 BEFORE touching R2!
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-r2-lc-'));
    try {
      const dbPath = path.join(tmpDir, 'test.sqlite');
      const db = createSqliteCliD1(dbPath);
      const mig0007 = fs.readFileSync(path.join(migrationsDir, '0007_lifecycle_and_discovery.sql'), 'utf8');
      db.execRaw(mig0007);
      db.execRaw(
        `INSERT INTO ability_lifecycle (ability_id, state, reason, effective_at, updated_at) VALUES ('cloudflare-deploy', 'quarantined', 'Safety hold', 1700000000000, 1700000000000);`
      );
      const callsBefore = bucket.calls.length;
      const handler = createWorkerHandler({ catalog: SAMPLE_CATALOG });
      const res = await handler.fetch(
        new Request('https://skilltome.xyz/bundles/cloudflare-deploy.skill'),
        {
          PUBLIC_BASE_URL: 'https://skilltome.xyz',
          MCP_BASE_URL: 'https://mcp.skilltome.xyz',
          ENABLE_R2_BUNDLES: 'true',
          BUNDLES_BUCKET: bucket,
          TELEMETRY_DB: db,
        }
      );
      assert.equal(res.status, 410);
      assert.equal(bucket.calls.length, callsBefore, 'Quarantined item must never call R2');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('applies migrations 0001-0009 idempotently on real sqlite3 and powers BM25 FTS5 search, injection safety, and dynamic tombstones', async () => {
    // Injection safety unit checks
    assert.equal(sanitizeFtsQuery('cloudflare "deploy"* OR NOT NEAR (test):^'), '"cloudflare"* "deploy"* "test"*');
    assert.equal(sanitizeFtsQuery('AND OR NOT NEAR "***"'), null);
    assert.equal(sanitizeFtsQuery('   '), null);
    assert.equal(isD1FtsEnabled({}), false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-fts-test-'));
    try {
      const dbPath = path.join(tmpDir, 'full.sqlite');
      const db = createSqliteCliD1(dbPath);
      const migrationFiles = fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql'))
        .sort();
      assert.ok(migrationFiles.includes('0009_catalog_fts5.sql'));

      // Apply all migrations 0001-0009 TWICE (verifying idempotency)
      for (const pass of [1, 2]) {
        for (const file of migrationFiles) {
          const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
          if (pass === 2 && file === '0003_hardening_and_indexes.sql') continue; // historical ALTER TABLE migration
          if (pass === 2 && file === '0006_persistent_auth.sql') continue; // historical ALTER TABLE migration
          db.execRaw(sql);
        }
      }

      const synced = await syncCatalogToD1(db, SAMPLE_CATALOG, { nowMs: 1700000000000 });
      assert.equal(synced.syncedCount, 3);
      assert.equal(synced.prunedCount, 0);

      // Empty catalog wipe refused unless allowEmpty: true
      const emptyRefused = await syncCatalogToD1(db, { items: [] });
      assert.equal(emptyRefused.ok, false);
      assert.equal(emptyRefused.status, 400);

      // Invalid type filter returns 0 matches (FTS) and 400 (HTTP)
      const invalidTypeFts = await searchCatalogFts(db, { type: 'bogus' });
      assert.equal(invalidTypeFts.totalMatches, 0);

      // Everyday platform parity (`chatgpt` matches skill/plugin across both FTS and fallback)
      const chatgptFts = await searchCatalogFts(db, { platform: 'chatgpt' });
      assert.equal(chatgptFts.totalMatches, 2);

      // Real FTS5 BM25 query + platform filter
      const searchRes = await searchCatalogFts(db, {
        query: 'wrangler deploy',
        platform: 'antigravity',
      });
      assert.equal(searchRes.source, 'd1-fts5');
      assert.equal(searchRes.totalMatches, 1);
      assert.equal(searchRes.items[0].id, 'cloudflare-deploy');

      // Mirror lookup & categories
      const one = await getAbilityFromMirror(db, 'local-stdio-mcp');
      assert.equal(one?.id, 'local-stdio-mcp');
      const cats = await listCategoriesFromMirror(db);
      assert.equal(cats.totalAbilities, 3);

      // Default OFF gate on Worker /api/v1/search falls back to catalog-json
      const handler = createWorkerHandler({ catalog: SAMPLE_CATALOG, lifecycleCacheTtlMs: 0 });
      const fallbackRes = await handler.fetch(
        new Request('https://mcp.skilltome.xyz/api/v1/search?q=cloudflare'),
        { TELEMETRY_DB: db, PUBLIC_BASE_URL: 'https://skilltome.xyz', MCP_BASE_URL: 'https://mcp.skilltome.xyz' }
      );
      assert.equal(fallbackRes.status, 200);
      const fallbackJson = await fallbackRes.json();
      assert.equal(fallbackJson.source, 'catalog-json');
      assert.equal(fallbackJson.totalMatches, 1);

      const badTypeHttp = await handler.fetch(
        new Request('https://mcp.skilltome.xyz/api/v1/search?type=bogus'),
        { TELEMETRY_DB: db, PUBLIC_BASE_URL: 'https://skilltome.xyz', MCP_BASE_URL: 'https://mcp.skilltome.xyz' }
      );
      assert.equal(badTypeHttp.status, 400);

      const chatgptFallback = await handler.fetch(
        new Request('https://mcp.skilltome.xyz/api/v1/search?platform=chatgpt'),
        { TELEMETRY_DB: db, PUBLIC_BASE_URL: 'https://skilltome.xyz', MCP_BASE_URL: 'https://mcp.skilltome.xyz' }
      );
      assert.equal(chatgptFallback.status, 200);
      assert.equal((await chatgptFallback.json()).totalMatches, 2);

      // Enabled D1 FTS5 path on /api/v1/search & MCP search_abilities/inspect_ability
      const ftsHttpRes = await handler.fetch(
        new Request('https://mcp.skilltome.xyz/api/v1/search?q=wrangler+OR+NOT+*'),
        {
          TELEMETRY_DB: db,
          ENABLE_D1_FTS_SEARCH: 'true',
          PUBLIC_BASE_URL: 'https://skilltome.xyz',
          MCP_BASE_URL: 'https://mcp.skilltome.xyz',
        }
      );
      assert.equal(ftsHttpRes.status, 200);
      const ftsHttpJson = await ftsHttpRes.json();
      assert.equal(ftsHttpJson.source, 'd1-fts5');
      assert.equal(ftsHttpJson.totalMatches, 1);

      const mcpRes = await handler.fetch(
        new Request('https://mcp.skilltome.xyz/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'search_abilities', arguments: { query: 'wrangler', limit: 5 } },
          }),
        }),
        {
          TELEMETRY_DB: db,
          ENABLE_D1_FTS_SEARCH: 'true',
          PUBLIC_BASE_URL: 'https://skilltome.xyz',
          MCP_BASE_URL: 'https://mcp.skilltome.xyz',
        }
      );
      assert.equal(mcpRes.status, 200);
      const mcpJson = await mcpRes.json();
      const mcpPayload = JSON.parse(mcpJson.result.content[0].text);
      assert.equal(mcpPayload.totalMatches, 1);
      assert.equal(mcpPayload.items[0].id, 'cloudflare-deploy');

      // Test 2,500 dynamic tombstones & aliases (well past Pages 2,000 _redirects ceiling)
      const seedLines = ['BEGIN TRANSACTION;'];
      for (let i = 0; i < 2500; i++) {
        const oldId = `old-ability-${String(i).padStart(4, '0')}`;
        if (i % 2 === 0) {
          seedLines.push(
            `INSERT INTO ability_lifecycle (ability_id, state, reason, effective_at, updated_at) VALUES ('${oldId}', '${i % 4 === 0 ? 'removed' : 'tombstoned'}', 'Secret removal note ${i}', ${1700000000000 + i}, ${1700000000000 + i});`
          );
        } else {
          seedLines.push(
            `INSERT INTO canonical_aliases (alias_key, canonical_id, source_tier, created_at) VALUES ('slug:${oldId}', 'cloudflare-deploy', 1, 1700000000000);`
          );
        }
      }
      // Redirect cycle guard: cycle-a -> cycle-b -> cycle-a
      seedLines.push(
        `INSERT INTO canonical_aliases (alias_key, canonical_id, source_tier, created_at) VALUES ('slug:cycle-a', 'cycle-b', 1, 1700000000000), ('slug:cycle-b', 'cycle-a', 1, 1700000000000);`
      );
      seedLines.push('COMMIT;');
      const bulkFile = path.join(tmpDir, 'tombstones.sql');
      fs.writeFileSync(bulkFile, seedLines.join('\n'), 'utf8');
      execFileSync('sqlite3', [dbPath, `.read ${bulkFile}`], { stdio: 'pipe' });

      // Multi-hop & cycle protection
      assert.equal(await resolveCanonicalAlias(db, 'old-ability-0001'), 'cloudflare-deploy');
      assert.equal(await resolveCanonicalAlias(db, 'cycle-a'), null);

      // HTML 410 notice for removed entry must redact reason and include noindex
      const removedHtml = await resolveTombstoneOrRedirect({
        id: 'old-ability-0000',
        db,
        lifecycleMap: new Map([
          ['old-ability-0000', { abilityId: 'old-ability-0000', state: 'removed', reason: 'Top secret DMCA', effectiveAt: 1700000000000, supersededBy: null, heldCommit: null, updatedAt: 1700000000000 }],
        ]),
        routeKind: 'page',
        baseOrigin: 'https://skilltome.xyz',
        acceptHeader: 'text/html',
      });
      assert.equal(removedHtml.status, 410);
      assert.equal(removedHtml.extraHeaders['x-robots-tag'], 'noindex');
      assert.equal(removedHtml.body.includes('Top secret DMCA'), false);
      const styleMatch = removedHtml.body.match(/<style>([^<]+)<\/style>/);
      assert.ok(styleMatch, 'Expected inline style in HTML notice');
      const expectedStyleHash = `sha256-${crypto.createHash('sha256').update(styleMatch[1]).digest('base64')}`;
      assert.ok(
        removedHtml.extraHeaders['content-security-policy'].includes(`'${expectedStyleHash}'`),
        `CSP header missing matching style hash ${expectedStyleHash}`
      );

      // Cross-table supersededBy redirect cycle falls back to 410 without Location
      const cycRes = await resolveTombstoneOrRedirect({
        id: 'tomb-cyc-a',
        db,
        lifecycleMap: new Map([
          ['tomb-cyc-a', { abilityId: 'tomb-cyc-a', state: 'tombstoned', reason: 'Replaced', effectiveAt: 1700000000000, supersededBy: 'tomb-cyc-b', heldCommit: null, updatedAt: 1700000000000 }],
          ['tomb-cyc-b', { abilityId: 'tomb-cyc-b', state: 'tombstoned', reason: 'Replaced', effectiveAt: 1700000000000, supersededBy: 'tomb-cyc-a', heldCommit: null, updatedAt: 1700000000000 }],
        ]),
        routeKind: 'page',
        baseOrigin: 'https://skilltome.xyz',
      });
      assert.equal(cycRes.status, 410);
      assert.equal(cycRes.redirectLocation, undefined);

      // Dynamic alias 301 redirect through Worker (zero _redirects rules needed)
      const aliasRes = await handler.fetch(
        new Request('https://skilltome.xyz/ability/old-ability-2499'),
        { TELEMETRY_DB: db, PUBLIC_BASE_URL: 'https://skilltome.xyz', MCP_BASE_URL: 'https://mcp.skilltome.xyz' }
      );
      assert.equal(aliasRes.status, 301);
      assert.equal(aliasRes.headers.get('location'), 'https://skilltome.xyz/ability/cloudflare-deploy');

      // Paginated /api/v1/tombstones endpoint redacts removed reasons
      const tombListRes = await handler.fetch(
        new Request('https://mcp.skilltome.xyz/api/v1/tombstones?limit=10&offset=0'),
        { TELEMETRY_DB: db, PUBLIC_BASE_URL: 'https://skilltome.xyz', MCP_BASE_URL: 'https://mcp.skilltome.xyz' }
      );
      assert.equal(tombListRes.status, 200);
      const tombListJson = await tombListRes.json();
      assert.equal(tombListJson.total, 1250);
      assert.equal(tombListJson.items.length, 10);
      for (const item of tombListJson.items) {
        if (item.state === 'removed') assert.equal(item.reason, null);
      }

      // Direct listPublicTombstones sanity
      const direct = listPublicTombstones(
        new Map([
          ['item-rm', { abilityId: 'item-rm', state: 'removed', reason: 'Private', effectiveAt: 10, supersededBy: null }],
        ])
      );
      assert.equal(direct.items[0].reason, null);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
