import type { CatalogItem } from './install-actions';

export const SSR_INITIAL_CARD_COUNT = 18;

export interface SlimCatalogIndex {
  version: string;
  generatedAt: string;
  totalCount: number;
  items: CatalogItem[];
}

/**
 * Projects a compiled catalog record to only the slim fields needed for gallery
 * rendering, filtering, search, and 1-click install actions (drops verbose `plainSummary`
 * and internal audit blobs).
 */
export function projectSlimCatalogItem(
  raw: any,
  resolveHasSkillMd: (item: any) => boolean
): CatalogItem {
  const source: CatalogItem['source'] = {
    ...(raw.source?.kind ? { kind: raw.source.kind } : {}),
    ...(raw.source?.repo ? { repo: raw.source.repo } : {}),
    ...(raw.source?.path !== undefined ? { path: raw.source.path } : {}),
    ...(raw.source?.commit ? { commit: raw.source.commit } : {}),
    ...(raw.source?.remoteUrl ? { remoteUrl: raw.source.remoteUrl } : {}),
    ...(raw.source?.listingUrl ? { listingUrl: raw.source.listingUrl } : {}),
    ...(raw.source?.marketplace ? { marketplace: raw.source.marketplace } : {}),
    ...(raw.source?.vendor ? { vendor: raw.source.vendor } : {}),
    ...(raw.source?.license ? { license: raw.source.license } : {}),
  };

  return {
    id: raw.id,
    type: raw.type,
    ...(raw.addedAt ? { addedAt: raw.addedAt } : {}),
    source,
    install: {
      ...(raw.install ?? {}),
      hasSkillMd: resolveHasSkillMd(raw),
    },
    storefront: {
      displayName: raw.storefront.displayName,
      category: raw.storefront.category,
      ...(raw.storefront.tags ? { tags: raw.storefront.tags } : {}),
      ...(raw.storefront.experimental ? { experimental: raw.storefront.experimental } : {}),
      tagline: raw.storefront.tagline,
      highlights: Array.isArray(raw.storefront?.highlights) ? raw.storefront.highlights : [],
      artifactSeed: raw.storefront.artifactSeed,
    },
    audit: {
      tier: raw.audit.tier,
      craftScore: raw.audit.craftScore,
      securityVerdict: raw.audit.securityVerdict,
      ...(raw.audit.harnessCompat ? { harnessCompat: raw.audit.harnessCompat } : {}),
    },
  };
}

/**
 * Builds the minified `/api/v1/catalog-index.json` payload fetched once by the gallery.
 */
export function buildSlimCatalogIndex(
  catalog: { version: string; generatedAt: string; items: any[] },
  resolveHasSkillMd: (item: any) => boolean
): SlimCatalogIndex {
  const items = (catalog.items ?? []).map((raw) =>
    projectSlimCatalogItem(raw, resolveHasSkillMd)
  );
  return {
    version: catalog.version,
    generatedAt: catalog.generatedAt,
    totalCount: items.length,
    items,
  };
}

/**
 * Ranks items for Grokbot hub SSR preview so the top 18 cards match initial client sort.
 */
export function grokCompatRank(item: CatalogItem): number {
  const compat = item.audit.harnessCompat ?? {};
  const cloud = compat['grok-bot'];
  const cli = compat['grok-build'];
  const legacy = compat['grokbot'];
  if (cloud === 'native' || cli === 'native' || legacy === 'native') return 2;
  if (cloud === 'adapted' || cli === 'adapted' || legacy === 'adapted') return 1;
  return 0;
}
