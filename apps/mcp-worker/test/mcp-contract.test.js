import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_INFO,
  MCP_SERVER_INSTRUCTIONS,
  MCP_TOOLS,
  handleMcpRequest,
} from '../src/mcp.js';
import { createMemoryD1 } from '../src/telemetry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const catalog = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../web/src/data/catalog.json'), 'utf8')
);

function assertEveryPropertyDescribed(schema, ctx, seen = { nestedArrayItemChecked: false }) {
  if (!schema || typeof schema !== 'object') return;
  if (schema.type === 'object' && schema.properties && typeof schema.properties === 'object') {
    for (const [propName, propSchema] of Object.entries(schema.properties)) {
      assert.ok(
        typeof propSchema?.description === 'string' && propSchema.description.trim().length > 0,
        `${ctx}.${propName} must define a non-empty description`
      );
      assertEveryPropertyDescribed(propSchema, `${ctx}.${propName}`, seen);
    }
  }
  if (schema.items) {
    seen.nestedArrayItemChecked = true;
    assertEveryPropertyDescribed(schema.items, `${ctx}[]`, seen);
  }
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    if (Array.isArray(schema[key])) {
      schema[key].forEach((sub, idx) =>
        assertEveryPropertyDescribed(sub, `${ctx}.${key}[${idx}]`, seen)
      );
    }
  }
}

