import catalogData from '../data/catalog.json';
import { renderFullLlmsTxt } from '../lib/llms-feeds';

export function GET() {
  return new Response(renderFullLlmsTxt(catalogData), {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
