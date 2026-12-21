import catalogData from '../data/catalog.json';

export function GET() {
  const lines = [
    '# Skilltome — Full Verified AI Abilities Catalog',
    '',
    '> Complete agent-readable feed of all safety-verified, anti-slop curated Skilltome abilities (Skills, Plugins, MCP Servers, and Subagents).',
    '',
    `- Catalog Version: ${catalogData.version}`,
    `- Generated At: ${catalogData.generatedAt}`,
    `- Total Verified Abilities: ${catalogData.items.length}`,
    '- JSON Index: /api/v1/catalog.json',
    '- Compact Feed: /llms.txt',
    '',
  ];

  for (const item of catalogData.items) {
    const upstreamUrl = `https://github.com/${item.source.repo}/tree/${item.source.commit}${item.source.path ? `/${item.source.path}` : ''}`;
    const compatSummary = Object.entries(item.audit.harnessCompat)
      .map(([harness, status]) => `${harness}=${status}`)
      .join(', ');

    lines.push(
      `## ${item.storefront.displayName} (\`${item.id}\`)`,
      `- Type: ${item.type} | Category: ${item.storefront.category} | Tier: ${item.audit.tier} | Craft Score: ${item.audit.craftScore}/100`,
      `- Summary: ${item.storefront.tagline}`,
      ...(item.storefront.plainSummary ? [`- Details: ${item.storefront.plainSummary}`] : []),
      `- Highlights: ${item.storefront.highlights.join(', ')}`,
      `- License: ${item.source.license}`,
      `- Upstream (pinned): ${upstreamUrl}`,
      `- Compatibility: ${compatSummary}`,
      `- Page: /ability/${item.id} | Detail JSON: /api/v1/abilities/${item.id}.json | Bundle: /bundles/${item.id}.skill`,
      ''
    );
  }

  return new Response(lines.join('\n'), {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
