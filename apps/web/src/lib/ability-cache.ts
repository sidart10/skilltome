import type { SecurityReport } from '../components/SecurityScanPanel';
import type { CatalogItem } from './install-actions';

export interface CachedAbilityDetail {
  ability: CatalogItem | null;
  securityReport: SecurityReport | null;
}

const detailCache = new Map<string, CachedAbilityDetail>();
const inflight = new Map<string, Promise<CachedAbilityDetail | null>>();

export function getCachedAbilityDetail(id: string): CachedAbilityDetail | null {
  return detailCache.get(id) ?? null;
}

export function prefetchAbilityDetail(id: string): Promise<CachedAbilityDetail | null> {
  if (!id) return Promise.resolve(null);
  const cached = detailCache.get(id);
  if (cached) return Promise.resolve(cached);
  const pending = inflight.get(id);
  if (pending) return pending;

  const promise = fetch(`/api/v1/abilities/${encodeURIComponent(id)}.json`)
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      if (!data) return null;
      const entry: CachedAbilityDetail = {
        ability: (data.ability as CatalogItem | undefined) ?? null,
        securityReport: (data.securityReport as SecurityReport | undefined) ?? null,
      };
      detailCache.set(id, entry);
      return entry;
    })
    .catch(() => null)
    .finally(() => {
      inflight.delete(id);
    });

  inflight.set(id, promise);
  return promise;
}
