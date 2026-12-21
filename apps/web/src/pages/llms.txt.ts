import { STARTER_KITS, resolveStarterKit } from '@skilltome/schema';
import catalogData from '../data/catalog.json';

export function GET() {
  const starterKits = STARTER_KITS.map((k) =>
    resolveStarterKit(k, catalogData, 'https://skilltome.xyz')
  );
  const lines = [
    '# Skilltome — Verified AI Abilities Catalog',
    '',
    '> Curated, safety-checked skills, plugins, MCP servers, subagents, and experimental agent teams for Claude, ChatGPT, Antigravity, Codex, and Grokbot.',
    '',
    '## Catalog API & Agent Feeds',
    '- JSON Index: /api/v1/catalog.json',
    '- Curated Starter Kits JSON: /api/v1/kits.json',
    '- Per-Ability JSON: /api/v1/abilities/{id}.json',
    '- Full Catalog Feed: /llms-full.txt',
    '',
    `## Curated Starter Kits (${starterKits.length})`,
    ...starterKits.map(
      (kit) =>
        `- [${kit.name}](/kit?id=${kit.slug}) (${kit.items.length} abilities, \`npx skilltome sync --kit ${kit.slug}\`): ${kit.tagline}`
    ),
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
