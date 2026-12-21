import { COMPONENT_TYPES, HARNESS_IDS } from '@skilltome/schema';
import { addKitItem, getUserKit, removeKitItem } from './kits.js';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const MCP_SERVER_INFO = Object.freeze({
  name: 'skilltome-catalog-mcp',
  version: '0.1.0',
});

const EVERYDAY_PLATFORMS = Object.freeze([
  'claude-desktop',
  'claude-web',
  'chatgpt',
  'gemini-web',
]);

const DEFAULT_BASE_URL = 'https://skilltome.xyz';

const PLATFORM_ALIASES = Object.freeze({
  claude: { compatKey: 'claude-code', cliAgent: 'claude', everyday: false },
  'claude-code': { compatKey: 'claude-code', cliAgent: 'claude', everyday: false },
  'claude-desktop': { compatKey: null, cliAgent: 'claude', everyday: true },
  'claude-web': { compatKey: null, cliAgent: 'claude', everyday: true },
  codex: { compatKey: 'codex', cliAgent: 'codex', everyday: false },
  cursor: { compatKey: 'cursor', cliAgent: 'cursor', everyday: false },
  opencode: { compatKey: 'opencode', cliAgent: 'opencode', everyday: false },
  gemini: { compatKey: 'gemini-cli', cliAgent: 'gemini', everyday: false },
  'gemini-cli': { compatKey: 'gemini-cli', cliAgent: 'gemini', everyday: false },
  'gemini-web': { compatKey: null, cliAgent: 'auto', everyday: true },
  copilot: { compatKey: 'copilot-cli', cliAgent: 'auto', everyday: false },
  'copilot-cli': { compatKey: 'copilot-cli', cliAgent: 'auto', everyday: false },
  grokbot: { compatKey: 'grokbot', cliAgent: 'grokbot', everyday: false },
  antigravity: { compatKey: 'antigravity', cliAgent: 'antigravity', everyday: false },
  chatgpt: { compatKey: null, cliAgent: 'auto', everyday: true },
});

function normalizePlatform(raw) {
  const key = String(raw || '').trim().toLowerCase();
  const mapped = Object.hasOwn(PLATFORM_ALIASES, key) ? PLATFORM_ALIASES[key] : null;
  if (mapped) {
    return { key, ...mapped };
  }
  return {
    key,
    compatKey: key || null,
    cliAgent: HARNESS_IDS.includes(key) ? key : 'auto',
    everyday: EVERYDAY_PLATFORMS.includes(key),
  };
}

export const MCP_TOOLS = Object.freeze([
  {
    name: 'search_abilities',
    description:
      'Search verified Skilltome abilities by keyword, category, component type, or target AI platform.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: {
          type: 'string',
          description: 'Free-text search across name, tagline, summary, tags, and highlights.',
        },
        category: {
          type: 'string',
          description: 'Filter by storefront category slug (e.g. "design", "writing", "everyday").',
        },
        type: {
          type: 'string',
          enum: [...COMPONENT_TYPES],
          description: 'Filter by component type: skill, plugin, mcp, agent, or team.',
        },
        platform: {
          type: 'string',
          description:
            'Filter by compatible AI harness or app (e.g. "claude-code", "antigravity", "codex", "cursor", "grokbot", "claude-desktop").',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          default: 10,
          description: 'Maximum number of results to return (1-50, default 10).',
        },
      },
    },
  },
  {
    name: 'inspect_ability',
    description:
      'Inspect full verified metadata, plain-English summary, highlights, compatibility, license, pinned upstream source, and download URLs for a Skilltome ability.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: {
          type: 'string',
          description: 'The ability slug id (e.g. "audio-transcriber").',
        },
      },
    },
  },
  {
    name: 'list_categories',
    description:
      'List all live categories and ability counts currently published in the Skilltome catalog.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        type: {
          type: 'string',
          enum: [...COMPONENT_TYPES],
          description: 'Optional component type filter.',
        },
      },
    },
  },
  {
    name: 'get_install_guide',
    description:
      'Get tailored everyday (.skill), remote MCP, and CLI install instructions for a Skilltome ability on a chosen AI platform.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: {
          type: 'string',
          description: 'The ability slug id.',
        },
        platform: {
          type: 'string',
          default: 'claude-code',
          description:
            'Target AI app or coding agent (e.g. "claude-code", "antigravity", "codex", "grokbot", "claude-desktop", "chatgpt").',
        },
      },
    },
  },
  {
    name: 'get_my_kit',
    description:
      'Returns the signed-in user\'s cloud-synced Skilltome Kit, shareable URL, and 1-line CLI sync command. Requires Authorization: Bearer st_live_... token or session cookie.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        platform: {
          type: 'string',
          description: 'Optional target platform (e.g. "claude", "antigravity", "codex", "grokbot").',
        },
      },
    },
  },
  {
    name: 'save_to_kit',
    description:
      'Adds a verified Skilltome ability to the signed-in user\'s cloud-synced My Kit. Requires authentication.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: {
          type: 'string',
          description: 'The verified ability slug id to save.',
        },
      },
    },
  },
  {
    name: 'remove_from_kit',
    description:
      'Removes an ability from the signed-in user\'s cloud-synced My Kit. Requires authentication.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: {
          type: 'string',
          description: 'The ability slug id to remove.',
        },
      },
    },
  },
]);

