import catalogData from '../../../data/catalog.json';

export function GET() {
  return new Response(JSON.stringify(catalogData), {
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}
