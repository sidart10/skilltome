#!/usr/bin/env node
/**
 * Synthetic scaling benchmark for Skilltome Platform v2 (Ticket 27).
 * Synthesizes N schema-valid abilities across all 6 component types and 13 categories,
 * verifies slim `catalog-index.json` size, SSR 18-card payload reduction, client
 * search latency, Worker JSON.parse() CPU timing, and SQLite FTS5 BM25 query latency.
 *
 * Usage:
 *   node scripts/benchmark-scaling.mjs [--items 1000] [--json]
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { COMPONENT_TYPES } from '../packages/schema/src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..');

function getArg(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const itemCount = Number(getArg('--items', '1000'));
const jsonMode = process.argv.includes('--json');

if (!Number.isInteger(itemCount) || itemCount < 100 || itemCount > 10_000) {
  console.error('Invalid --items count (expected integer 100..10000).');
  process.exit(1);
}

const CATEGORIES = [
  'engineering',
  'design',
  'product',
  'cloud-data',
  'research',
  'everyday',
  'video-film',
  'writing',
  '3d-printing',
  'audio-voice',
  'automation',
  'security',
  'agent-teams',
];
const OWNERS = ['openai', 'anthropics', 'google', 'cloudflare', 'vercel-labs', 'microsoft', 'acme-oss', 'stripe'];
const SAMPLE_QUERIES = [
  'design',
  'cloudflare',
  'postgres',
  'audio',
  'grok',
  'security',
  'routine',
  'analytics',
  'browser',
  'writing',
  'pdf',
  'stripe',
  'workflow',
  'deploy',
  'research',
  'mcp',
  'video',
  'review',
  'memory',
  'testing',
  'api',
  'debug',
  'summary',
  'inbox',
  'docs',
];

function buildSyntheticCatalog(n) {
  const items = [];
  for (let i = 0; i < n; i++) {
    const type = COMPONENT_TYPES[i % COMPONENT_TYPES.length];
    const category = CATEGORIES[i % CATEGORIES.length];
    const owner = OWNERS[i % OWNERS.length];
    const id = `synth-${type}-${String(i).padStart(4, '0')}`;
    const isRemote = type === 'mcp' && i % 3 === 0;
    const sha = i.toString(16).padStart(40, 'a').slice(0, 40);
    items.push({
      id,
      type,
      addedAt: '2026-12-22T00:00:00.000Z',
      source: isRemote
        ? {
            kind: 'remote-mcp',
            remoteUrl: `https://mcp-${i}.example.com/mcp`,
            vendor: owner,
            namespace: `com.${owner}/${id}`,
            authMode: 'oauth2',
          }
        : {
            kind: 'git',
            repo: `${owner}/agent-pack-${i % 20}`,
            path: `skills/${id}`,
            commit: sha,
            license: 'MIT',
          },
      install: {
        hasSkillMd: type !== 'mcp' && !isRemote,
        ...(isRemote ? { remoteUrl: `https://mcp-${i}.example.com/mcp` } : {}),
      },
      storefront: {
        displayName: `Synthetic ${category} ${type} ${i}`,
        category,
        tags: [category, type, owner, 'workflow'],
        tagline: `Concise ${category} automation helper for ${type} workflows (#${i}).`,
        plainSummary:
          'Detailed synthetic plain-English summary included in full catalog.json but stripped from the slim catalog-index.json payload so gallery loading stays fast at scale.',
        highlights: ['Fast setup', 'Verified permissions'],
        artifactSeed: 'layered-glass-planes',
      },
      audit: {
        tier: i % 5 === 0 ? 'featured' : 'listed',
        craftScore: 70 + (i % 28),
        securityVerdict: 'pass',
        harnessCompat: {
          'claude-code': 'native',
          antigravity: 'native',
          codex: 'adapted',
          'grok-bot': 'adapted',
          'grok-build': 'native',
        },
      },
    });
  }
  return { version: '1.0', generatedAt: '2026-12-22T00:00:00.000Z', items };
}

function projectSlim(item) {
  return {
    id: item.id,
    type: item.type,
    addedAt: item.addedAt,
    source: item.source,
    install: item.install,
    storefront: {
      displayName: item.storefront.displayName,
      category: item.storefront.category,
      tags: item.storefront.tags,
      tagline: item.storefront.tagline,
      highlights: [],
      artifactSeed: item.storefront.artifactSeed,
    },
    audit: item.audit,
  };
}

const fullCatalog = buildSyntheticCatalog(itemCount);
const fullJsonStr = JSON.stringify(fullCatalog);
const slimIndex = {
  version: fullCatalog.version,
  generatedAt: fullCatalog.generatedAt,
  totalCount: fullCatalog.items.length,
  items: fullCatalog.items.map(projectSlim),
};
const slimJsonStr = JSON.stringify(slimIndex);
const slimGzipBytes = zlib.gzipSync(Buffer.from(slimJsonStr), { level: 9 }).length;
const ssr18Str = JSON.stringify(slimIndex.items.slice(0, 18));
const fullIslandBytes = Buffer.byteLength(slimJsonStr, 'utf8');
const ssr18Bytes = Buffer.byteLength(ssr18Str, 'utf8');
const ssrReductionPct = Number(((1 - ssr18Bytes / fullIslandBytes) * 100).toFixed(1));

// Measure JSON.parse() average across 15 iterations (Worker Free 10 ms CPU comparison)
const parseRuns = 15;
const tParseStart = performance.now();
for (let i = 0; i < parseRuns; i++) {
  JSON.parse(slimJsonStr);
}
const jsonParseAvgMs = Number(((performance.now() - tParseStart) / parseRuns).toFixed(3));

// Measure precomputed client searchIndex latency across 50 queries
const searchIndex = new Map();
for (const item of slimIndex.items) {
  searchIndex.set(
    item.id,
    [
      item.id,
      item.storefront.displayName,
      item.storefront.tagline,
      ...item.storefront.highlights,
      item.storefront.category,
      ...(item.storefront.tags ?? []),
      item.type,
      item.source.repo ?? item.source.vendor ?? '',
    ]
      .join(' ')
      .toLowerCase()
  );
}

const queryTimings = [];
for (let i = 0; i < 50; i++) {
  const q = SAMPLE_QUERIES[i % SAMPLE_QUERIES.length];
  const t0 = performance.now();
  slimIndex.items.filter((item) => (searchIndex.get(item.id) ?? '').includes(q));
  queryTimings.push(performance.now() - t0);
}
queryTimings.sort((a, b) => a - b);
const searchAvgMs = Number((queryTimings.reduce((a, b) => a + b, 0) / queryTimings.length).toFixed(3));
const searchP95Ms = Number(queryTimings[Math.floor(queryTimings.length * 0.95)].toFixed(3));

// Measure real SQLite FTS5 BM25 query latency via sqlite3 CLI when available
let ftsResult = { available: false };
try {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-bench-'));
  const dbPath = path.join(tmpDir, 'bench.sqlite');
  const mig0009 = path.join(appRoot, 'apps/mcp-worker/migrations/0009_catalog_fts5.sql');
  try {
    if (fs.existsSync(mig0009)) {
      const schemaSql = fs.readFileSync(mig0009, 'utf8');
      const esc = (s) => `'${String(s ?? '').replace(/'/g, "''")}'`;
      const lines = ['BEGIN TRANSACTION;'];
      for (const item of fullCatalog.items) {
        lines.push(
          `INSERT INTO abilities_mirror (id, type, category, tier, craft_score, display_name, tagline, repo, vendor, source_kind, tags_json, compat_json, payload_json, updated_at) VALUES (${esc(item.id)}, ${esc(item.type)}, ${esc(item.storefront.category)}, ${esc(item.audit.tier)}, ${item.audit.craftScore}, ${esc(item.storefront.displayName)}, ${esc(item.storefront.tagline)}, ${esc(item.source.repo || '')}, ${esc(item.source.vendor || '')}, ${esc(item.source.kind)}, ${esc(JSON.stringify(item.storefront.tags))}, ${esc(JSON.stringify(item.audit.harnessCompat))}, ${esc(JSON.stringify(item))}, 1700000000000);`
        );
        lines.push(
          `INSERT INTO abilities_fts (id, display_name, tagline, plain_summary, tags, category, repo, vendor) VALUES (${esc(item.id)}, ${esc(item.storefront.displayName)}, ${esc(item.storefront.tagline)}, ${esc(item.storefront.plainSummary)}, ${esc(item.storefront.tags.join(' '))}, ${esc(item.storefront.category)}, ${esc(item.source.repo || '')}, ${esc(item.source.vendor || '')});`
        );
      }
      lines.push('COMMIT;');
      const sqlFile = path.join(tmpDir, 'seed.sql');
      fs.writeFileSync(sqlFile, `${schemaSql}\n${lines.join('\n')}\n`, 'utf8');
      execFileSync('sqlite3', [dbPath, `.read ${sqlFile}`], { stdio: 'pipe' });

      const ftsStart = performance.now();
      const out = execFileSync(
        'sqlite3',
        [
          dbPath,
          "SELECT m.id, bm25(abilities_fts) AS score FROM abilities_fts JOIN abilities_mirror m ON m.id = abilities_fts.id WHERE abilities_fts MATCH '\"cloudflare\"*' ORDER BY score LIMIT 10;",
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      );
      const ftsQueryMs = Number((performance.now() - ftsStart).toFixed(2));
      const matchedRows = out.trim() ? out.trim().split('\n').length : 0;
      const dbBytes = fs.statSync(dbPath).size;
      ftsResult = {
        available: true,
        dbBytes,
        queryWithCliSpawnMs: ftsQueryMs,
        matchedRows,
      };
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
} catch (err) {
  ftsResult = { available: false, error: err instanceof Error ? err.message : String(err) };
}

const fullRawBytes = Buffer.byteLength(fullJsonStr, 'utf8');
const slimRawBytes = Buffer.byteLength(slimJsonStr, 'utf8');

assert.ok(slimRawBytes < 750_000, `catalog-index.json raw ${slimRawBytes} exceeds 750 KB threshold`);
assert.ok(slimGzipBytes < 160_000, `catalog-index.json gzip ${slimGzipBytes} exceeds 160 KB threshold`);
assert.ok(ssr18Bytes < 25_000, `SSR 18-card payload ${ssr18Bytes} exceeds 25 KB threshold`);
assert.ok(searchAvgMs < 5, `Client search avg ${searchAvgMs}ms exceeds 5ms`);
assert.ok(searchP95Ms < 10, `Client search p95 ${searchP95Ms}ms exceeds 10ms`);

const report = {
  ok: true,
  items: itemCount,
  fullCatalogMinifiedBytes: fullRawBytes,
  slimIndexMinifiedBytes: slimRawBytes,
  slimIndexGzipBytes: slimGzipBytes,
  ssr18PayloadBytes: ssr18Bytes,
  ssrPayloadReductionPct: ssrReductionPct,
  jsonParseAvgMs,
  clientSearchAvgMs: searchAvgMs,
  clientSearchP95Ms: searchP95Ms,
  sqliteFts5: ftsResult,
};

if (jsonMode) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`Skilltome Scaling Benchmark (${itemCount} synthetic abilities):`);
  console.log(`  Full catalog minified:     ${(fullRawBytes / 1024).toFixed(1)} KB`);
  console.log(`  Slim index minified / gz:  ${(slimRawBytes / 1024).toFixed(1)} KB / ${(slimGzipBytes / 1024).toFixed(1)} KB`);
  console.log(`  SSR 18-card payload:       ${(ssr18Bytes / 1024).toFixed(1)} KB (-${ssrReductionPct}% vs full island)`);
  console.log(`  JSON.parse() avg (local):  ${jsonParseAvgMs} ms`);
  console.log(`  Client search avg / p95:   ${searchAvgMs} ms / ${searchP95Ms} ms`);
  if (ftsResult.available) {
    console.log(
      `  SQLite FTS5 DB / query:    ${(ftsResult.dbBytes / 1024).toFixed(1)} KB / ${ftsResult.queryWithCliSpawnMs} ms (${ftsResult.matchedRows} hits, incl. CLI spawn)`
    );
  }
}
