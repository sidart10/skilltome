import { SHORT_URL_ORIGIN, buildShortAbilityUrl } from './short-doc.ts';

export const PRIMARY_AI_APPS = [
  'Claude',
  'ChatGPT',
  'Antigravity',
  'Codex',
  'Grokbot',
] as const;

export const EXTRA_AI_APPS = ['Cursor', 'VS Code'] as const;

export const ALL_AI_APPS = [...PRIMARY_AI_APPS, ...EXTRA_AI_APPS] as const;

export type PrimaryAiApp = (typeof PRIMARY_AI_APPS)[number];
export type ExtraAiApp = (typeof EXTRA_AI_APPS)[number];
export type AiApp = (typeof ALL_AI_APPS)[number];
export type GrokMode = 'cloud' | 'cli';

export type CatalogItemType =
  | 'skill'
  | 'plugin'
  | 'mcp'
  | 'agent'
  | 'team'
  | 'routine';

export interface CatalogItemSource {
  kind?: 'git' | 'remote-mcp';
  repo?: string;
  path?: string;
  commit?: string;
  remoteUrl?: string;
  vendor?: string;
  license?: string;
}

export interface CatalogItemInstall {
  marketplaceIds?: Record<string, string>;
  mcpbUrl?: string;
  remoteUrl?: string;
  hasSkillMd?: boolean;
}

export interface CatalogItem {
  id: string;
  type: CatalogItemType;
  addedAt?: string;
  source: CatalogItemSource;
  install?: CatalogItemInstall;
  storefront: {
    displayName: string;
    category: string;
    tags?: string[];
    experimental?: boolean;
    tagline: string;
    plainSummary?: string;
    highlights: string[];
    artifactSeed:
      | 'layered-glass-planes'
      | 'frosted-orb-ring'
      | 'translucent-hex-prism'
      | 'concentric-halo-disc'
      | 'sculpted-wave-ribbon'
      | 'faceted-crystal-cube';
  };
  audit: {
    tier: 'featured' | 'listed';
    craftScore: number;
    securityVerdict: 'pass' | 'reviewed' | 'llm-reviewed';
    harnessCompat?: Record<string, string>;
  };
}

export const SKILLTOME_MCP_URL = 'https://mcp.skilltome.xyz/mcp';

const ALLOWED_ACTION_SCHEMES = new Set([
  'https:',
  'grokbot:',
  'claude:',
  'claude-cli:',
  'antigravity:',
  'codex:',
  'cursor:',
  'vscode:',
]);

const GROK_BOT_PROMPT_MAX_URI_LEN = 1000;
const BUNDLE_HREF_RE = /^\/bundles\/[A-Za-z0-9._-]+$/;

export function typeShortLabel(type: CatalogItemType): string {
  switch (type) {
    case 'skill':
      return 'Skill';
    case 'plugin':
      return 'Plugin';
    case 'mcp':
      return 'MCP';
    case 'agent':
      return 'Agent';
    case 'team':
      return 'Team';
    case 'routine':
      return 'Routine';
  }
}

export function creatorKey(repo?: string): string {
  if (!repo) return 'community';
  return (repo.split('/')[0] || 'community').toLowerCase();
}

export function creatorLabelFromRepo(repo?: string): string {
  if (!repo) return 'Community';
  const rawOwner = repo.split('/')[0] || 'Community';
  const labels: Record<string, string> = {
    anthropics: 'Anthropic',
    openai: 'OpenAI',
    microsoft: 'Microsoft',
    cloudflare: 'Cloudflare',
    'vercel-labs': 'Vercel Labs',
    modelcontextprotocol: 'MCP Official',
    'google-labs-code': 'Google Labs',
    google: 'Google',
    github: 'GitHub',
    'supabase-community': 'Supabase',
    supabase: 'Supabase',
    huggingface: 'Hugging Face',
    neondatabase: 'Neon',
    upstash: 'Upstash',
    firecrawl: 'Firecrawl',
    makenotion: 'Notion',
    stripe: 'Stripe',
    aimlapi: 'AI/ML API',
    obra: 'Obra',
    t3dotgg: 'T3',
    'off-grid-ai': 'Off-Grid AI',
    'heygen-com': 'HeyGen',
    sidart10: 'Skilltome Originals',
    'skilltome-community': 'Skilltome Curated',
  };
  return labels[rawOwner.toLowerCase()] ?? rawOwner;
}

