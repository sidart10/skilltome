import { STARTER_KITS, resolveStarterKit } from '@skilltome/schema';
import catalogData from '../../../data/catalog.json';

export function GET() {
  const kits = STARTER_KITS.map((kitDef) =>
    resolveStarterKit(kitDef, catalogData, 'https://skilltome.xyz')
  );
  return new Response(
    JSON.stringify({ version: '1.0', kits }, null, 2) + '\n',
    {
      headers: {
        'content-type': 'application/json; charset=utf-8',
      },
    }
  );
}