function normalizeBaseUrl(baseUrl) {
  return String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

function buildGithubSourceUrl(source) {
  const pathSuffix = source.path ? `/${source.path}` : '';
  return `https://github.com/${source.repo}/tree/${source.commit}${pathSuffix}`;
}

function buildDownloadUrls(id, baseUrl) {
  const base = normalizeBaseUrl(baseUrl);
  return {
    bundleUrl: `${base}/bundles/${id}.skill`,
    zipUrl: `${base}/bundles/${id}.zip`,
    pageUrl: `${base}/ability/${id}`,
    apiUrl: `${base}/api/v1/abilities/${id}.json`,
  };
}

function isCompatibleWithPlatform(item, platform) {
  const info = normalizePlatform(platform);
  const compat = item.audit?.harnessCompat ?? {};
  if (info.compatKey && Object.hasOwn(compat, info.compatKey)) {
    return compat[info.compatKey] === 'native' || compat[info.compatKey] === 'adapted';
  }
  if (Object.hasOwn(compat, info.key)) {
    return compat[info.key] === 'native' || compat[info.key] === 'adapted';
  }
  if (info.everyday) {
    return item.type === 'skill' || item.type === 'plugin';
  }
  return false;
}

function summarizeItem(item, baseUrl) {
  return {
    id: item.id,
    type: item.type,
    displayName: item.storefront.displayName,
    category: item.storefront.category,
    tagline: item.storefront.tagline,
    tier: item.audit?.tier ?? 'listed',
    license: item.source.license,
    compatibility: item.audit?.harnessCompat ?? {},
    pageUrl: `${normalizeBaseUrl(baseUrl)}/ability/${item.id}`,
  };
}

function executeSearchAbilities(args, catalog, baseUrl) {
  const params = args ?? {};
  if (typeof params !== 'object' || Array.isArray(params)) {
    throw invalidParamsError('search_abilities arguments must be an object');
  }

  const { query, category, type, platform, limit = 10 } = params;

  if (query !== undefined && (typeof query !== 'string' || query.length > 200)) {
    throw invalidParamsError('query must be a string up to 200 characters');
  }
  if (category !== undefined && typeof category !== 'string') {
    throw invalidParamsError('category must be a string');
  }
  if (type !== undefined && (typeof type !== 'string' || !COMPONENT_TYPES.includes(type))) {
    throw invalidParamsError(`type must be one of: ${COMPONENT_TYPES.join(', ')}`);
  }
  if (platform !== undefined && (typeof platform !== 'string' || platform.trim().length === 0)) {
    throw invalidParamsError('platform must be a non-empty string');
  }
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw invalidParamsError('limit must be an integer between 1 and 50');
  }

  const normalizedQuery = query ? query.trim().toLowerCase() : '';
  const normalizedCategory = category ? category.trim().toLowerCase() : '';
  const normalizedPlatform = platform ? platform.trim().toLowerCase() : '';

  const filtered = (catalog.items ?? []).filter((item) => {
    if (type && item.type !== type) return false;
    if (normalizedCategory && item.storefront.category.toLowerCase() !== normalizedCategory) {
      return false;
    }
    if (normalizedPlatform && !isCompatibleWithPlatform(item, normalizedPlatform)) {
      return false;
    }
    if (normalizedQuery) {
      const haystack = [
        item.id,
        item.type,
        item.storefront.displayName,
        item.storefront.category,
        item.storefront.tagline,
        item.storefront.plainSummary ?? '',
        ...(item.storefront.tags ?? []),
        ...(item.storefront.highlights ?? []),
        item.source.repo,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(normalizedQuery)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    const aFeat = a.audit?.tier === 'featured' ? 1 : 0;
    const bFeat = b.audit?.tier === 'featured' ? 1 : 0;
    if (aFeat !== bFeat) return bFeat - aFeat;
    const aScore = a.audit?.craftScore ?? 0;
    const bScore = b.audit?.craftScore ?? 0;
    if (aScore !== bScore) return bScore - aScore;
    return a.storefront.displayName.localeCompare(b.storefront.displayName);
  });

  const sliced = filtered.slice(0, limit).map((item) => summarizeItem(item, baseUrl));

  return {
    totalMatches: filtered.length,
    returned: sliced.length,
    filters: {
      query: normalizedQuery || null,
      category: normalizedCategory || null,
      type: type || null,
      platform: normalizedPlatform || null,
      limit,
    },
    items: sliced,
  };
}

function executeInspectAbility(args, catalog, baseUrl) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw invalidParamsError('inspect_ability arguments must be an object');
  }
  const { id } = args;
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw invalidParamsError('id must be a non-empty ability slug string');
  }

  const item = (catalog.items ?? []).find((entry) => entry.id === id.trim());
  if (!item) {
    return {
      isError: true,
      payload: {
        error: `Ability "${id.trim()}" was not found in the Skilltome catalog.`,
      },
    };
  }

  return {
    isError: false,
    payload: {
      id: item.id,
      type: item.type,
      displayName: item.storefront.displayName,
      category: item.storefront.category,
      tags: item.storefront.tags ?? [],
      tagline: item.storefront.tagline,
      plainSummary: item.storefront.plainSummary ?? item.storefront.tagline,
      highlights: item.storefront.highlights,
      license: item.source.license,
      pinnedSource: {
        repo: item.source.repo,
        path: item.source.path ?? '',
        commit: item.source.commit,
        githubUrl: buildGithubSourceUrl(item.source),
      },
      verification: {
        tier: item.audit?.tier ?? 'listed',
        securityVerdict: item.audit?.securityVerdict ?? 'pass',
        craftScore: item.audit?.craftScore ?? null,
        skillspectorRisk: item.audit?.skillspectorRisk ?? null,
        contentHash: item.audit?.contentHash ?? null,
        rubricVersion: item.audit?.rubricVersion ?? null,
      },
      compatibility: item.audit?.harnessCompat ?? {},
      downloadUrls: buildDownloadUrls(item.id, baseUrl),
    },
  };
}