/**
 * Fail-closed check: only advertise `.skill` archives when `install.hasSkillMd === true`
 * and the item is not an MCP server.
 */
export function itemHasSkillMd(item: Pick<CatalogItem, 'type' | 'install'>): boolean {
  return item.type !== 'mcp' && item.install?.hasSkillMd === true;
}

export function getRemoteMcpUrl(item: Pick<CatalogItem, 'source' | 'install'>): string | null {
  const url = item.source?.remoteUrl ?? item.install?.remoteUrl ?? null;
  if (!url || typeof url !== 'string') return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function isRemoteMcp(item: Pick<CatalogItem, 'type' | 'source' | 'install'>): boolean {
  if (item.source?.kind === 'remote-mcp') return true;
  return item.type === 'mcp' && Boolean(getRemoteMcpUrl(item)) && !item.source?.repo;
}

export function getRemoteVendor(item: Pick<CatalogItem, 'type' | 'source' | 'install'>): string {
  const explicit = item.source?.vendor?.trim();
  if (explicit) return explicit;
  const remoteUrl = getRemoteMcpUrl(item);
  if (remoteUrl) {
    try {
      const host = new URL(remoteUrl).hostname.replace(/^www\./, '');
      const parts = host.split('.').filter(Boolean);
      const base =
        parts.length >= 2 && /^(mcp|api|app|connect)$/.test(parts[0])
          ? parts[1]
          : parts[0] || host;
      return base ? base.charAt(0).toUpperCase() + base.slice(1) : host;
    } catch {
      return 'Provider';
    }
  }
  return creatorLabelFromRepo(item.source?.repo);
}

export function remoteHostBadgeLabel(
  item: Pick<CatalogItem, 'type' | 'source' | 'install'>
): string | null {
  if (!isRemoteMcp(item)) return null;
  return `Hosted by ${getRemoteVendor(item)} (Remote)`;
}

export function buildSourceUrl(item: Pick<CatalogItem, 'id' | 'type' | 'source' | 'install'>): string | null {
  const repo = item.source?.repo?.trim();
  if (repo && /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo)) {
    const commit = item.source?.commit?.trim();
    if (commit && /^[0-9a-f]{7,40}$/i.test(commit)) {
      const encodedPath = item.source?.path
        ? '/' +
          item.source.path
            .replace(/^\/+/, '')
            .split('/')
            .filter((seg) => seg && seg !== '.' && seg !== '..')
            .map((seg) => encodeURIComponent(seg))
            .join('/')
        : '';
      return `https://github.com/${repo}/tree/${commit}${encodedPath === '/' ? '' : encodedPath}`;
    }
    return `https://github.com/${repo}`;
  }
  return getRemoteMcpUrl(item);
}

export function appToCliTarget(app: AiApp): string {
  switch (app) {
    case 'Claude':
      return 'claude';
    case 'Antigravity':
      return 'antigravity';
    case 'Codex':
      return 'codex';
    case 'Grokbot':
      return 'grok-build';
    case 'Cursor':
      return 'cursor';
    case 'VS Code':
      return 'copilot';
    default:
      return 'auto';
  }
}

export function nativeConfigMeta(app: AiApp): { configFile: string; skillsDir: string } {
  switch (app) {
    case 'Antigravity':
      return {
        configFile: '~/.gemini/config/mcp_config.json',
        skillsDir: '.agents/skills/',
      };
    case 'Codex':
      return {
        configFile: '.codex/config.toml',
        skillsDir: '.codex/skills/',
      };
    case 'Grokbot':
      return {
        configFile: '.grok/config.toml',
        skillsDir: '.grok/skills/',
      };
    case 'Cursor':
      return {
        configFile: '.cursor/mcp.json',
        skillsDir: '.cursor/rules/',
      };
    case 'VS Code':
      return {
        configFile: '.vscode/mcp.json',
        skillsDir: '.github/copilot-instructions.md',
      };
    default:
      return {
        configFile: '.mcp.json',
        skillsDir: '.agents/skills/',
      };
  }
}

