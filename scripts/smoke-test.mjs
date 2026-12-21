#!/usr/bin/env node
/**
 * Automated smoke-test suite for Skilltome storefront (Cloudflare Pages / local)
 * and hosted MCP Worker + D1 telemetry.
 *
 * Usage:
 *   node scripts/smoke-test.mjs --web-url http://skilltome.localhost
 *   node scripts/smoke-test.mjs --web-url https://skilltome.dev --mcp-url https://mcp.skilltome.dev
 */
import assert from 'node:assert/strict';
import { validateCatalogIndex } from '../packages/schema/src/index.js';

function getArg(flag, fallback = null) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1].replace(/\/$/, '') : fallback;
}

const webUrl = getArg('--web-url', 'http://skilltome.localhost');
const mcpUrl = getArg('--mcp-url', null);

async function check(label, fn) {
  try {
    await fn();
    console.log(`  PASS  ${label}`);
  } catch (err) {
    console.error(`  FAIL  ${label}: ${err.message}`);
    process.exitCode = 1;
  }
}

console.log(`Skilltome Smoke Test — Web: ${webUrl}${mcpUrl ? ` | MCP: ${mcpUrl}` : ''}`);

let firstId = null;

await check('GET / returns 200 HTML storefront', async () => {
  const res = await fetch(`${webUrl}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Give your AI new abilities/i);
});

await check('GET /submit returns 200 HTML repo submission page', async () => {
  const res = await fetch(`${webUrl}/submit`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Submit/i);
});

await check('GET /api/v1/catalog.json validates strictly against @skilltome/schema (50–100 items)', async () => {
  const res = await fetch(`${webUrl}/api/v1/catalog.json`);
  assert.equal(res.status, 200);
  const json = await res.json();
  const checkRes = validateCatalogIndex(json);
  assert.equal(checkRes.valid, true, checkRes.errors.join('; '));
  assert.ok(json.items.length >= 50 && json.items.length <= 100, `Expected 50-100 items, got ${json.items.length}`);
  firstId = json.items[0].id;
});

await check('GET /api/v1/abilities/<id>.json returns 200 detail payload', async () => {
  assert.ok(firstId, 'No ability id available from catalog.json');
  const res = await fetch(`${webUrl}/api/v1/abilities/${firstId}.json`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ability?.id, firstId);
  assert.equal(json.downloads?.skill, `/bundles/${firstId}.skill`);
});

await check('GET /llms.txt and /llms-full.txt return 200 agent feeds', async () => {
  const [r1, r2] = await Promise.all([fetch(`${webUrl}/llms.txt`), fetch(`${webUrl}/llms-full.txt`)]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.match(await r1.text(), /# Skilltome/);
  assert.match(await r2.text(), /Total Verified Abilities/);
});

await check('GET /bundles/<id>.skill returns non-empty ZIP archive', async () => {
  assert.ok(firstId, 'No ability id available');
  const res = await fetch(`${webUrl}/bundles/${firstId}.skill`);
  assert.equal(res.status, 200);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.ok(buf.length > 200, `Expected non-empty bundle, got ${buf.length} bytes`);
  assert.equal(buf[0], 0x50, 'Expected ZIP magic byte P');
  assert.equal(buf[1], 0x4b, 'Expected ZIP magic byte K');
});

if (mcpUrl) {
  await check('MCP Worker GET /health returns 200 ok', async () => {
    const res = await fetch(`${mcpUrl}/health`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.ok(json.status === 'ok' || json.ok === true, `Unexpected /health body: ${JSON.stringify(json)}`);
  });

  await check('MCP Worker POST /mcp handles tools/list and search_abilities', async () => {
    const listRes = await fetch(`${mcpUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.ok(Array.isArray(listJson.result?.tools) && listJson.result.tools.length >= 4);

    const searchRes = await fetch(`${mcpUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'search_abilities', arguments: { query: 'design', limit: 3 } },
      }),
    });
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json();
    assert.equal(searchJson.result?.isError, undefined);
  });

  await check('MCP Worker GET /api/v1/telemetry/trending returns 200 JSON', async () => {
    const res = await fetch(`${mcpUrl}/api/v1/telemetry/trending`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.ok(Array.isArray(json.items));
  });
}

if (!process.exitCode) {
  console.log('\nAll Skilltome smoke tests passed.');
}
