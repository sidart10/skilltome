import catalogData from '../data/catalog.json';

export function GET() {
  const lines = [
    '# Forma — Verified AI Abilities Catalog',
    '',
    '> Curated, safety-checked skills, plugins, MCP servers, and subagents for Claude, ChatGPT, Cursor, Gemini, and Codex.',
    '',
    '## Catalog API',
    '- JSON Index: /api/v1/catalog.json',
    '',
    '## Verified Abilities',
    ...catalogData.items.map(
      (item) =>
        `- [${item.storefront.displayName}](/ability/${item.id}): ${item.storefront.tagline} (${item.source.license})`
    ),
    '',
  ];

  return new Response(lines.join('\n'), {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