export function buildCliCommand(
  item: Pick<CatalogItem, 'id' | 'type' | 'source' | 'install'>,
  app: AiApp,
  grokMode: GrokMode = 'cloud'
): string {
  const remoteUrl = getRemoteMcpUrl(item);
  if (app === 'Grokbot' && grokMode === 'cli' && item.type === 'mcp' && remoteUrl) {
    return `grok mcp add --transport http ${item.id} ${remoteUrl}`;
  }
  const target = app === 'Grokbot' && grokMode === 'cli' ? 'grok-build' : appToCliTarget(app);
  return `npx skilltome add ${item.id}${target === 'auto' ? '' : ` --agent ${target}`}`;
}

export function buildMcpSnippet(
  items: Pick<CatalogItem, 'id' | 'type' | 'source' | 'install'>[],
  app: AiApp
): { format: 'json' | 'toml'; code: string; label: string } {
  const single = items.length === 1 ? items[0] : null;
  const url = (single && getRemoteMcpUrl(single)) || SKILLTOME_MCP_URL;
  const rawName = single?.type === 'mcp' ? single.id : 'skilltome';
  const safeTomlKey = /^[A-Za-z0-9_-]+$/.test(rawName) ? rawName : JSON.stringify(rawName);

  if (app === 'Codex' || app === 'Grokbot') {
    return {
      format: 'toml',
      label: 'MCP TOML configuration',
      code: `[mcp_servers.${safeTomlKey}]\nurl = ${JSON.stringify(url)}`,
    };
  }

  if (app === 'Antigravity') {
    return {
      format: 'json',
      label: 'MCP JSON configuration',
      code: JSON.stringify(
        {
          mcpServers: {
            [rawName]: {
              serverUrl: url,
            },
          },
        },
        null,
        2
      ),
    };
  }

  return {
    format: 'json',
    label: 'MCP JSON configuration',
    code: JSON.stringify(
      {
        mcpServers: {
          [rawName]: { url },
        },
      },
      null,
      2
    ),
  };
}

export function isSafeActionHref(href: string): boolean {
  if (!href || typeof href !== 'string') return false;
  if (BUNDLE_HREF_RE.test(href)) return !href.includes('..');
  try {
    const parsed = new URL(href);
    return ALLOWED_ACTION_SCHEMES.has(parsed.protocol);
  } catch {
    return false;
  }
}

function encodeBase64Utf8(value: string): string {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(value, 'utf8').toString('base64');
  }
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function buildCompactPrompt(
  item: Pick<CatalogItem, 'id' | 'type' | 'storefront'>,
  verb: string,
  origin = SHORT_URL_ORIGIN
): string {
  const shortUrl = buildShortAbilityUrl(item.id, origin);
  return `${verb} ${item.storefront.displayName}: ${shortUrl}`;
}

function buildGrokBotPromptUrl(
  item: Pick<CatalogItem, 'id' | 'type' | 'storefront'>,
  origin = SHORT_URL_ORIGIN
): { href: string; promptLength: number } {
  const shortUrl = buildShortAbilityUrl(item.id, origin);
  const verb = item.type === 'routine' ? 'Set up routine from' : 'Teach me';
  let prompt = `${verb} ${item.storefront.displayName}: ${shortUrl}`;
  let href = `grokbot://app/v1/prompt?text=${encodeURIComponent(prompt)}`;
  if (href.length > GROK_BOT_PROMPT_MAX_URI_LEN) {
    prompt = `Read: ${shortUrl}`;
    href = `grokbot://app/v1/prompt?text=${encodeURIComponent(prompt)}`;
  }
  return { href, promptLength: prompt.length };
}

export type PrimaryActionKind =
  | 'deeplink'
  | 'external-link'
  | 'download'
  | 'open-sheet'
  | 'copy-cli'
  | 'kit';

export interface PrimaryAction {
  label: string;
  kind: PrimaryActionKind;
  href?: string;
  command?: string;
  meta: string;
  uriPreview: string;
  saved?: boolean;
}

export interface PrimaryActionOptions {
  grokMode?: GrokMode;
  inKit?: boolean;
  origin?: string;
}

