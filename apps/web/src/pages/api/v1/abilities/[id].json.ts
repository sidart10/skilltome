import catalogData from '../../../../data/catalog.json';
import securityData from '../../../../data/security-reports.json';

export function getStaticPaths() {
  return catalogData.items.map((item) => ({
    params: { id: item.id },
    props: { item },
  }));
}

export function GET({ props }: { props: { item: (typeof catalogData.items)[number] } }) {
  const { item } = props;
  const reports = (securityData?.reports ?? {}) as Record<string, unknown>;
  const install = (item as { install?: { hasSkillMd?: boolean; mcpbUrl?: string } }).install;
  const hasSkillMd = item.type !== 'mcp' && install?.hasSkillMd !== false;
  const payload = {
    version: catalogData.version,
    generatedAt: catalogData.generatedAt,
    ability: item,
    securityReport: reports[item.id] ?? null,
    downloads: {
      skill: hasSkillMd ? `/bundles/${item.id}.skill` : null,
      zip: hasSkillMd ? null : `/bundles/${item.id}.zip`,
      ...(install?.mcpbUrl ? { mcpb: `/bundles/${item.id}.mcpb` } : {}),
    },
    links: {
      self: `/api/v1/abilities/${item.id}.json`,
      catalog: '/api/v1/catalog.json',
      page: `/ability/${item.id}`,
      short: `/s/${item.id}`,
      upstream: item.source.repo
        ? `https://github.com/${item.source.repo}/tree/${item.source.commit}${item.source.path ? `/${item.source.path}` : ''}`
        : ((item.source as { remoteUrl?: string }).remoteUrl ?? `/ability/${item.id}`),
    },
  };

  return new Response(JSON.stringify(payload, null, 2) + '\n', {
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}
