import catalogData from '../data/catalog.json';
import { LLMS_SHARD_ENTRIES, renderTypeShardLlmsTxt } from '../lib/llms-feeds';

export function getStaticPaths() {
  return LLMS_SHARD_ENTRIES.map((entry) => ({
    params: { shard: entry.slug },
    props: { shard: entry.slug },
  }));
}

export function GET({ props }: { props: { shard: string } }) {
  return new Response(renderTypeShardLlmsTxt(catalogData, props.shard), {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