function kitFallbackAction(
  item: Pick<CatalogItem, 'id'>,
  appLabel: string,
  inKit: boolean
): PrimaryAction {
  return {
    label: inKit ? 'Saved ✓' : 'Save',
    kind: 'kit',
    meta: `${appLabel} + MCP · load_ability("${item.id}")`,
    uriPreview: `${SKILLTOME_MCP_URL}/personal → load_ability("${item.id}")`,
    saved: inKit,
  };
}

function mcpConnectAction(
  item: CatalogItem,
  app: AiApp,
  grokMode: GrokMode
): PrimaryAction {
  const remoteUrl = getRemoteMcpUrl(item);
  if (remoteUrl) {
    return {
      label: 'Connect',
      kind: 'open-sheet',
      meta: `${app} · ${remoteHostBadgeLabel(item) ?? 'Remote MCP'}`,
      uriPreview: remoteUrl,
    };
  }
  const command = buildCliCommand(item, app, grokMode);
  return {
    label: 'Install',
    kind: 'open-sheet',
    meta: `${app} · Local MCP (run via CLI or .mcpb)`,
    uriPreview: command,
  };
}

export function getPrimaryAction(
  item: CatalogItem,
  app: AiApp,
  options: PrimaryActionOptions = {}
): PrimaryAction {
  const grokMode: GrokMode = options.grokMode ?? 'cloud';
  const inKit = Boolean(options.inKit);
  const origin = options.origin ?? SHORT_URL_ORIGIN;
  const marketplaceIds = item.install?.marketplaceIds ?? {};
  const remoteUrl = getRemoteMcpUrl(item);

  if (app === 'Grokbot' && grokMode === 'cli') {
    const command = buildCliCommand(item, 'Grokbot', 'cli');
    return {
      label: 'Install',
      kind: 'copy-cli',
      command,
      meta:
        item.type === 'mcp' && remoteUrl
          ? 'Grok Build · Ready to paste grok mcp add'
          : 'Grok Build · Ready to paste in terminal',
      uriPreview: command,
    };
  }

  if (app === 'Grokbot') {
    const grokPluginId = marketplaceIds['grok-bot'];
    if (item.type === 'plugin' && grokPluginId) {
      const href = `https://x.ai/bot/plugin/${encodeURIComponent(grokPluginId)}`;
      return {
        label: 'Add',
        kind: 'external-link',
        href,
        meta: 'Grok Bot · Official plugin link',
        uriPreview: href,
      };
    }

    const templateId = marketplaceIds['grok-bot-template'];
    if (templateId && (item.type === 'agent' || item.type === 'team')) {
      const href = `https://x.ai/bot/${encodeURIComponent(templateId)}`;
      return {
        label: 'Use Bot',
        kind: 'external-link',
        href,
        meta: 'Grok Bot · Bot template',
        uriPreview: href,
      };
    }

    if (item.type === 'mcp') {
      return mcpConnectAction(item, 'Grokbot', grokMode);
    }

    const { href, promptLength } = buildGrokBotPromptUrl(item, origin);
    return {
      label: 'Open',
      kind: 'deeplink',
      href,
      meta: `Grok Bot · ${promptLength}/1000 chars`,
      uriPreview: href,
    };
  }

  if (app === 'Claude') {
    if (item.type === 'mcp' && item.install?.mcpbUrl) {
      const href = `/bundles/${encodeURIComponent(item.id)}.mcpb`;
      return {
        label: 'Install',
        kind: 'download',
        href,
        meta: 'Claude Desktop · .mcpb bundle',
        uriPreview: `${origin}${href}`,
      };
    }

    if (item.type === 'skill' && itemHasSkillMd(item)) {
      const prompt = buildCompactPrompt(item, 'Use skill from', origin);
      const href = `claude://claude.ai/new?q=${encodeURIComponent(prompt)}`;
      return {
        label: 'Open',
        kind: 'deeplink',
        href,
        meta: `Claude · ${prompt.length}/5000 chars`,
        uriPreview: href,
      };
    }

    return kitFallbackAction(item, 'Claude', inKit);
  }

  if (app === 'ChatGPT') {
    if (item.type === 'mcp') {
      return mcpConnectAction(item, 'ChatGPT', grokMode);
    }

    const chatgptPluginId = marketplaceIds['chatgpt'];
    if (item.type === 'plugin' && chatgptPluginId) {
      const href = `https://chatgpt.com/plugins/${encodeURIComponent(chatgptPluginId)}?open_in_app`;
      return {
        label: 'Open',
        kind: 'external-link',
        href,
        meta: 'ChatGPT · Official plugin',
        uriPreview: href,
      };
    }

    return kitFallbackAction(item, 'ChatGPT', inKit);
  }

  if (app === 'Antigravity') {
    const agPluginId = marketplaceIds['antigravity'];
    if (item.type === 'plugin' && agPluginId) {
      const href = `antigravity://plugin/${encodeURIComponent(agPluginId)}`;
      return {
        label: 'Open',
        kind: 'deeplink',
        href,
        meta: 'Antigravity · Marketplace plugin',
        uriPreview: href,
      };
    }

    if (item.type === 'mcp') {
      return mcpConnectAction(item, 'Antigravity', grokMode);
    }

    return kitFallbackAction(item, 'Antigravity', inKit);
  }

  if (app === 'Codex') {
    const codexPluginId = marketplaceIds['codex'];
    if (item.type === 'plugin' && codexPluginId) {
      const marketplace = marketplaceIds['codex-marketplace'];
      const query = marketplace ? `?marketplace=${encodeURIComponent(marketplace)}` : '';
      const href = `codex://plugins/install/${encodeURIComponent(codexPluginId)}${query}`;
      return {
        label: 'Install',
        kind: 'deeplink',
        href,
        meta: 'Codex · Marketplace plugin',
        uriPreview: href,
      };
    }

    if (item.type === 'mcp') {
      return mcpConnectAction(item, 'Codex', grokMode);
    }

    if (item.type === 'routine') {
      const href = 'codex://automations';
      return {
        label: 'Open',
        kind: 'deeplink',
        href,
        meta: 'Codex · Automations',
        uriPreview: href,
      };
    }

    const prompt = buildCompactPrompt(item, 'Use skill from', origin);
    const href = `codex://new?prompt=${encodeURIComponent(prompt)}`;
    return {
      label: 'Open',
      kind: 'deeplink',
      href,
      meta: 'Codex · Prompt link',
      uriPreview: href,
    };
  }

  if (app === 'Cursor') {
    if (item.type === 'mcp' && remoteUrl) {
      const cfg = encodeBase64Utf8(JSON.stringify({ url: remoteUrl }));
      const href = `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(item.id)}&config=${encodeURIComponent(cfg)}`;
      return {
        label: 'Add',
        kind: 'deeplink',
        href,
        meta: 'Cursor · MCP install link',
        uriPreview: href,
      };
    }

    if (item.type === 'mcp') {
      return mcpConnectAction(item, 'Cursor', grokMode);
    }

    const prompt = buildCompactPrompt(item, 'Use skill from', origin);
    const href = `cursor://anysphere.cursor-deeplink/prompt?text=${encodeURIComponent(prompt)}`;
    return {
      label: 'Open',
      kind: 'deeplink',
      href,
      meta: 'Cursor · Prompt link',
      uriPreview: href,
    };
  }

  if (app === 'VS Code') {
    if (item.type === 'mcp' && remoteUrl) {
      const payload = JSON.stringify({ name: item.id, type: 'http', url: remoteUrl });
      const inner = `vscode:mcp/install?${encodeURIComponent(payload)}`;
      const href = `https://vscode.dev/redirect?url=${encodeURIComponent(inner)}`;
      return {
        label: 'Add',
        kind: 'external-link',
        href,
        meta: 'VS Code · MCP install link',
        uriPreview: href,
      };
    }

    if (item.type === 'mcp') {
      return mcpConnectAction(item, 'VS Code', grokMode);
    }

    const prompt = buildCompactPrompt(item, 'Use skill from', origin);
    const href = `vscode://GitHub.Copilot-Chat/chat?prompt=${encodeURIComponent(prompt)}`;
    return {
      label: 'Open',
      kind: 'deeplink',
      href,
      meta: 'VS Code · Copilot Chat link',
      uriPreview: href,
    };
  }

  return kitFallbackAction(item, 'My Kit', inKit);
}