function executeListCategories(args, catalog) {
  const params = args ?? {};
  if (typeof params !== 'object' || Array.isArray(params)) {
    throw invalidParamsError('list_categories arguments must be an object');
  }
  const { type } = params;
  if (type !== undefined && (typeof type !== 'string' || !COMPONENT_TYPES.includes(type))) {
    throw invalidParamsError(`type must be one of: ${COMPONENT_TYPES.join(', ')}`);
  }

  const counts = new Map();
  let totalAbilities = 0;

  for (const item of catalog.items ?? []) {
    if (type && item.type !== type) continue;
    totalAbilities += 1;
    const cat = item.storefront.category;
    counts.set(cat, (counts.get(cat) ?? 0) + 1);
  }

  const categories = [...counts.entries()]
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));

  return {
    totalAbilities,
    typeFilter: type ?? null,
    categories,
  };
}

function executeGetInstallGuide(args, catalog, baseUrl, mcpBaseUrl) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw invalidParamsError('get_install_guide arguments must be an object');
  }
  const { id, platform = 'claude-code' } = args;
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw invalidParamsError('id must be a non-empty ability slug string');
  }
  if (typeof platform !== 'string' || platform.trim().length === 0) {
    throw invalidParamsError('platform must be a non-empty string');
  }

  const item = (catalog.items ?? []).find((entry) => entry.id === id.trim());
  if (!item) {
    return {
      isError: true,
      payload: {
        error: `Ability "${id.trim()}" was not found in the Skilltome catalog.`,
      },
    };
  }

  const info = normalizePlatform(platform);
  const normalizedPlatform = info.key;
  const base = normalizeBaseUrl(baseUrl);
  const mcpBase = normalizeBaseUrl(mcpBaseUrl || baseUrl);
  const urls = buildDownloadUrls(item.id, base);
  const compatMap = item.audit?.harnessCompat ?? {};
  const platformStatus =
    info.compatKey && Object.hasOwn(compatMap, info.compatKey)
      ? compatMap[info.compatKey]
      : Object.hasOwn(compatMap, normalizedPlatform)
        ? compatMap[normalizedPlatform]
        : info.everyday && (item.type === 'skill' || item.type === 'plugin')
          ? 'adapted'
          : 'unknown';

  const cliAgent = info.cliAgent;
  const cliCommand =
    cliAgent === 'auto'
      ? `npx skilltome add ${item.id}`
      : `npx skilltome add ${item.id} --agent ${cliAgent}`;

  const isClaudeSurface =
    normalizedPlatform === 'claude' ||
    normalizedPlatform === 'claude-desktop' ||
    normalizedPlatform === 'claude-code' ||
    normalizedPlatform === 'claude-web';
  const isPromptSurface =
    normalizedPlatform === 'chatgpt' || normalizedPlatform === 'gemini-web';
  const harnessDirs = {
    cursor: '.cursor/skills/',
    codex: '.codex/skills/',
    opencode: '.opencode/skills/',
    gemini: '.gemini/skills/',
    'gemini-cli': '.gemini/skills/',
    grokbot: '.grokbot/skills/',
    antigravity: '.agent/skills/',
  };

  const safeHarnessDir = Object.hasOwn(harnessDirs, normalizedPlatform)
    ? harnessDirs[normalizedPlatform]
    : 'your agent skills directory';
  const everyday = isClaudeSurface
    ? {
        summary: `Download the verified .skill bundle and drop it into ${normalizedPlatform} or save it in My Kit.`,
        downloadUrl: urls.bundleUrl,
        storefrontUrl: urls.pageUrl,
        steps: [
          `Download ${urls.bundleUrl} (or open ${urls.pageUrl}).`,
          'Open Claude → Settings → Capabilities → Skills.',
          'Drop in the downloaded .skill file and start using it.',
        ],
      }
    : isPromptSurface
      ? {
          summary: `Copy the formatted instructions from ${urls.pageUrl} into a ${normalizedPlatform === 'chatgpt' ? 'Custom GPT' : 'Gemini Gem'}.`,
          downloadUrl: urls.zipUrl,
          storefrontUrl: urls.pageUrl,
          steps: [
            `Open ${urls.pageUrl} and click "Copy for ${normalizedPlatform === 'chatgpt' ? 'Custom GPT' : 'Gemini Gem'}".`,
            normalizedPlatform === 'chatgpt'
              ? 'Open ChatGPT → Explore GPTs → Create → Configure.'
              : 'Open Gemini → Gem manager → New Gem.',
            'Paste the copied instructions and save.',
          ],
        }
      : {
          summary: `Download the verified .zip archive and extract it into ${safeHarnessDir} (or connect the hosted Skilltome MCP).`,
          downloadUrl: urls.zipUrl,
          storefrontUrl: urls.pageUrl,
          steps: [
            `Download ${urls.zipUrl} (or open ${urls.pageUrl}).`,
            `Extract the archive into ${safeHarnessDir}.`,
            'Start a new session and ask your agent to use the ability.',
          ],
        };

  return {
    isError: false,
    payload: {
      id: item.id,
      displayName: item.storefront.displayName,
      type: item.type,
      platform: normalizedPlatform,
      compatibilityStatus: platformStatus,
      license: item.source.license,
      everyday,
      mcp: {
        summary: 'Connect the hosted Skilltome MCP endpoint so your assistant can inspect and recommend abilities in chat.',
        endpoint: `${mcpBase}/mcp`,
        configSnippet: {
          mcpServers: {
            skilltome: {
              url: `${mcpBase}/mcp`,
            },
          },
        },
      },
      cli: {
        summary:
          cliAgent === 'auto'
            ? 'Install into your auto-detected harnesses using the Skilltome CLI.'
            : `Install directly into ${cliAgent} using the Skilltome CLI.`,
        command: cliCommand,
        verifyCommand: 'npx skilltome doctor',
      },
    },
  };
}

