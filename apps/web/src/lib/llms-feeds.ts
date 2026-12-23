import { COMPONENT_TYPES } from '@skilltome/schema';

export const LLMS_COMPACT_THRESHOLD = 400;

export const LLMS_SHARD_MAP: Readonly<Record<string, { slug: string; label: string; plural: string }>> =
  Object.freeze({
    skill: { slug: 'skills', label: 'Skill', plural: 'Skills' },
    plugin: { slug: 'plugins', label: 'Plugin', plural: 'Plugins' },
    mcp: { slug: 'mcps', label: 'MCP Server', plural: 'MCP Servers' },
    agent: { slug: 'agents', label: 'Agent', plural: 'Agents' },
    team: { slug: 'teams', label: 'Agent Team (Experimental)', plural: 'Agent Teams (Experimental)' },
    routine: { slug: 'routines', label: 'Routine', plural: 'Routines' },
  });

export const LLMS_SHARD_ENTRIES = Object.freeze(
  COMPONENT_TYPES.map((type) => ({
    type,
    ...(LLMS_SHARD_MAP[type] ?? { slug: `${type}s`, label: type, plural: `${type}s` }),
  }))
);

function resolveUpstreamUrl(item: any): string {
  if (item?.source?.kind === 'remote-mcp' && item?.source?.remoteUrl) {
    return String(item.source.remoteUrl);
  }
  if (item?.source?.kind === 'marketplace-listing' && item?.source?.listingUrl) {
    return String(item.source.listingUrl);
  }
  if (item?.source?.repo) {
    const commit = item.source.commit || 'HEAD';
    return `https://github.com/${item.source.repo}/tree/${commit}${item.source.path ? `/${item.source.path}` : ''}`;
  }
  return item?.source?.remoteUrl
    ? String(item.source.remoteUrl)
    : item?.source?.listingUrl
      ? String(item.source.listingUrl)
      : `/ability/${item.id}`;
}

function resolveBundleLabelAndPath(item: any): string {
  if (item?.source?.kind === 'remote-mcp') {
    return `Remote MCP: ${item.source.remoteUrl}`;
  }
  if (item?.source?.kind === 'marketplace-listing') {
    return `Native Listing: ${item.source.listingUrl}`;
  }
  const hasSkillMd = item?.type !== 'mcp' && item?.install?.hasSkillMd === true;
  const parts = [`Bundle: /bundles/${item.id}.${hasSkillMd ? 'skill' : 'zip'}`];
  if (item?.install?.mcpbUrl) {
    parts.push(`MCPB: /bundles/${item.id}.mcpb`);
  }
  return parts.join(' | ');
}

function resolveProvenanceTag(item: any): string {
  if (item?.source?.kind === 'remote-mcp') {
    const vendor = item?.source?.vendor ? `Hosted by ${item.source.vendor}` : 'Remote HTTPS';
    return `[${vendor}]`;
  }
  if (item?.source?.kind === 'marketplace-listing') {
    const vendor = item?.source?.vendor || 'Official';
    return `[Hosted on ${vendor} Marketplace]`;
  }
  return `[${item?.source?.license || 'Permissive'}]`;
}

function formatAbilityFullBlock(item: any): string[] {
  const compatSummary = Object.entries(item?.audit?.harnessCompat ?? {})
    .map(([harness, status]) => `${harness}=${status}`)
    .join(', ');
  const isRemote = item?.source?.kind === 'remote-mcp';
  const isMarketplace = item?.source?.kind === 'marketplace-listing';

  return [
    `## ${item.storefront.displayName} (\`${item.id}\`)`,
    `- Type: ${item.type} | Category: ${item.storefront.category} | Tier: ${item.audit.tier} | Craft Score: ${item.audit.craftScore}/100`,
    `- Summary: ${item.storefront.tagline}`,
    ...(item.storefront.plainSummary ? [`- Details: ${item.storefront.plainSummary}`] : []),
    `- Highlights: ${(item.storefront.highlights ?? []).join(', ')}`,
    isMarketplace
      ? `- Hosting: ${item.source.vendor || 'Official'} Marketplace (Pointer-only listing; not source-scanned)`
      : isRemote
        ? `- Hosting: ${item.source.vendor || 'Vendor'} (Remote HTTPS MCP)`
        : `- License: ${item.source.license}`,
    `- Upstream${isRemote || isMarketplace ? '' : ' (pinned)'}: ${resolveUpstreamUrl(item)}`,
    `- Compatibility: ${compatSummary}`,
    `- Page: /ability/${item.id} | Short: /s/${item.id} | Detail JSON: /api/v1/abilities/${item.id}.json | ${resolveBundleLabelAndPath(item)}`,
    '',
  ];
}

/**
 * Renders the root `/llms.txt` index, advertising all 6 type-sharded feeds.
 * Above `compactThreshold` items (default 400), emits a compact index (counts,
 * Starter Kits, featured picks, and shard links) to prevent LLM crawler bloat.
 */
