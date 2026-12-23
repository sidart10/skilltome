import { getHarnessCompatState } from '@skilltome/schema';
import { SHORT_URL_ORIGIN } from './short-doc.ts';

export const PRIMARY_AI_APPS = [
  'Claude',
  'ChatGPT',
  'Antigravity',
  'Codex',
  'Grokbot',
] as const;

export const EXTRA_AI_APPS = ['Grok Build', 'VS Code'] as const;

export const ALL_AI_APPS = [...PRIMARY_AI_APPS, ...EXTRA_AI_APPS] as const;

export type PrimaryAiApp = (typeof PRIMARY_AI_APPS)[number];
export type ExtraAiApp = (typeof EXTRA_AI_APPS)[number];
export type AiApp = (typeof ALL_AI_APPS)[number];
export type GrokMode = 'cloud' | 'cli';
export type CompatState = 'native' | 'adapted' | 'unsupported';

export type CatalogItemType =
  | 'skill'
  | 'plugin'
  | 'mcp'
  | 'agent'
  | 'team'
  | 'routine';

export interface CatalogItemSource {
  kind?: 'git' | 'remote-mcp' | 'marketplace-listing';
  repo?: string;
  path?: string;
  commit?: string;
  remoteUrl?: string;
  listingUrl?: string;
  marketplace?: string;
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
  'antigravity:',
  'codex:',
  'cursor:',
  'vscode:',
]);

const BUNDLE_HREF_RE = /^\/bundles\/[A-Za-z0-9._-]+$/;

const APP_QUERY_SLUGS: Record<string, AiApp> = {
  claude: 'Claude',
  'claude-code': 'Claude',
  chatgpt: 'ChatGPT',
  openai: 'ChatGPT',
  antigravity: 'Antigravity',
  codex: 'Codex',
  grokbot: 'Grokbot',
  'grok-bot': 'Grokbot',
  'grok-build': 'Grok Build',
  grokbuild: 'Grok Build',
  cursor: 'Grok Build',
  vscode: 'VS Code',
  'vs-code': 'VS Code',
  copilot: 'VS Code',
};

export function appToQueryParam(app: AiApp): string {
  switch (app) {
    case 'Claude':
      return 'claude';
    case 'ChatGPT':
      return 'chatgpt';
    case 'Antigravity':
      return 'antigravity';
    case 'Codex':
      return 'codex';
    case 'Grokbot':
      return 'grokbot';
    case 'Grok Build':
      return 'grok-build';
    case 'VS Code':
      return 'vscode';
  }
}

export function parseAppQueryParam(raw: string | null | undefined): AiApp | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  return Object.hasOwn(APP_QUERY_SLUGS, key) ? APP_QUERY_SLUGS[key] : null;
}

export function appDisplayLabel(app: AiApp): string {
  return app === 'Grok Build' ? 'Grok Build (Cursor)' : app;
}

export function appToCompatKey(app: AiApp): string {
  switch (app) {
    case 'Claude':
      return 'claude-code';
    case 'ChatGPT':
      return 'chatgpt';
    case 'Antigravity':
      return 'antigravity';
    case 'Codex':
      return 'codex';
    case 'Grokbot':
      return 'grok-bot';
    case 'Grok Build':
      return 'grok-build';
    case 'VS Code':
      return 'copilot-cli';
  }
}

export function getAppCompatState(item: CatalogItem, app: AiApp): CompatState {
  return getHarnessCompatState(item, appToCompatKey(app)) as CompatState;
}

export function isAppCompatible(item: CatalogItem, app: AiApp): boolean {
  return getAppCompatState(item, app) !== 'unsupported';
}

export interface CompatPill {
  key: string;
  label: string;
  state: CompatState;
}

const CANONICAL_COMPAT_DISPLAY: Array<{ key: string; label: string }> = [
  { key: 'claude-code', label: 'Claude' },
  { key: 'chatgpt', label: 'ChatGPT' },
  { key: 'antigravity', label: 'Antigravity' },
  { key: 'codex', label: 'Codex' },
  { key: 'grok-bot', label: 'Grokbot' },
  { key: 'grok-build', label: 'Grok Build (Cursor)' },
  { key: 'opencode', label: 'OpenCode' },
  { key: 'gemini-cli', label: 'Gemini CLI' },
  { key: 'copilot-cli', label: 'Copilot CLI' },
];

/**
 * Deduplicates legacy `grokbot` and collapses `grok-build` + `cursor` into
 * a single `Grok Build (Cursor)` entry so Compatibility UI never shows duplicates.
 */
