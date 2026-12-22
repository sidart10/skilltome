import catalogData from '../../../data/catalog.json';
import { resolveBuildTimeHasSkillMd } from '../../../lib/bundle-meta';
import { buildSlimCatalogIndex } from '../../../lib/catalog-index';

export function GET() {
  const slim = buildSlimCatalogIndex(catalogData, resolveBuildTimeHasSkillMd);
  return new Response(JSON.stringify(slim), {
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}
