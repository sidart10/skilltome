import { STARTER_KITS, resolveStarterKit } from '@skilltome/schema';
import catalogData from '../data/catalog.json';
import { renderCompactLlmsTxt } from '../lib/llms-feeds';

export function GET() {
  const starterKits = STARTER_KITS.map((k) =>
    resolveStarterKit(k, catalogData, 'https://skilltome.xyz')
  );
  return new Response(renderCompactLlmsTxt(catalogData, starterKits), {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