function validateSimpleSchema(value, schema, label) {
  if (!schema || typeof schema !== 'object') return;
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : null;
  if (types) {
    const matches = types.some((t) => {
      if (t === 'null') return value === null;
      if (t === 'array') return Array.isArray(value);
      if (t === 'integer') return typeof value === 'number' && Number.isInteger(value);
      if (t === 'number') return typeof value === 'number' && Number.isFinite(value);
      if (t === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
      return typeof value === t;
    });
    assert.ok(matches, `${label}: expected type ${types.join('|')}, got ${JSON.stringify(value)}`);
  }
  if (value === null || value === undefined) return;
  if (schema.type === 'object' && schema.properties) {
    for (const [k, propSchema] of Object.entries(schema.properties)) {
      if (Object.hasOwn(value, k)) {
        validateSimpleSchema(value[k], propSchema, `${label}.${k}`);
      }
    }
  }
  if (schema.type === 'array' && schema.items && Array.isArray(value)) {
    value.forEach((item, idx) => validateSimpleSchema(item, schema.items, `${label}[${idx}]`));
  }
}

describe('@skilltome/mcp-worker — MCP tool schema, description & handler contract', () => {
  it('enforces size budget, JSON Schema 2020-12, parameter descriptions, strict inputs, and extensible outputSchemas', () => {
    const payloadStr = JSON.stringify({ tools: MCP_TOOLS });
    assert.ok(
      payloadStr.length < 30_000,
      `tools/list exceeded 30,000-char budget (${payloadStr.length})`
    );
    assert.equal(MCP_TOOLS.length, 8);

    const pinnedRequired = {
      search_abilities: [],
      inspect_ability: ['id'],
      list_categories: [],
      get_install_guide: ['id'],
      load_ability: ['id'],
      get_my_kit: [],
      save_to_kit: ['id'],
      remove_from_kit: ['id'],
    };

    for (const tool of MCP_TOOLS) {
      assert.equal(tool.inputSchema.$schema, 'https://json-schema.org/draft/2020-12/schema');
      assert.equal(tool.inputSchema.type, 'object');
      assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} input must be strict`);
      assert.deepEqual(
        tool.inputSchema.required ?? [],
        pinnedRequired[tool.name],
        `${tool.name} required list drifted`
      );
      assertEveryPropertyDescribed(tool.inputSchema, `${tool.name}.input`);

      assert.ok(tool.outputSchema, `${tool.name} must declare outputSchema`);
      assert.equal(tool.outputSchema.$schema, 'https://json-schema.org/draft/2020-12/schema');
      assert.equal(tool.outputSchema.type, 'object');
      assert.ok(
        Object.keys(tool.outputSchema.properties || {}).length > 0,
        `${tool.name} outputSchema must declare properties`
      );
      assert.equal(
        tool.outputSchema.additionalProperties,
        undefined,
        `${tool.name} outputSchema must not set additionalProperties: false`
      );
    }
  });

  it('enforces titles, annotations, securitySchemes, descriptions, and id-source routing', () => {
    const titles = new Set();
    const readTools = new Set(['search_abilities', 'inspect_ability', 'list_categories', 'get_install_guide', 'load_ability', 'get_my_kit']);
    const destructiveTools = new Set(['remove_from_kit']);
    const writeTools = new Set(['save_to_kit', 'remove_from_kit']);
    const idTakingTools = new Set(['inspect_ability', 'get_install_guide', 'load_ability', 'save_to_kit', 'remove_from_kit']);

    for (const tool of MCP_TOOLS) {
      assert.match(tool.title, /^[A-Z][^\n]{2,60}$/, `${tool.name} title format invalid`);
      assert.equal(titles.has(tool.title), false, `Duplicate title: ${tool.title}`);
      titles.add(tool.title);

      assert.equal(tool.annotations?.title, tool.title, `${tool.name} annotations.title must match title`);
      assert.equal(tool.annotations?.readOnlyHint, readTools.has(tool.name), `${tool.name} readOnlyHint mismatch`);
      assert.equal(tool.annotations?.destructiveHint, destructiveTools.has(tool.name), `${tool.name} destructiveHint mismatch`);
      assert.equal(typeof tool.annotations?.idempotentHint, 'boolean');
      assert.equal(typeof tool.annotations?.openWorldHint, 'boolean');
      assert.ok(Array.isArray(tool.securitySchemes) && tool.securitySchemes.length > 0);
      assert.deepEqual(tool._meta?.securitySchemes, tool.securitySchemes);

      assert.ok(tool.description.length < 900, `${tool.name} description too long (${tool.description.length})`);
      assert.ok(tool.description.includes('Use it'), `${tool.name} description must contain "Use it"`);
      if (writeTools.has(tool.name)) {
        assert.ok(tool.description.includes('kit:write'), `${tool.name} description must name scope kit:write`);
      }
      if (idTakingTools.has(tool.name)) {
        assert.ok(
          tool.description.includes('search_abilities'),
          `${tool.name} description must name search_abilities as id source`
        );
      }
    }
  });

  it('exercises all 7 real tool handlers, empty-Kit guidance, strict errors without structuredContent, _meta, and protocol negotiation', async () => {
    const db = createMemoryD1();
    const user = { id: 'usr_contract', name: 'Contract User', email: 'c@example.com' };
    db.users.set(user.id, user);
    const firstId = catalog.items[0].id;

    // Protocol negotiation & _meta acceptance on initialize
    const init2506 = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'contract-client', version: '1.0' },
          _meta: { locale: 'en-US' },
        },
      },
      catalog
    );
    assert.equal(init2506.rpc.result.protocolVersion, '2025-11-25');
    assert.equal(init2506.rpc.result.serverInfo.name, MCP_SERVER_INFO.name);
    assert.equal(init2506.rpc.result.instructions, MCP_SERVER_INSTRUCTIONS);

    const initFallback = await handleMcpRequest(
      { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } },
      catalog
    );
    assert.equal(initFallback.rpc.result.protocolVersion, MCP_PROTOCOL_VERSION);

    // Every listed tool runs a real success case and matches its outputSchema
    const calls = [
      { name: 'list_categories', args: {} },
      { name: 'search_abilities', args: { query: '', limit: 2 } },
      { name: 'inspect_ability', args: { id: firstId } },
      { name: 'get_install_guide', args: { id: firstId, platform: 'antigravity' } },
      { name: 'load_ability', args: { id: firstId } },
      { name: 'get_my_kit', args: {} }, // Empty Kit guidance check
      { name: 'save_to_kit', args: { id: firstId } },
      { name: 'remove_from_kit', args: { id: firstId } },
    ];
    assert.deepEqual(
      new Set(calls.map((c) => c.name)),
      new Set(MCP_TOOLS.map((t) => t.name)),
      'Every listed tool must have a handler contract test case'
    );

    const toolByName = new Map(MCP_TOOLS.map((t) => [t.name, t]));
    for (const c of calls) {
      const res = await handleMcpRequest(
        {
          jsonrpc: '2.0',
          id: `call-${c.name}`,
          method: 'tools/call',
          params: {
            name: c.name,
            arguments: c.args,
            _meta: { 'openai/subject': 'anon-ignored' },
          },
        },
        catalog,
        { authUser: user, authScopes: new Set(['kit:read', 'kit:write']), db }
      );
      assert.equal(res.status, 200);
      assert.equal(res.outcome, 'ok', `${c.name} failed: ${JSON.stringify(res.rpc)}`);
      const result = res.rpc.result;
      assert.equal(result.isError, undefined);
      validateSimpleSchema(result.structuredContent, toolByName.get(c.name).outputSchema, c.name);
      // Text content carries every id returned (Claude reads text, not structuredContent)
      if (c.name === 'search_abilities') {
        for (const item of result.structuredContent.items) {
          assert.ok(result.content[0].text.includes(item.id));
        }
      }
      if (c.name === 'get_my_kit') {
        assert.equal(result.content.length, 2, 'Empty Kit must append a second guidance text item');
        assert.match(result.content[1].text, /search_abilities/);
        assert.match(result.content[1].text, /save_to_kit/);
      }
    }

    // Tool error must return isError: true and NO structuredContent
    const missing = await handleMcpRequest(
      { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'inspect_ability', arguments: { id: 'does-not-exist' } } },
      catalog
    );
    assert.equal(missing.rpc.result.isError, true);
    assert.equal(missing.rpc.result.structuredContent, undefined);

    // Unknown argument inside arguments must return -32602
    const extraArg = await handleMcpRequest(
      { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'inspect_ability', arguments: { id: firstId, bogus: 1 } } },
      catalog
    );
    assert.equal(extraArg.rpc.error?.code, -32602);
  });

  it('publishes a valid Official MCP Registry server.json conforming to 2025-12-11 schema', () => {
    const serverJson = JSON.parse(
      fs.readFileSync(new URL('../../../server.json', import.meta.url), 'utf8')
    );

    assert.equal(
      serverJson.$schema,
      'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json'
    );
    assert.equal(serverJson.name, 'io.github.sidart10/skilltome');
    assert.match(serverJson.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
    assert.ok(
      typeof serverJson.description === 'string' &&
        serverJson.description.length >= 1 &&
        serverJson.description.length <= 100
    );
    assert.doesNotMatch(serverJson.description, /\b(?:124|156|197|210|212)\b/);
    assert.equal(serverJson.version, MCP_SERVER_INFO.version);
    assert.deepEqual(serverJson.repository, {
      url: 'https://github.com/sidart10/skilltome',
      source: 'github',
      id: '1504940743',
      subfolder: 'apps/mcp-worker',
    });

    const remoteUrls = (serverJson.remotes || []).map((r) => `${r.type}:${r.url}`);
    assert.ok(remoteUrls.includes('streamable-http:https://mcp.skilltome.xyz/mcp'));
    assert.ok(remoteUrls.includes('streamable-http:https://mcp.skilltome.xyz/mcp/personal'));

    const allowedMimes = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/svg+xml', 'image/webp']);
    assert.ok(Array.isArray(serverJson.icons) && serverJson.icons.length >= 1);
    for (const icon of serverJson.icons) {
      assert.match(icon.src, /^https:\/\/skilltome\.xyz\//);
      assert.ok(allowedMimes.has(icon.mimeType), `Invalid icon mimeType: ${icon.mimeType}`);
    }
  });

  it('returns VS Code .vscode/mcp.json servers schema from get_install_guide for Copilot and VS Code aliases', async () => {
    const firstId = catalog.items[0].id;
    const getInstallGuideTool = MCP_TOOLS.find((t) => t.name === 'get_install_guide');
    assert.ok(getInstallGuideTool);

    for (const platform of ['copilot-cli', 'vscode', 'copilot', 'vs-code']) {
      const res = await handleMcpRequest(
        {
          jsonrpc: '2.0',
          id: `vscode-snippet-${platform}`,
          method: 'tools/call',
          params: { name: 'get_install_guide', arguments: { id: firstId, platform } },
        },
        catalog,
        { mcpBaseUrl: 'https://mcp.skilltome.xyz' }
      );
      assert.equal(res.status, 200);
      assert.equal(res.outcome, 'ok', `${platform} failed: ${JSON.stringify(res.rpc)}`);
      assert.equal(res.rpc.result.isError, undefined);
      const guide = res.rpc.result.structuredContent;
      validateSimpleSchema(guide, getInstallGuideTool.outputSchema, `get_install_guide.${platform}`);
      assert.match(guide.mcp.summary, /\.vscode\/mcp\.json/);
      assert.deepEqual(guide.mcp.configSnippet, {
        servers: {
          skilltome: {
            type: 'http',
            url: 'https://mcp.skilltome.xyz/mcp',
          },
        },
      });
      assert.equal(guide.mcp.configSnippet.mcpServers, undefined);
    }
  });
});