export function renderCompactLlmsTxt(
  catalog: { version: string; generatedAt: string; items: any[] },
  starterKits: any[],
  { compactThreshold = LLMS_COMPACT_THRESHOLD } = {}
): string {
  const items = Array.isArray(catalog?.items) ? catalog.items : [];
  const typeCounts = new Map<string, number>();
  const categoryCounts = new Map<string, number>();
  for (const item of items) {
    typeCounts.set(item.type, (typeCounts.get(item.type) ?? 0) + 1);
    const cat = item.storefront?.category || 'other';
    categoryCounts.set(cat, (categoryCounts.get(cat) ?? 0) + 1);
  }

  const lines = [
    '# Skilltome — Verified AI Abilities Catalog',
    '',
    '> Curated, safety-checked skills, plugins, MCP servers, agents, experimental teams, and routines for Claude, ChatGPT, Antigravity, Codex, and Grokbot.',
    '',
    '## Catalog API & Sharded Agent Feeds',
    '- JSON Index: /api/v1/catalog.json',
    '- Slim Gallery Index: /api/v1/catalog-index.json',
    '- Curated Starter Kits JSON: /api/v1/kits.json',
    '- Per-Ability JSON: /api/v1/abilities/{id}.json',
    '- Short Raw Doc: /s/{id}',
    '- Full Catalog Feed: /llms-full.txt',
    ...LLMS_SHARD_ENTRIES.map(
      (entry) => `- ${entry.plural} (${typeCounts.get(entry.type) ?? 0}): /llms-${entry.slug}.txt`
    ),
    '',
    `## Curated Starter Kits (${starterKits.length})`,
    ...starterKits.map(
      (kit) =>
        `- [${kit.name}](/kit?id=${kit.slug}) (${kit.items.length} abilities, \`npx skilltome sync --kit ${kit.slug}\`): ${kit.tagline}`
    ),
    '',
  ];

  if (items.length > compactThreshold) {
    const featured = items.filter((i) => i?.audit?.tier === 'featured').slice(0, 24);
    const sortedCats = Array.from(categoryCounts.entries()).sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
    );
    lines.push(
      `## Catalog Summary (${items.length} Verified Abilities — Compact Mode)`,
      `- Types: ${LLMS_SHARD_ENTRIES.map((e) => `${e.slug}=${typeCounts.get(e.type) ?? 0}`).join(', ')}`,
      `- Categories: ${sortedCats.map(([cat, count]) => `${cat}=${count}`).join(', ')}`,
      '- Browse full per-type feeds via the `/llms-*.txt` shard links above.',
      '',
      `## Featured Highlights (${featured.length})`,
      ...featured.map(
        (item) =>
          `- [${item.storefront.displayName}](/ability/${item.id}) (${item.type}, ${item.storefront.category}): ${item.storefront.tagline} ${resolveProvenanceTag(item)}`
      ),
      ''
    );
  } else {
    lines.push(
      `## Verified Abilities (${items.length})`,
      ...items.map(
        (item) =>
          `- [${item.storefront.displayName}](/ability/${item.id}) (${item.type}, ${item.storefront.category}): ${item.storefront.tagline} ${resolveProvenanceTag(item)}`
      ),
      ''
    );
  }

  return lines.join('\n');
}

/**
 * Renders one type-sharded feed (e.g. `/llms-skills.txt`, `/llms-mcps.txt`).
 */
export function renderTypeShardLlmsTxt(
  catalog: { version: string; generatedAt: string; items: any[] },
  shardSlug: string
): string {
  const entry = LLMS_SHARD_ENTRIES.find((e) => e.slug === shardSlug);
  if (!entry) {
    throw new Error(`Unknown llms shard slug: "${shardSlug}"`);
  }
  const items = (catalog.items ?? []).filter((item) => item.type === entry.type);
  const lines = [
    `# Skilltome — Verified ${entry.plural}`,
    '',
    `> Sharded agent-readable feed for verified \`${entry.type}\` abilities in Skilltome.`,
    '',
    `- Catalog Version: ${catalog.version}`,
    `- Generated At: ${catalog.generatedAt}`,
    `- Total ${entry.plural}: ${items.length}`,
    '- Compact Index: /llms.txt',
    '- Full Catalog Feed: /llms-full.txt',
    '',
  ];

  for (const item of items) {
    lines.push(...formatAbilityFullBlock(item));
  }

  return lines.join('\n');
}

/**
 * Renders the full `/llms-full.txt` feed with accurate `remote-mcp` links and archive extensions.
 */
export function renderFullLlmsTxt(catalog: {
  version: string;
  generatedAt: string;
  items: any[];
}): string {
  const items = Array.isArray(catalog?.items) ? catalog.items : [];
  const lines = [
    '# Skilltome — Full Verified AI Abilities Catalog',
    '',
    '> Complete agent-readable feed of all safety-verified, anti-slop curated Skilltome abilities (Skills, Plugins, MCP Servers, Agents, Experimental Teams, and Routines).',
    '',
    `- Catalog Version: ${catalog.version}`,
    `- Generated At: ${catalog.generatedAt}`,
    `- Total Verified Abilities: ${items.length}`,
    '- JSON Index: /api/v1/catalog.json',
    '- Compact Feed: /llms.txt',
    ...LLMS_SHARD_ENTRIES.map((e) => `- ${e.plural} Shard: /llms-${e.slug}.txt`),
    '',
  ];

  for (const item of items) {
    lines.push(...formatAbilityFullBlock(item));
  }

  return lines.join('\n');
}
