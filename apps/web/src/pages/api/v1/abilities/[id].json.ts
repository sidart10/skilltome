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
  const payload = {
    version: catalogData.version,
    generatedAt: catalogData.generatedAt,
    ability: item,
    securityReport: reports[item.id] ?? null,
    downloads: {
      skill: `/bundles/${item.id}.skill`,
      zip: `/bundles/${item.id}.zip`,
    },
    links: {
      self: `/api/v1/abilities/${item.id}.json`,
      catalog: '/api/v1/catalog.json',
      page: `/ability/${item.id}`,
      upstream: `https://github.com/${item.source.repo}/tree/${item.source.commit}${item.source.path ? `/${item.source.path}` : ''}`,
    },
  };

  return new Response(JSON.stringify(payload, null, 2) + '\n', {
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}
