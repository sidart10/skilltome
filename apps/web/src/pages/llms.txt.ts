import catalogData from '../data/catalog.json';

export function GET() {
  const lines = [
    '# Skilltome — Verified AI Abilities Catalog',
    '',
    '> Curated, safety-checked skills, plugins, MCP servers, and subagents for Claude, ChatGPT, Cursor, Gemini, and Codex.',
    '',
    '## Catalog API & Agent Feeds',
    '- JSON Index: /api/v1/catalog.json',
    '- Per-Ability JSON: /api/v1/abilities/{id}.json',
    '- Full Catalog Feed: /llms-full.txt',
    '',
    `## Verified Abilities (${catalogData.items.length})`,
    ...catalogData.items.map(
      (item) =>
        `- [${item.storefront.displayName}](/ability/${item.id}) (${item.type}, ${item.storefront.category}): ${item.storefront.tagline} [${item.source.license}]`
    ),
    '',
  ];

  return new Response(lines.join('\n'), {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
