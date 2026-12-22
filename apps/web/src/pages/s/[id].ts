import catalogData from '../../data/catalog.json';
import { renderShortAbilityDocument } from '../../lib/short-doc';

const rawShortDocs = import.meta.glob('../../data/short-docs/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const shortDocsById = new Map<string, string>();
for (const [filePath, content] of Object.entries(rawShortDocs)) {
  const fileName = filePath.split('/').pop() ?? '';
  if (fileName.endsWith('.md')) {
    shortDocsById.set(fileName.slice(0, -3), content);
  }
}

export function getStaticPaths() {
  return catalogData.items.map((item) => ({
    params: { id: item.id },
    props: { item },
  }));
}

export function GET({ props }: { props: { item: (typeof catalogData.items)[number] } }) {
  const { item } = props;
  const rawSkillMd = shortDocsById.get(item.id) ?? null;
  const body = renderShortAbilityDocument(item, rawSkillMd);

  return new Response(body, {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
