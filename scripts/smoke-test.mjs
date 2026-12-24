#!/usr/bin/env node
/**
 * Automated smoke-test suite for Skilltome storefront (Cloudflare Pages / local)
 * and hosted MCP Worker + D1 telemetry.
 *
 * Usage:
 *   node scripts/smoke-test.mjs --web-url http://skilltome.localhost
 *   node scripts/smoke-test.mjs --web-url https://skilltome.xyz --mcp-url https://mcp.skilltome.xyz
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
let firstSkillId = null;
let hasAiBatchJobsGuide = false;

const t = () => AbortSignal.timeout(15_000);

await check('GET / returns 200 HTML storefront', async () => {
  const res = await fetch(`${webUrl}/`, { signal: t() });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Verified abilities for every AI app/i);
});

await check('GET /setup, /trust, /submit, /kits, /grokbot (redirect), and /links return 200 HTML pages', async () => {
  const [setupRes, trustRes, submitRes, kitsRes, grokRes, linksRes] = await Promise.all([
    fetch(`${webUrl}/setup`, { signal: t() }),
    fetch(`${webUrl}/trust`, { signal: t() }),
    fetch(`${webUrl}/submit`, { signal: t() }),
    fetch(`${webUrl}/kits`, { signal: t() }),
    fetch(`${webUrl}/grokbot`, { signal: t() }),
    fetch(`${webUrl}/links`, { signal: t() }),
  ]);
  assert.equal(setupRes.status, 200);
  assert.equal(trustRes.status, 200);
  assert.equal(submitRes.status, 200);
  assert.equal(kitsRes.status, 200);
  assert.equal(grokRes.status, 200);
  assert.equal(linksRes.status, 200);
  const trustHtml = await trustRes.text();
  assert.match(trustHtml, /SkillSpector/i);
  assert.match(trustHtml, /Live Scan Example:/);
  assert.equal(trustHtml.includes('0 Clean (0%)'), false, '/trust must not report 0 Clean (0%)');
  assert.equal(trustHtml.includes('0 Reviewed (max 0/100)'), false, '/trust must not report 0 Reviewed (max 0/100)');
  assert.equal(trustHtml.includes('20 Rejected'), false, '/trust must not hardcode 20 Rejected');
  assert.equal(trustHtml.includes('20 quarantined'), false, '/trust must not hardcode 20 quarantined');
  assert.match(await submitRes.text(), /Submit/i);
  assert.match(await kitsRes.text(), /Indie Founder Kit/i);
  assert.match(await grokRes.text(), /url=\/\?app=grokbot/i);
  assert.match(await linksRes.text(), /Curated Starter Kits/i);
});

await check('GET /robots.txt and /sitemap.xml list every ability page', async () => {
  const [robotsRes, sitemapRes, catalogRes] = await Promise.all(
    ['robots.txt', 'sitemap.xml', 'api/v1/catalog.json'].map((p) => fetch(`${webUrl}/${p}`, { signal: t() }))
  );
  assert.match(await robotsRes.text(), /^Sitemap: https:\/\/\S+\/sitemap\.xml$/m);
  assert.match(sitemapRes.headers.get('content-type') || '', /xml/);
  const xml = await sitemapRes.text();
  const { items } = await catalogRes.json();
  const missing = items.filter((item) => !xml.includes(`/ability/${item.id}/</loc>`));
  assert.deepEqual(missing.map((item) => item.id), []);
  assert.equal(/\/(?:account|kit|oauth|404)\//.test(xml), false, 'private pages must stay out of the sitemap');
});

await check('GET /api/v1/kits.json returns >=6 curated starter kits', async () => {
  const res = await fetch(`${webUrl}/api/v1/kits.json`, { signal: t() });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.ok(Array.isArray(json.kits) && json.kits.length >= 6);
  assert.ok(json.kits.some((k) => k.slug === 'founder-kit' && k.isCurated === true));
});

await check('GET /ability/product-launch-squad returns 200 experimental team page', async () => {
  const res = await fetch(`${webUrl}/ability/product-launch-squad`, { signal: t() });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Product Launch Squad/i);
  assert.match(html, /Grokbot/i);
});

await check('GET /api/v1/catalog.json validates strictly against @skilltome/schema (>=115 items, 6 types, >=12 categories)', async () => {
  const res = await fetch(`${webUrl}/api/v1/catalog.json`, { signal: t() });
  assert.equal(res.status, 200);
  const json = await res.json();
  const checkRes = validateCatalogIndex(json);
  assert.equal(checkRes.valid, true, checkRes.errors.join('; '));
  assert.ok(json.items.length >= 115, `Expected >=115 items, got ${json.items.length}`);
  const types = new Set(json.items.map((i) => i.type));
  for (const t of ['skill', 'plugin', 'mcp', 'agent', 'team', 'routine']) {
    assert.ok(types.has(t), `Expected type "${t}" in catalog`);
  }
  const cats = new Set(json.items.map((i) => i.storefront.category));
  assert.ok(cats.size >= 12, `Expected >=12 categories, got ${cats.size}`);
  firstId = json.items[0].id;
  const preferredSkill =
    json.items.find((i) => i.id === 'academy-learning-guide' && i.install?.hasSkillMd === true) ??
    json.items.find((i) => i.type === 'skill' && i.install?.hasSkillMd === true);
  firstSkillId = preferredSkill?.id ?? null;
  hasAiBatchJobsGuide = json.items.some((i) => i.id === 'ai-batch-jobs-guide');
});

await check('GET /s/<id> returns 200 raw text/plain Markdown', async () => {
  assert.ok(firstId, 'No ability id available from catalog.json');
  const res = await fetch(`${webUrl}/s/${firstId}`, { signal: t() });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/plain/i);
  const body = await res.text();
  assert.ok(body.trim().length > 20, `Expected non-empty short doc for ${firstId}`);
  assert.equal(/^\s*(?:<!doctype html|<html)/i.test(body), false, `/s/${firstId} must not serve HTML`);
});

await check('GET /api/v1/abilities/<id>.json returns 200 detail payload with live securityReport', async () => {
  assert.ok(firstSkillId, 'No .skill ability id available from catalog.json');
  const res = await fetch(`${webUrl}/api/v1/abilities/${firstSkillId}.json`, { signal: t() });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ability?.id, firstSkillId);
  assert.equal(json.downloads?.skill, `/bundles/${firstSkillId}.skill`);
  assert.ok(json.securityReport !== null && typeof json.securityReport === 'object', `Expected non-null securityReport for ${firstSkillId}`);
  if (hasAiBatchJobsGuide) {
    const batchRes = await fetch(`${webUrl}/api/v1/abilities/ai-batch-jobs-guide.json`, { signal: t() });
    assert.equal(batchRes.status, 200);
    const batchJson = await batchRes.json();
    assert.ok(batchJson.securityReport?.riskScore > 0, 'Expected ai-batch-jobs-guide securityReport.riskScore > 0');
    assert.ok(batchJson.securityReport?.observationCount > 0, 'Expected ai-batch-jobs-guide securityReport.observationCount > 0');
  }
});

await check('GET /llms.txt and /llms-full.txt return 200 agent feeds', async () => {
  const [r1, r2] = await Promise.all([
    fetch(`${webUrl}/llms.txt`, { signal: t() }),
    fetch(`${webUrl}/llms-full.txt`, { signal: t() }),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.match(await r1.text(), /# Skilltome/);
  assert.match(await r2.text(), /Total Verified Abilities/);
});

await check('GET /bundles/<id>.skill returns non-empty ZIP archive', async () => {
  assert.ok(firstSkillId, 'No .skill ability id available');
  const res = await fetch(`${webUrl}/bundles/${firstSkillId}.skill`, { signal: t() });
  assert.equal(res.status, 200);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.ok(buf.length > 200, `Expected non-empty bundle, got ${buf.length} bytes`);
  assert.equal(buf[0], 0x50, 'Expected ZIP magic byte P');
  assert.equal(buf[1], 0x4b, 'Expected ZIP magic byte K');
});

if (mcpUrl) {
  await check('MCP Worker GET /health returns 200 ok with D1 binding', async () => {
    const res = await fetch(`${mcpUrl}/health`, { signal: t() });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.ok(json.status === 'ok' || json.ok === true, `Unexpected /health body: ${JSON.stringify(json)}`);
    assert.equal(json.hasTelemetryDb, true, `Expected hasTelemetryDb: true, got ${JSON.stringify(json)}`);
  });

  await check('MCP Worker POST /mcp handles tools/list, list_categories (>=12), and team/grokbot search', async () => {
    const listRes = await fetch(`${mcpUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      signal: t(),
    });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.ok(Array.isArray(listJson.result?.tools) && listJson.result.tools.length >= 4);

    const catRes = await fetch(`${mcpUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'list_categories', arguments: {} },
      }),
      signal: t(),
    });
    assert.equal(catRes.status, 200);
    const catJson = await catRes.json();
    const catPayload = JSON.parse(catJson.result?.content?.[0]?.text || '{}');
    assert.ok(
      Array.isArray(catPayload.categories) && catPayload.categories.length >= 12,
      `Expected >=12 MCP categories, got ${catPayload.categories?.length}`
    );

    const searchRes = await fetch(`${mcpUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'search_abilities', arguments: { type: 'routine', platform: 'grok-bot', limit: 10 } },
      }),
      signal: t(),
    });
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json();
    assert.equal(searchJson.result?.isError, undefined);
    const searchPayload = JSON.parse(searchJson.result?.content?.[0]?.text || '{}');
    assert.ok(
      Array.isArray(searchPayload.items) && searchPayload.items.length >= 4,
      `Expected >=4 routine results for grok-bot, got ${searchPayload.items?.length}`
    );
  });

  await check('MCP Worker OAuth 2.1 discovery, Streamable HTTP 405/400/401, protocol negotiation & annotations', async () => {
    const [prmRoot, prmPersonal, asMeta] = await Promise.all([
      fetch(`${mcpUrl}/.well-known/oauth-protected-resource`, { signal: t() }),
      fetch(`${mcpUrl}/.well-known/oauth-protected-resource/mcp/personal`, { signal: t() }),
      fetch(`${mcpUrl}/.well-known/oauth-authorization-server`, { signal: t() }),
    ]);
    assert.equal(prmRoot.status, 200);
    assert.equal(prmPersonal.status, 200);
    assert.equal(asMeta.status, 200);
    const asJson = await asMeta.json();
    assert.deepEqual(asJson.code_challenge_methods_supported, ['S256']);

    const sseGet = await fetch(`${mcpUrl}/mcp`, {
      headers: { accept: 'text/event-stream' },
      signal: t(),
    });
    assert.equal(sseGet.status, 405);

    const delRes = await fetch(`${mcpUrl}/mcp`, { method: 'DELETE', signal: t() });
    assert.equal(delRes.status, 405);

    const personal401 = await fetch(`${mcpUrl}/mcp/personal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
      signal: t(),
    });
    assert.equal(personal401.status, 401);
    assert.match(
      personal401.headers.get('www-authenticate') || '',
      /resource_metadata="/
    );

    const badProto = await fetch(`${mcpUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'mcp-protocol-version': '2026-07-28' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
      signal: t(),
    });
    assert.equal(badProto.status, 400);

    const initRes = await fetch(`${mcpUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1.0' }, _meta: { probe: true } },
      }),
      signal: t(),
    });
    assert.equal(initRes.status, 200);
    const initJson = await initRes.json();
    assert.equal(initJson.result?.protocolVersion, '2025-06-18');
    assert.ok(typeof initJson.result?.instructions === 'string' && initJson.result.instructions.length > 40);

    const listRes = await fetch(`${mcpUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} }),
      signal: t(),
    });
    const listJson = await listRes.json();
    assert.equal(listJson.result?.tools?.length, 8);
    assert.ok(
      listJson.result.tools.some((tool) => tool.name === 'load_ability'),
      'Expected load_ability in MCP tools/list'
    );
    for (const tool of listJson.result.tools) {
      assert.ok(tool.title && tool.annotations?.title === tool.title);
      assert.equal(typeof tool.annotations?.readOnlyHint, 'boolean');
      assert.ok(tool.outputSchema?.type === 'object');
    }

    if (firstSkillId) {
      const loadRes = await fetch(`${mcpUrl}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'load_ability', arguments: { id: firstSkillId } },
        }),
        signal: t(),
      });
      assert.equal(loadRes.status, 200);
      const loadJson = await loadRes.json();
      assert.equal(loadJson.result?.isError, undefined, `load_ability failed: ${JSON.stringify(loadJson)}`);
      const loadedText = loadJson.result?.content?.[0]?.text || '';
      assert.ok(
        loadedText.trim().length > 20,
        'Expected non-empty Markdown payload from load_ability'
      );
      assert.equal(
        loadedText.includes('Read the full verified documentation at:'),
        false,
        `load_ability(${firstSkillId}) returned fallback stub instead of verbatim SKILL.md`
      );
    }
  });

  await check('MCP Worker GET /api/v1/telemetry/trending returns 200 JSON', async () => {
    const res = await fetch(`${mcpUrl}/api/v1/telemetry/trending`, { signal: t() });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.ok(Array.isArray(json.items));
  });

  await check('MCP Worker GET /api/v1/kits/founder-kit and daily-grokbot-kit return curated kits', async () => {
    const [founderRes, grokRes] = await Promise.all([
      fetch(`${mcpUrl}/api/v1/kits/founder-kit`, { signal: t() }),
      fetch(`${mcpUrl}/api/v1/kits/daily-grokbot-kit`, { signal: t() }),
    ]);
    assert.equal(founderRes.status, 200);
    assert.equal(grokRes.status, 200);
    const founderJson = await founderRes.json();
    const grokJson = await grokRes.json();
    assert.equal(founderJson.kit?.slug, 'founder-kit');
    assert.equal(founderJson.kit?.isCurated, true);
    assert.ok(Array.isArray(founderJson.kit?.abilityIds) && founderJson.kit.abilityIds.length >= 4);
    assert.equal(grokJson.kit?.slug, 'daily-grokbot-kit');
    assert.equal(grokJson.kit?.isCurated, true);
    assert.ok(Array.isArray(grokJson.kit?.abilityIds) && grokJson.kit.abilityIds.length >= 4);
  });
}

if (!process.exitCode) {
  console.log('\nAll Skilltome smoke tests passed.');
}
