import catalogData from '../../../../data/catalog.json';
import { loadSecurityReportById } from '../../../../lib/security-reports';

export function getStaticPaths() {
  return catalogData.items.map((item) => ({
    params: { id: item.id },
    props: { item },
  }));
}

export function GET({ props }: { props: { item: (typeof catalogData.items)[number] } }) {
  const { item } = props;
  const securityReport = loadSecurityReportById(item.id);
  const install = (item as { install?: { hasSkillMd?: boolean; mcpbUrl?: string } }).install;
  const source = item.source as {
    kind?: string;
    repo?: string;
    commit?: string;
    path?: string;
    remoteUrl?: string;
    listingUrl?: string;
  };
  const isHosted = source.kind === 'remote-mcp' || source.kind === 'marketplace-listing';
  const hasSkillMd = !isHosted && item.type !== 'mcp' && install?.hasSkillMd !== false;
  const payload = {
    version: catalogData.version,
    generatedAt: catalogData.generatedAt,
    ability: item,
    securityReport,
    downloads: {
      skill: hasSkillMd ? `/bundles/${item.id}.skill` : null,
      zip: !isHosted && !hasSkillMd ? `/bundles/${item.id}.zip` : null,
      ...(!isHosted && install?.mcpbUrl ? { mcpb: `/bundles/${item.id}.mcpb` } : {}),
    },
    links: {
      self: `/api/v1/abilities/${item.id}.json`,
      catalog: '/api/v1/catalog.json',
      page: `/ability/${item.id}`,
      short: `/s/${item.id}`,
      upstream: source.repo
        ? `https://github.com/${source.repo}/tree/${source.commit}${source.path ? `/${source.path}` : ''}`
        : (source.remoteUrl ?? source.listingUrl ?? `/ability/${item.id}`),
    },
  };

  return new Response(JSON.stringify(payload, null, 2) + '\n', {
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}