export function formatCompatPills(harnessCompat?: Record<string, string>): CompatPill[] {
  const compat = harnessCompat ?? {};
  const pills: CompatPill[] = [];
  for (const { key, label } of CANONICAL_COMPAT_DISPLAY) {
    let raw = compat[key];
    if (!raw && key === 'grok-build') raw = compat.cursor;
    if (!raw && key === 'grok-bot') raw = compat.grokbot;
    if (raw === 'native' || raw === 'adapted' || raw === 'unsupported') {
      pills.push({ key, label, state: raw });
    }
  }
  return pills;
}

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
    'xai-org': 'xAI',
    cobusgreyling: 'Cobus Greyling',
    sidart10: 'Skilltome Originals',
    'skilltome-community': 'Skilltome Curated',
    getsentry: 'Sentry',
    mongodb: 'MongoDB',
    axiomhq: 'Axiom',
    'tavily-ai': 'Tavily',
    railwayapp: 'Railway',
    'datadog-labs': 'Datadog',
    googlechrome: 'Google Chrome',
    chromedevtools: 'Chrome DevTools',
    expo: 'Expo',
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

export function getListingUrl(item: Pick<CatalogItem, 'source'>): string | null {
  const url = item.source?.listingUrl ?? null;
  if (!url || typeof url !== 'string') return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function isMarketplaceListing(item: Pick<CatalogItem, 'source'>): boolean {
  return item.source?.kind === 'marketplace-listing';
}

export function marketplaceHostBadgeLabel(
  item: Pick<CatalogItem, 'source'>
): string | null {
  if (!isMarketplaceListing(item)) return null;
  const vendor = item.source?.vendor?.trim();
  const mp = item.source?.marketplace?.trim();
  if (mp === 'grok-marketplace' || (vendor && vendor.toLowerCase() === 'xai')) {
    return 'Hosted on Grok Marketplace (xAI)';
  }
  if (mp === 'openai-curated') {
    return 'Official OpenAI Plugin';
  }
  return `Hosted on ${vendor || 'Official'} Marketplace`;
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
  return getRemoteMcpUrl(item) ?? getListingUrl(item);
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
    case 'Grok Build':
      return 'grok-build';
    case 'VS Code':
      return 'copilot';
    default:
      return 'auto';
  }
}

