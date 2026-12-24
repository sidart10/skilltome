import catalogData from '../data/catalog.json';

/** Personal, shared-link, redirect, and error pages that should not appear in search results. */
const EXCLUDED = new Set(['404', 'account', 'grokbot', 'kit']);

const pageSlugs = Object.keys(import.meta.glob('./*.astro'))
  .map((file) => file.slice(2, -'.astro'.length))
  .filter((slug) => !EXCLUDED.has(slug));

export function GET({ site }: { site: URL }) {
  const paths = [
    ...pageSlugs.map((slug) => (slug === 'index' ? '/' : `/${slug}/`)),
    ...catalogData.items.map((item) => `/ability/${item.id}/`),
  ];
  const urls = paths.map((path) => `  <url><loc>${new URL(path, site)}</loc></url>`).join('\n');
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
    { headers: { 'content-type': 'application/xml; charset=utf-8' } }
  );
}
