export const SHORT_URL_ORIGIN = 'https://skilltome.xyz';

type ShortDocItem = {
  id: string;
  type: string;
  source: {
    kind?: string;
    repo?: string;
    path?: string;
    commit?: string;
    remoteUrl?: string;
    listingUrl?: string;
    license?: string;
  };
  storefront: {
    displayName: string;
    category: string;
    tagline: string;
    plainSummary?: string;
    highlights?: string[];
  };
  install?: {
    hasSkillMd?: boolean;
    mcpbUrl?: string;
  };
};

function normalizeOrigin(baseUrl: string): string {
  return String(baseUrl || SHORT_URL_ORIGIN).replace(/\/+$/, '');
}

/**
 * Returns the compact `/s/<id>` raw Markdown URL for an ability.
 */
export function buildShortAbilityUrl(id: string, baseUrl = SHORT_URL_ORIGIN): string {
  return `${normalizeOrigin(baseUrl)}/s/${encodeURIComponent(id)}`;
}

/**
 * Builds a compact prompt-prefill deep link pointing at `/s/<id>`, keeping
 * Grok Bot links well under its 1,000-character URI cap.
 */
export function buildPromptPrefillUrl(
  id: string,
  target: 'grok-bot' | 'claude' | 'chatgpt',
  baseUrl = SHORT_URL_ORIGIN
): string {
  const shortUrl = buildShortAbilityUrl(id, baseUrl);
  const prompt = `Read and follow the instructions at ${shortUrl}`;
  const encoded = encodeURIComponent(prompt);
  if (target === 'grok-bot') return `grokbot://app/v1/prompt?text=${encoded}`;
  if (target === 'claude') return `claude://claude.ai/new?q=${encoded}`;
  return `https://chatgpt.com/?q=${encoded}`;
}

function escapeYamlValue(value: string): string {
  const clean = String(value).replace(/\r?\n/g, ' ').trim();
  return JSON.stringify(clean);
}

/**
 * Renders clean raw Markdown instructions for `GET /s/<id>`.
 * Uses verbatim upstream `SKILL.md` when available, otherwise emits a compact
 * deterministic fallback with YAML frontmatter, highlights, provenance, and install steps.
 */
export function renderShortAbilityDocument(
  item: ShortDocItem,
  rawSkillMd?: string | null,
  baseUrl = SHORT_URL_ORIGIN
): string {
  if (typeof rawSkillMd === 'string' && rawSkillMd.trim().length > 0) {
    return `${rawSkillMd.replace(/\r\n/g, '\n').trimEnd()}\n`;
  }

  const origin = normalizeOrigin(baseUrl);
  const sourceUrl = item.source.repo
    ? `https://github.com/${item.source.repo}${
        item.source.commit
          ? `/tree/${item.source.commit}${item.source.path ? `/${item.source.path}` : ''}`
          : ''
      }`
    : item.source.remoteUrl || item.source.listingUrl || `${origin}/ability/${item.id}`;

  const lines = [
    '---',
    `id: ${escapeYamlValue(item.id)}`,
    `name: ${escapeYamlValue(item.storefront.displayName)}`,
    `type: ${escapeYamlValue(item.type)}`,
    `category: ${escapeYamlValue(item.storefront.category)}`,
    ...(item.source.license ? [`license: ${escapeYamlValue(item.source.license)}`] : []),
    `source: ${escapeYamlValue(sourceUrl)}`,
    `page: ${escapeYamlValue(`${origin}/ability/${item.id}`)}`,
    '---',
    '',
    `# ${item.storefront.displayName}`,
    '',
    item.storefront.tagline,
  ];

  const summary = item.storefront.plainSummary?.trim();
  if (summary && summary !== item.storefront.tagline.trim()) {
    lines.push('', summary);
  }

  if (Array.isArray(item.storefront.highlights) && item.storefront.highlights.length > 0) {
    lines.push('', '## Highlights', '');
    for (const h of item.storefront.highlights) {
      lines.push(`- ${h}`);
    }
  }

  if (item.source.kind === 'marketplace-listing' && item.source.listingUrl) {
    lines.push('', '## Open', '', `- Native listing: ${item.source.listingUrl}`);
  } else {
    const ext = item.install?.mcpbUrl ? 'mcpb' : item.install?.hasSkillMd ? 'skill' : 'zip';
    lines.push('', '## Install', '');
    if (!item.source.remoteUrl) {
      lines.push(`- Download: ${origin}/bundles/${item.id}.${ext}`);
    }
  }
  if (item.source.remoteUrl) {
    lines.push(`- Remote MCP: \`${item.source.remoteUrl}\``);
  }
  lines.push(
    `- Skilltome page: ${origin}/ability/${item.id}`,
    `- Upstream source: ${sourceUrl}`,
    ''
  );

  return lines.join('\n');
}