export function nativeConfigMeta(app: AiApp): { configFile: string; skillsDir: string } {
  switch (app) {
    case 'Claude':
      return {
        configFile: 'Settings → Connectors (Desktop/Web) or .mcp.json (Claude Code)',
        skillsDir: '.claude/skills/',
      };
    case 'ChatGPT':
      return {
        configFile: 'Settings → Apps & Connectors',
        skillsDir: 'Connectors / Chat',
      };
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
    case 'Grok Build':
      return {
        configFile: '.grok/config.toml',
        skillsDir: '.grok/skills/',
      };
    case 'Grokbot':
      return {
        configFile: 'Connect apps in Grok Bot',
        skillsDir: 'Bot library (cloud)',
      };
    case 'VS Code':
      return {
        configFile: '.vscode/mcp.json',
        skillsDir: '.github/skills/',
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
  const claudeOfficialId = item.install?.marketplaceIds?.['claude-official'];
  if (app === 'Claude' && claudeOfficialId) {
    return `claude plugin install ${claudeOfficialId}@claude-plugins-official`;
  }
  const remoteUrl = getRemoteMcpUrl(item);
  if ((app === 'Grok Build' || (app === 'Grokbot' && grokMode === 'cli')) && item.type === 'mcp' && remoteUrl) {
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

  if (app === 'Codex' || app === 'Grok Build' || app === 'Grokbot') {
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
      meta: `${appDisplayLabel(app)} · ${remoteHostBadgeLabel(item) ?? 'Remote MCP'}`,
      uriPreview: remoteUrl,
    };
  }
  const command = buildCliCommand(item, app, grokMode);
  return {
    label: 'Install',
    kind: 'open-sheet',
    meta: `${appDisplayLabel(app)} · Local MCP (run via CLI or .mcpb)`,
    uriPreview: command,
  };
}

/**
 * Returns only verified, reliable primary actions per app & type.
 * Unverified OS prompt schemes (`claude://`, `claude-cli://`, `grokbot://`, etc.)
 * are intentionally excluded so cards and modals never fire broken handlers.
 */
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
    const command = buildCliCommand(item, 'Grok Build', 'cli');
    return {
      label: 'Install',
      kind: 'open-sheet',
      command,
      meta:
        item.type === 'mcp' && remoteUrl
          ? 'Grok Build (Cursor) · grok mcp add'
          : 'Grok Build (Cursor) · CLI install',
      uriPreview: command,
    };
  }

  if (app === 'Grokbot') {
    const grokPluginId = marketplaceIds['grok-bot'];
    if (item.type === 'plugin' && grokPluginId) {
      const href = `https://x.ai/bot/plugin/${encodeURIComponent(grokPluginId)}`;
      return {
        label: 'Add in Grok Bot ↗',
        kind: 'external-link',
        href,
        meta: 'Grok Bot · Official plugin',
        uriPreview: href,
      };
    }

    const templateId = marketplaceIds['grok-bot-template'];
    if (templateId && (item.type === 'agent' || item.type === 'team')) {
      const href = `https://x.ai/bot/${encodeURIComponent(templateId)}`;
      return {
        label: 'Add Bot in Grok Bot ↗',
        kind: 'external-link',
        href,
        meta: 'Grok Bot · Official Bot',
        uriPreview: href,
      };
    }

    if (item.type === 'mcp') {
      return mcpConnectAction(item, 'Grokbot', grokMode);
    }

    return kitFallbackAction(item, 'Grokbot', inKit);
  }

  if (app === 'Claude') {
    if (item.type === 'mcp' && item.install?.mcpbUrl) {
      const href = `/bundles/${encodeURIComponent(item.id)}.mcpb`;
      return {
        label: 'Install .mcpb',
        kind: 'download',
        href,
        meta: 'Claude Desktop · .mcpb installer',
        uriPreview: `${origin}${href}`,
      };
    }

    if (item.type === 'mcp') {
      return mcpConnectAction(item, 'Claude', grokMode);
    }

    return kitFallbackAction(item, 'Claude', inKit);
  }

  if (app === 'ChatGPT') {
    const chatgptPluginId = marketplaceIds.chatgpt;
    if (chatgptPluginId) {
      const href = `https://chatgpt.com/plugins/${encodeURIComponent(chatgptPluginId)}?open_in_app`;
      return {
        label: 'Add in ChatGPT ↗',
        kind: 'external-link',
        href,
        meta: 'ChatGPT · Official plugin',
        uriPreview: href,
      };
    }

    if (item.type === 'mcp') {
      return mcpConnectAction(item, 'ChatGPT', grokMode);
    }

    return kitFallbackAction(item, 'ChatGPT', inKit);
  }

  if (app === 'Antigravity') {
    const agPluginId = marketplaceIds.antigravity;
    if (agPluginId) {
      const agMp = marketplaceIds['antigravity-marketplace'];
      const query = agMp ? `?marketplace=${encodeURIComponent(agMp)}` : '';
      const href = `antigravity://plugin/${encodeURIComponent(agPluginId)}${query}`;
      return {
        label: 'Open in Antigravity',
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
    const codexPluginId = marketplaceIds.codex;
    if (codexPluginId) {
      const marketplace = marketplaceIds['codex-marketplace'];
      const query = marketplace ? `?marketplace=${encodeURIComponent(marketplace)}` : '';
      const href = `codex://plugins/install/${encodeURIComponent(codexPluginId)}${query}`;
      return {
        label: 'Install in Codex',
        kind: 'deeplink',
        href,
        meta: 'Codex · Official plugin',
        uriPreview: href,
      };
    }

    if (item.type === 'mcp') {
      return mcpConnectAction(item, 'Codex', grokMode);
    }

    return kitFallbackAction(item, 'Codex', inKit);
  }

  if (app === 'Grok Build') {
    if (item.type === 'mcp' && remoteUrl) {
      const cfg = encodeBase64Utf8(JSON.stringify({ url: remoteUrl }));
      const href = `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(item.id)}&config=${encodeURIComponent(cfg)}`;
      return {
        label: 'Add in Grok Build',
        kind: 'deeplink',
        href,
        meta: 'Grok Build (Cursor) · MCP install',
        uriPreview: href,
      };
    }

    const grokMpSlug = marketplaceIds['grok-marketplace'];
    if (item.type === 'plugin' && grokMpSlug && grokMpSlug.includes('/')) {
      const encodedPath = grokMpSlug
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');
      const href = `https://grok.com/marketplace/plugins/${encodedPath}`;
      return {
        label: 'Open in Grok Marketplace ↗',
        kind: 'external-link',
        href,
        meta: 'Grok Build (Cursor) · Official marketplace',
        uriPreview: href,
      };
    }

    if (item.type === 'mcp') {
      return mcpConnectAction(item, 'Grok Build', grokMode);
    }

    const command = buildCliCommand(item, 'Grok Build', 'cli');
    return {
      label: 'Install',
      kind: 'open-sheet',
      command,
      meta: 'Grok Build (Cursor) · CLI or .agents/skills/',
      uriPreview: command,
    };
  }

  if (app === 'VS Code') {
    const mcpRegistryId = marketplaceIds['mcp-registry'];
    if (item.type === 'mcp' && mcpRegistryId) {
      const inner = `vscode:mcp/by-name/${mcpRegistryId}`;
      const href = `https://vscode.dev/redirect?url=${encodeURIComponent(inner)}`;
      return {
        label: 'Add in VS Code ↗',
        kind: 'external-link',
        href,
        meta: 'VS Code · Official MCP Registry',
        uriPreview: href,
      };
    }

    if (item.type === 'mcp' && remoteUrl) {
      const payload = JSON.stringify({ name: item.id, type: 'http', url: remoteUrl });
      const inner = `vscode:mcp/install?${encodeURIComponent(payload)}`;
      const href = `https://vscode.dev/redirect?url=${encodeURIComponent(inner)}`;
      return {
        label: 'Add in VS Code ↗',
        kind: 'external-link',
        href,
        meta: 'VS Code · MCP install',
        uriPreview: href,
      };
    }

    if (item.type === 'mcp') {
      return mcpConnectAction(item, 'VS Code', grokMode);
    }

    return kitFallbackAction(item, 'VS Code', inKit);
  }

  return kitFallbackAction(item, 'My Kit', inKit);
}
