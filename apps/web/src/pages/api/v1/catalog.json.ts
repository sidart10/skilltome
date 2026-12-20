import catalogData from '../../../data/catalog.json';

export function GET() {
  return new Response(JSON.stringify(catalogData, null, 2), {
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}