function invalidParamsError(message) {
  const err = new Error(message);
  err.jsonRpcCode = -32602;
  return err;
}

function jsonRpcResult(id, result) {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    result,
  };
}

function jsonRpcError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error,
  };
}

function toolContentResult(payload, isError = false) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
    structuredContent: payload,
    ...(isError ? { isError: true } : {}),
  };
}

/**
 * Returns discovery metadata for GET /mcp.
 * @param {string} [baseUrl]
 */
export function getMcpDiscovery(mcpBaseUrl = DEFAULT_BASE_URL) {
  const mcpBase = normalizeBaseUrl(mcpBaseUrl);
  return {
    name: MCP_SERVER_INFO.name,
    version: MCP_SERVER_INFO.version,
    protocolVersion: MCP_PROTOCOL_VERSION,
    transport: 'streamable-http',
    endpoint: `${mcpBase}/mcp`,
    authentication: {
      publicTools: ['search_abilities', 'inspect_ability', 'list_categories', 'get_install_guide'],
      personalTools: ['get_my_kit', 'save_to_kit', 'remove_from_kit'],
      bearerToken: 'Optional Authorization: Bearer st_live_... token created at https://skilltome.xyz/account',
    },
    tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
  };
}

/**
 * Handles a single MCP JSON-RPC 2.0 request object against the compiled catalog.
 * Public tools stay 100% login-free; personal Kit tools require `options.authUser` + `options.db`.
 * @param {unknown} rpcRequest
 * @param {{ version: string, items: Array<any> }} catalog
 * @param {{ baseUrl?: string, mcpBaseUrl?: string, authUser?: { id: string, name: string } | null, db?: any }} [options]
 */
export async function handleMcpRpc(rpcRequest, catalog, options = {}) {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const mcpBaseUrl = normalizeBaseUrl(options.mcpBaseUrl || baseUrl);
  const authUser = options.authUser ?? null;
  const db = options.db ?? null;

  if (!rpcRequest || typeof rpcRequest !== 'object' || Array.isArray(rpcRequest)) {
    return jsonRpcError(null, -32600, 'Invalid Request: body must be a JSON-RPC 2.0 object');
  }

  const { jsonrpc, id, method, params } = rpcRequest;
  if (jsonrpc !== '2.0' || typeof method !== 'string' || method.length === 0) {
    return jsonRpcError(id ?? null, -32600, 'Invalid Request: expected jsonrpc "2.0" and string method');
  }

  if (method === 'notifications/initialized' || (id === undefined && method.startsWith('notifications/'))) {
    return null;
  }

  if (method === 'ping') {
    return jsonRpcResult(id, {});
  }

  if (method === 'initialize') {
    return jsonRpcResult(id, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {
        tools: { listChanged: false },
      },
      serverInfo: MCP_SERVER_INFO,
    });
  }

  if (method === 'tools/list') {
    return jsonRpcResult(id, {
      tools: MCP_TOOLS,
    });
  }

  if (method === 'tools/call') {
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      return jsonRpcError(id, -32602, 'Invalid params: expected { name, arguments }');
    }
    const { name, arguments: toolArgs = {} } = params;
    if (typeof name !== 'string' || name.length === 0) {
      return jsonRpcError(id, -32602, 'Invalid params: tool name must be a non-empty string');
    }

    try {
      switch (name) {
        case 'search_abilities': {
          const data = executeSearchAbilities(toolArgs, catalog, baseUrl);
          return jsonRpcResult(id, toolContentResult(data));
        }
        case 'inspect_ability': {
          const res = executeInspectAbility(toolArgs, catalog, baseUrl);
          return jsonRpcResult(id, toolContentResult(res.payload, res.isError));
        }
        case 'list_categories': {
          const data = executeListCategories(toolArgs, catalog);
          return jsonRpcResult(id, toolContentResult(data));
        }
        case 'get_install_guide': {
          const res = executeGetInstallGuide(toolArgs, catalog, baseUrl, mcpBaseUrl);
          return jsonRpcResult(id, toolContentResult(res.payload, res.isError));
        }
        case 'get_my_kit': {
          if (!authUser || !db) {
            return jsonRpcResult(
              id,
              toolContentResult(
                {
                  error: 'Authentication required to access your personal Skilltome Kit.',
                  setupUrl: `${baseUrl}/account`,
                },
                true
              )
            );
          }
          const kit = await getUserKit(db, authUser, catalog, baseUrl);
          const rawPlatform = typeof toolArgs?.platform === 'string' ? toolArgs.platform : '';
          const agentSuffix = rawPlatform
            ? ` --agent ${normalizePlatform(rawPlatform).cliAgent}`
            : '';
          const syncTarget = kit.isPublic ? kit.slug : 'me';
          return jsonRpcResult(
            id,
            toolContentResult({
              ...kit,
              syncCommand: `npx skilltome sync --kit ${syncTarget}${agentSuffix === ' --agent auto' ? '' : agentSuffix}`,
              ...(kit.isPublic ? {} : { syncNote: 'Private Kit: export SKILLTOME_TOKEN before running sync --kit me.' }),
            })
          );
        }
        case 'save_to_kit': {
          if (!authUser || !db) {
            return jsonRpcResult(
              id,
              toolContentResult(
                {
                  error: 'Authentication required to save abilities to your cloud Kit.',
                  setupUrl: `${baseUrl}/account`,
                },
                true
              )
            );
          }
          const abilityId = typeof toolArgs?.id === 'string' ? toolArgs.id.trim() : '';
          if (!abilityId) {
            throw invalidParamsError('id must be a non-empty string');
          }
          const res = await addKitItem(db, authUser, abilityId, catalog, baseUrl);
          if (!res.ok) {
            return jsonRpcResult(id, toolContentResult({ error: res.error }, true));
          }
          return jsonRpcResult(
            id,
            toolContentResult({
              saved: abilityId,
              totalItems: res.kit.abilityIds.length,
              shareUrl: res.kit.shareUrl,
              abilityIds: res.kit.abilityIds,
            })
          );
        }
        case 'remove_from_kit': {
          if (!authUser || !db) {
            return jsonRpcResult(
              id,
              toolContentResult(
                {
                  error: 'Authentication required to modify your cloud Kit.',
                  setupUrl: `${baseUrl}/account`,
                },
                true
              )
            );
          }
          const abilityId = typeof toolArgs?.id === 'string' ? toolArgs.id.trim() : '';
          if (!abilityId) {
            throw invalidParamsError('id must be a non-empty string');
          }
          const res = await removeKitItem(db, authUser, abilityId, catalog, baseUrl);
          return jsonRpcResult(
            id,
            toolContentResult({
              removed: abilityId,
              totalItems: res.kit.abilityIds.length,
              shareUrl: res.kit.shareUrl,
              abilityIds: res.kit.abilityIds,
            })
          );
        }
        default:
          return jsonRpcError(id, -32602, `Unknown tool: "${name}"`);
      }
    } catch (err) {
      if (err && typeof err.jsonRpcCode === 'number') {
        return jsonRpcError(id, err.jsonRpcCode, err.message);
      }
      console.error('MCP tool execution error:', err);
      return jsonRpcError(id, -32603, 'Internal tool execution error');
    }
  }

  return jsonRpcError(id, -32601, `Method not found: "${method}"`);
}
