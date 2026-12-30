import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { searchAbilities } from '@skilltome/schema/search';
import { type KitItemStatus } from '../lib/api';
import {
  EXTRA_AI_APPS,
  appDisplayLabel,
  appToQueryParam,
  creatorKey,
  creatorLabelFromRepo,
  getAppCompatState,
  getPrimaryAction,
  isMarketplaceListing,
  isRemoteMcp,
  isSafeActionHref,
  parseAppQueryParam,
  remoteHostBadgeLabel,
  typeShortLabel,
  type AiApp,
  type CatalogItem,
  type CatalogItemType,
} from '../lib/install-actions';
import { useKitSync } from '../hooks/useKitSync';
import { shareLink } from '../lib/share';
import AbilityCard from './AbilityCard';
import AbilityModal from './AbilityModal';
import ActionToast, { type ToastNotice } from './ActionToast';
import { ArtifactIcon, stageGlowVar } from './ArtifactIcon';
import GlassDropdown from './GlassDropdown';
import { AI_APPS, InstallPopover } from './InstallPopover';
import { KitLifecycleBadge } from './KitLifecycleBadge';
import { PlatformLogo } from './PlatformLogo';

export type { CatalogItem };

const TELEMETRY_BASE = 'https://mcp.skilltome.xyz/api/v1/telemetry';

function recordAnonymousEvent(abilityId: string, eventType: string, platform: string) {
  try {
    if (typeof navigator !== 'undefined' && navigator.doNotTrack === '1') return;
    fetch(`${TELEMETRY_BASE}/event`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ abilityId, eventType, platform: platform.toLowerCase() }),
      keepalive: true,
    }).catch(() => {});
  } catch {}
}

const CATEGORY_LABELS: Record<string, string> = {
  all: 'All Categories',
  product: 'Product & Strategy',
  'video-film': 'Video & Film',
  'audio-voice': 'Audio & Voice',
  design: 'Design & UI',
  engineering: 'Engineering',
  research: 'Research & Docs',
  writing: 'Writing & Notes',
  'cloud-data': 'Cloud & Data',
  automation: 'Web & Automation',
  security: 'Security',
  work: 'Work',
  everyday: 'Everyday & Personal',
  '3d-printing': '3D Printing & Maker',
  'agent-teams': 'Agent Teams',
};

function formatCategoryLabel(slug: string): string {
  if (CATEGORY_LABELS[slug]) return CATEGORY_LABELS[slug];
  return slug
    .split('-')
    .map((w) => (w.length ? w[0].toUpperCase() + w.slice(1) : ''))
    .join(' ');
}

const TYPE_TAB_DEFS: Array<{ id: 'all' | CatalogItemType; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'skill', label: 'Skills' },
  { id: 'agent', label: 'Agents' },
  { id: 'plugin', label: 'Plugins' },
  { id: 'mcp', label: 'Connectors (MCP)' },
  { id: 'routine', label: 'Routines' },
  { id: 'team', label: 'Teams' },
];

const SORT_OPTIONS = [
  { id: 'curated', label: 'Curated' },
  { id: 'new-rising', label: 'New & Rising' },
  { id: 'trending', label: 'Trending' },
  { id: 'az', label: 'A–Z' },
  { id: 'portable', label: 'Most platforms' },
] as const;

const PAGE_SIZE = 18;
const MIN_POPULARITY_DISPLAY = 10;
const BULK_KIT_MIN = 2;
const BULK_KIT_MAX = 25;
const SEARCH_DEBOUNCE_MS = 150;

const OFFICIAL_CREATORS = new Set([
  'anthropics',
  'openai',
  'cloudflare',
  'vercel-labs',
  'modelcontextprotocol',
  'google-labs-code',
  'google',
  'microsoft',
  'github',
  'supabase-community',
  'supabase',
  'huggingface',
  'neondatabase',
  'upstash',
  'firecrawl',
  'makenotion',
  'stripe',
  'aimlapi',
  'obra',
  'xai-org',
  'sidart10',
  'getsentry',
  'mongodb',
  'axiomhq',
  'tavily-ai',
  'railwayapp',
  'datadog-labs',
  'googlechrome',
  'chromedevtools',
  'expo',
]);

function isOfficialCreator(repo?: string): boolean {
  if (!repo) return false;
  return OFFICIAL_CREATORS.has(creatorKey(repo));
}

function portabilityScore(item: CatalogItem): number {
  const compat = item.audit.harnessCompat;
  if (!compat) return 0;
  return Object.values(compat).reduce(
    (sum, v) => sum + (v === 'native' ? 2 : v === 'adapted' ? 1 : 0),
    0
  );
}

function directLaunchRank(item: CatalogItem, app: AiApp): number {
  const action = getPrimaryAction(item, app);
  const hasDirect =
    (action.kind === 'external-link' || action.kind === 'deeplink' || action.kind === 'download') &&
    Boolean(action.href && isSafeActionHref(action.href));
  return hasDirect ? 0 : 1;
}

function useScrollFade(itemCount: number) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      if (el.scrollWidth - el.clientWidth - el.scrollLeft > 2) {
        el.dataset.scrollRight = 'true';
      } else {
        delete el.dataset.scrollRight;
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    for (const item of el.children) observer.observe(item);
    el.addEventListener('scroll', update);
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', update);
    };
  }, [itemCount]);
  return ref;
}

export default function SkilltomeGallery({
  items: itemsProp,
  initialItems,
  totalCount,
  indexUrl,
}: {
  items?: CatalogItem[];
  initialItems?: CatalogItem[];
  totalCount?: number;
  indexUrl?: string;
}) {
  const [catalogItems, setCatalogItems] = useState<CatalogItem[]>(
    () => itemsProp ?? initialItems ?? []
  );
  const [catalogLoaded, setCatalogLoaded] = useState<boolean>(
    () => Boolean(itemsProp || !indexUrl)
  );
  const [indexFailed, setIndexFailed] = useState(false);
  const items = catalogItems;

  const [selectedApp, setSelectedAppState] = useState<AiApp>('Claude');
  const [appParamSynced, setAppParamSynced] = useState(false);
  const [selectedType, setSelectedType] = useState<'all' | CatalogItemType>('all');
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [selectedCreators, setSelectedCreators] = useState<string[]>([]);
  const [viewMode, setViewMode] = useState<'gallery' | 'trending'>('gallery');
  const [sortBy, setSortBy] = useState<string>('curated');
  const [moreAppsOpen, setMoreAppsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_SIZE);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [kitOpen, setKitOpen] = useState(false);
  const [kitInstallOpen, setKitInstallOpen] = useState(false);
  const [copiedNotice, setCopiedNotice] = useState<string>('');
  const [toastNotice, setToastNotice] = useState<ToastNotice | null>(null);
  const [trendingMap, setTrendingMap] = useState<Record<string, number>>({});

  const moreAppsWrapRef = useRef<HTMLDivElement>(null);
  const kitModalSheetRef = useRef<HTMLElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const flashCopyTimerRef = useRef<number | null>(null);

  const notify = useCallback((message: string, sub?: string, uri?: string) => {
    setToastNotice({ message, sub, uri });
  }, []);
  const handleDismissToast = useCallback(() => setToastNotice(null), []);
  const handleCloseModal = useCallback(() => setSelectedId(null), []);
  const handleDownloadEvent = useCallback(
    (id: string) => recordAnonymousEvent(id, 'download', selectedApp),
    [selectedApp]
  );
  const handleRecordKitAdd = useCallback(
    (id: string) => recordAnonymousEvent(id, 'kit_add', selectedApp),
    [selectedApp]
  );

  const {
    kitIds,
    sharedPreviewIds,
    setSharedPreviewIds,
    lastBulkAdded,
    authUser,
    cloudKit,
    swappingId,
    toggleInKit,
    swapKitItem,
    mergeSharedPreview,
    bulkAddIds,
    undoBulkAdd,
  } = useKitSync({
    items,
    catalogLoaded,
    indexFailed,
    onNotify: notify,
    onRecordKitAdd: handleRecordKitAdd,
  });

  const handleSelectApp = useCallback((app: AiApp) => {
    setSelectedAppState(app);
    setMoreAppsOpen(false);
    try {
      const url = new URL(window.location.href);
      if (app === 'Claude') url.searchParams.delete('app');
      else url.searchParams.set('app', appToQueryParam(app));
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    } catch {}
  }, []);

  const handleOpenModal = useCallback(
    (item: CatalogItem) => {
      setSelectedId(item.id);
      recordAnonymousEvent(item.id, 'view', selectedApp);
    },
    [selectedApp]
  );

  // Read ?app= query param on mount and listen to header My Kit toggle event
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const fromUrl = parseAppQueryParam(params.get('app'));
      if (fromUrl) setSelectedAppState(fromUrl);
    } catch {}
    setAppParamSynced(true);

    const onToggleKitTray = () => setKitOpen((v) => !v);
    window.addEventListener('skilltome-toggle-kit-tray', onToggleKitTray);
    return () => window.removeEventListener('skilltome-toggle-kit-tray', onToggleKitTray);
  }, []);

  // Open kit tray automatically when a #kit= shared preview link is detected
  useEffect(() => {
    if (sharedPreviewIds.length > 0) setKitOpen(true);
  }, [sharedPreviewIds.length]);

  // Debounce gallery search
  useEffect(() => {
    if (query.trim() === '') {
      setDebouncedQuery('');
      return;
    }
    const id = window.setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [query]);

  // Close More apps dropdown on outside click or Escape
  useEffect(() => {
    if (!moreAppsOpen) return;
    function onPointerDown(e: MouseEvent) {
      if (moreAppsWrapRef.current && !moreAppsWrapRef.current.contains(e.target as Node)) {
        setMoreAppsOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setMoreAppsOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [moreAppsOpen]);

  // Load live anonymous D1 trending counts
  useEffect(() => {
    fetch(`${TELEMETRY_BASE}/trending?days=30&limit=50`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data || !Array.isArray(data.items)) return;
        const map: Record<string, number> = {};
        for (const row of data.items) {
          if (row?.abilityId && typeof row.count === 'number') {
            map[row.abilityId] = row.count;
          }
        }
        setTrendingMap(map);
      })
      .catch(() => {});
  }, []);

  // Fetch slim catalog-index.json once on mount when decoupled from index.html
  useEffect(() => {
    if (itemsProp) {
      setCatalogItems(itemsProp);
      setCatalogLoaded(true);
      setIndexFailed(false);
      return;
    }
    if (!indexUrl) {
      setCatalogLoaded(true);
      setIndexFailed(false);
      return;
    }
    let cancelled = false;
    fetch(indexUrl)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (data && Array.isArray(data.items)) {
          setCatalogItems(data.items as CatalogItem[]);
          setCatalogLoaded(true);
          setIndexFailed(false);
        } else {
          setIndexFailed(true);
        }
      })
      .catch(() => {
        if (!cancelled) setIndexFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [itemsProp, indexUrl]);

  // Clear pre-hydration ?app= fade right after syncing ?app= so loading UI is visible during fetch
  useEffect(() => {
    if (appParamSynced || catalogLoaded || indexFailed) {
      try {
        document.documentElement.removeAttribute('data-pending-app');
      } catch {}
    }
  }, [appParamSynced, catalogLoaded, indexFailed]);

  // Reset pagination whenever filters/search/sort/app change
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [selectedApp, selectedType, selectedCategories, selectedCreators, sortBy, debouncedQuery]);

  // Clean timers on unmount
  useEffect(() => {
    return () => {
      if (flashCopyTimerRef.current !== null) {
        window.clearTimeout(flashCopyTimerRef.current);
      }
    };
  }, []);

  // Manage Kit install modal Escape, scroll lock, and focus trap
  useEffect(() => {
    if (!kitInstallOpen) return;
    lastFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const targetRef = kitModalSheetRef.current;
    targetRef?.focus();

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setKitInstallOpen(false);
        return;
      }
      if (e.key === 'Tab' && targetRef) {
        const focusable = targetRef.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (
          e.shiftKey &&
          (document.activeElement === first || document.activeElement === targetRef)
        ) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
      lastFocusedRef.current?.focus();
    };
  }, [kitInstallOpen]);

  const indexOrderMap = useMemo(() => {
    const map = new Map<string, number>();
    items.forEach((item, idx) => map.set(item.id, idx));
    return map;
  }, [items]);

  // Filter catalog strictly to items compatible (`native` | `adapted`) with selectedApp
  const appCompatibleItems = useMemo(() => {
    return items.filter((item) => getAppCompatState(item, selectedApp) !== 'unsupported');
  }, [items, selectedApp]);

  // Dynamic Type Tabs — hide types with 0 compatible items for selectedApp
  const availableTypeTabs = useMemo(() => {
    const counts: Record<string, number> = { all: appCompatibleItems.length };
    for (const item of appCompatibleItems) {
      counts[item.type] = (counts[item.type] ?? 0) + 1;
    }
    return TYPE_TAB_DEFS.filter((tab) => tab.id === 'all' || (counts[tab.id] ?? 0) > 0).map(
      (tab) => {
        const label =
          selectedApp === 'Grokbot' && tab.id === 'agent' ? 'Bots & Agents' : tab.label;
        return {
          ...tab,
          label,
          count: counts[tab.id] ?? 0,
        };
      }
    );
  }, [appCompatibleItems, selectedApp]);

  const appsTrackRef = useScrollFade(AI_APPS.length);
  const typeTabsRef = useScrollFade(availableTypeTabs.length);

  // Reset selectedType to 'all' if switching apps leaves current type empty
  useEffect(() => {
    if (selectedType === 'all') return;
    if (!catalogLoaded) return;
    const stillValid = availableTypeTabs.some((t) => t.id === selectedType);
    if (!stillValid) setSelectedType('all');
  }, [availableTypeTabs, selectedType, catalogLoaded]);

  const dynamicCategories = useMemo(() => {
    const totals = new Map<string, number>();
    for (const item of appCompatibleItems) {
      const cat = item.storefront.category;
      totals.set(cat, (totals.get(cat) ?? 0) + 1);
    }
    return Array.from(totals.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([id]) => ({ id, label: formatCategoryLabel(id) }));
  }, [appCompatibleItems]);

  const dynamicCreators = useMemo(() => {
    const map = new Map<string, { id: string; label: string; official: boolean; total: number }>();
    for (const item of appCompatibleItems) {
      const id = creatorKey(item.source.repo);
      const existing = map.get(id);
      if (existing) {
        existing.total += 1;
      } else {
        map.set(id, {
          id,
          label: creatorLabelFromRepo(item.source.repo),
          official: isOfficialCreator(item.source.repo),
          total: 1,
        });
      }
    }
    return Array.from(map.values()).sort(
      (a, b) =>
        Number(b.official) - Number(a.official) ||
        b.total - a.total ||
        a.label.localeCompare(b.label)
    );
  }, [appCompatibleItems]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const item of appCompatibleItems) {
      if (selectedType !== 'all' && item.type !== selectedType) continue;
      if (
        selectedCreators.length > 0 &&
        !selectedCreators.includes(creatorKey(item.source.repo))
      ) {
        continue;
      }
      counts[item.storefront.category] = (counts[item.storefront.category] ?? 0) + 1;
    }
    return counts;
  }, [appCompatibleItems, selectedType, selectedCreators]);

  const creatorCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const item of appCompatibleItems) {
      if (selectedType !== 'all' && item.type !== selectedType) continue;
      if (selectedCategories.length > 0 && !selectedCategories.includes(item.storefront.category)) {
        continue;
      }
      const key = creatorKey(item.source.repo);
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }, [appCompatibleItems, selectedType, selectedCategories]);

  const filteredItems = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase();
    const candidates = appCompatibleItems.filter((item) => {
      if (selectedType !== 'all' && item.type !== selectedType) return false;
      if (selectedCategories.length > 0 && !selectedCategories.includes(item.storefront.category)) {
        return false;
      }
      if (
        selectedCreators.length > 0 &&
        !selectedCreators.includes(creatorKey(item.source.repo))
      ) {
        return false;
      }
      return true;
    });
    const list = searchAbilities(candidates, q, {
      getExtraText: (item) =>
        [typeShortLabel(item.type), creatorLabelFromRepo(item.source.repo), remoteHostBadgeLabel(item) ?? ''].join(' '),
    });

    const nativeFirst = (a: CatalogItem, b: CatalogItem) => {
      const aRank = getAppCompatState(a, selectedApp) === 'native' ? 0 : 1;
      const bRank = getAppCompatState(b, selectedApp) === 'native' ? 0 : 1;
      return aRank - bRank;
    };

    if (sortBy === 'new-rising') {
      return [...list].sort((a, b) => {
        const nf = nativeFirst(a, b);
        if (nf !== 0) return nf;
        const aTime = a.addedAt ? Date.parse(a.addedAt) || 0 : 0;
        const bTime = b.addedAt ? Date.parse(b.addedAt) || 0 : 0;
        if (bTime !== aTime) return bTime - aTime;
        const aRise = (trendingMap[a.id] ?? 0) * 10 + a.audit.craftScore;
        const bRise = (trendingMap[b.id] ?? 0) * 10 + b.audit.craftScore;
        if (bRise !== aRise) return bRise - aRise;
        return (indexOrderMap.get(b.id) ?? 0) - (indexOrderMap.get(a.id) ?? 0);
      });
    }
    if (sortBy === 'trending') {
      return [...list].sort(
        (a, b) =>
          nativeFirst(a, b) ||
          (trendingMap[b.id] ?? 0) - (trendingMap[a.id] ?? 0) ||
          b.audit.craftScore - a.audit.craftScore
      );
    }
    if (sortBy === 'az') {
      return [...list].sort(
        (a, b) =>
          nativeFirst(a, b) ||
          a.storefront.displayName.localeCompare(b.storefront.displayName)
      );
    }
    if (sortBy === 'portable') {
      return [...list].sort(
        (a, b) =>
          nativeFirst(a, b) ||
          portabilityScore(b) - portabilityScore(a) ||
          b.audit.craftScore - a.audit.craftScore
      );
    }
    if (q) return list;
    return [...list].sort(
      (a, b) =>
        nativeFirst(a, b) ||
        directLaunchRank(a, selectedApp) - directLaunchRank(b, selectedApp)
    );
  }, [
    appCompatibleItems,
    selectedApp,
    selectedType,
    selectedCategories,
    selectedCreators,
    sortBy,
    debouncedQuery,
    trendingMap,
    indexOrderMap,
  ]);

  const visibleItems = useMemo(
    () => filteredItems.slice(0, visibleCount),
    [filteredItems, visibleCount]
  );

  const leaderboardItems = useMemo(
    () =>
      [...filteredItems]
        .sort(
          (a, b) =>
            (trendingMap[b.id] ?? 0) - (trendingMap[a.id] ?? 0) ||
            b.audit.craftScore - a.audit.craftScore
        )
        .slice(0, 15),
    [filteredItems, trendingMap]
  );

  const unaddedFilteredIds = useMemo(
    () =>
      filteredItems
        .filter((i) => !isMarketplaceListing(i) && !kitIds.includes(i.id))
        .map((i) => i.id),
    [filteredItems, kitIds]
  );

  const activeItem = useMemo(
    () => (selectedId ? items.find((i) => i.id === selectedId) ?? null : null),
    [items, selectedId]
  );

  const kitStatusMap = useMemo(() => {
    const map = new Map<string, KitItemStatus>();
    for (const st of cloudKit?.itemStatuses ?? []) {
      map.set(st.id, st);
    }
    return map;
  }, [cloudKit]);

  const kitItems = useMemo(() => {
    const byId = new Map(items.map((i) => [i.id, i]));
    return kitIds.map((id) => byId.get(id)).filter(Boolean) as CatalogItem[];
  }, [kitIds, items]);

  const installableKitItems = useMemo(
    () =>
      kitItems.filter((item) => {
        const st = kitStatusMap.get(item.id)?.status;
        return st !== 'quarantined' && st !== 'tombstoned' && st !== 'removed';
      }),
    [kitItems, kitStatusMap]
  );

  const nonActiveKitEntries = useMemo(() => {
    return kitIds
      .map((id) => kitStatusMap.get(id))
      .filter((st): st is KitItemStatus => Boolean(st && st.status !== 'active'));
  }, [kitIds, kitStatusMap]);

  const hasActiveFilters =
    selectedType !== 'all' ||
    selectedCategories.length > 0 ||
    selectedCreators.length > 0 ||
    query.trim() !== '';

  const isExtraAppActive = (EXTRA_AI_APPS as readonly string[]).includes(selectedApp);
  const isLoadingSelectedApp = !catalogLoaded && !indexFailed && selectedApp !== 'Claude';
  const displayTotalCount = catalogLoaded
    ? filteredItems.length
    : selectedApp === 'Claude' && !hasActiveFilters
      ? (totalCount ?? filteredItems.length)
      : filteredItems.length;

  function resetFilters() {
    setSelectedType('all');
    setSelectedCategories([]);
    setSelectedCreators([]);
    setSortBy('curated');
    setQuery('');
    setDebouncedQuery('');
  }

  async function flashCopy(text: string, label: string) {
    try {
      if (!navigator.clipboard?.writeText) return;
      await navigator.clipboard.writeText(text);
      setCopiedNotice(label);
      if (flashCopyTimerRef.current !== null) window.clearTimeout(flashCopyTimerRef.current);
      flashCopyTimerRef.current = window.setTimeout(() => setCopiedNotice(''), 2000);
    } catch {}
  }

  async function shareKitLink() {
    const url =
      cloudKit?.isPublic && cloudKit.shareUrl
        ? cloudKit.shareUrl
        : (() => {
            const next = new URL(window.location.href);
            next.hash = kitIds.length ? `kit=${kitIds.join(',')}` : '';
            return next.toString();
          })();
    const result = await shareLink({
      title: 'My Skilltome Kit',
      text: `A curated stack of ${kitIds.length} verified AI ${kitIds.length === 1 ? 'ability' : 'abilities'} on Skilltome.`,
      url,
    });
    if (result === 'shared') {
      setCopiedNotice('Shared ✓');
      if (flashCopyTimerRef.current !== null) window.clearTimeout(flashCopyTimerRef.current);
      flashCopyTimerRef.current = window.setTimeout(() => setCopiedNotice(''), 2000);
      notify('Shared Kit', `${kitIds.length} ${kitIds.length === 1 ? 'ability' : 'abilities'}`);
    } else if (result === 'copied') {
      setCopiedNotice('Link ready ✓');
      if (flashCopyTimerRef.current !== null) window.clearTimeout(flashCopyTimerRef.current);
      flashCopyTimerRef.current = window.setTimeout(() => setCopiedNotice(''), 2000);
      notify(
        cloudKit?.isPublic && cloudKit.shareUrl ? 'Cloud Kit link ready' : 'Kit link ready',
        'Paste anywhere to share this Kit',
        url
      );
    } else if (result === 'unavailable') {
      notify('Kit link', 'Open the link below to share', url);
    }
  }

  return (
    <>
      <section className="fm-hero">
        <h1 className="fm-h1">Verified abilities for every AI app.</h1>
        <p className="fm-sub">
          Curated skills, agents, plugins, and MCP servers for everyday work. Switch apps to filter what truly works in each one.
        </p>

        <div className="fm-search-wrap">
          <svg
            className="fm-search-icon"
            width="15"
            height="15"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="7" cy="7" r="4.8" />
            <path d="M10.8 10.8L14 14" />
          </svg>
          <input
            type="search"
            className="fm-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="What do you want your AI to help with?"
            aria-label="Search abilities"
          />
        </div>

        <div className="fm-more-apps-wrap fm-hero-apps-wrap" ref={moreAppsWrapRef}>
          <div className="fm-apps" role="group" aria-label="Choose your AI app">
            <div ref={appsTrackRef} className="fm-apps-track">
              {AI_APPS.map((app) => (
                <button
                  key={app}
                  type="button"
                  className="fm-pill-tab"
                  aria-pressed={selectedApp === app}
                  onClick={() => handleSelectApp(app)}
                >
                  <PlatformLogo platform={app} size={14} />
                  <span>{app}</span>
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            className="fm-more-apps-btn"
            aria-haspopup="menu"
            aria-expanded={moreAppsOpen}
            onClick={() => setMoreAppsOpen((v) => !v)}
          >
            <span>{isExtraAppActive ? appDisplayLabel(selectedApp) : 'More apps'}</span>
            <span aria-hidden="true">▾</span>
          </button>

          {moreAppsOpen && (
            <div className="fm-more-apps-menu" role="menu">
              {EXTRA_AI_APPS.map((app) => (
                <button
                  key={app}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selectedApp === app}
                  className="fm-more-apps-item"
                  onClick={() => handleSelectApp(app)}
                >
                  <span className="fm-dd-label">{appDisplayLabel(app)}</span>
                  {selectedApp === app && <span aria-hidden="true">✓</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {sharedPreviewIds.length > 0 && (
        <section className="fm-sheet fm-kit-tray" aria-label="Shared Kit preview">
          <div>
            <div className="fm-item-title">Shared Kit link preview ({sharedPreviewIds.length})</div>
            <div className="fm-sheet-by">
              Review before adding — links never modify your saved Kit automatically.
            </div>
          </div>
          <div className="fm-sheet-actions">
            <button type="button" className="fm-btn-primary" onClick={mergeSharedPreview}>
              Merge into My Kit
            </button>
            <button
              type="button"
              className="fm-btn-glass"
              onClick={() => setSharedPreviewIds([])}
            >
              Dismiss
            </button>
          </div>
        </section>
      )}

      {kitOpen && (
        <section className="fm-sheet fm-kit-tray" aria-label="My Kit collection">
          <div>
            <div className="fm-item-title">My Kit ({kitIds.length})</div>
            <div className="fm-sheet-by">
              {authUser ? (
                <>
                  Synced to your account
                  {cloudKit?.isPublic && (
                    <>
                      {' · '}
                      <a
                        href={`/kit?id=${encodeURIComponent(cloudKit.slug)}`}
                        className="fm-link-subtle"
                      >
                        View shared page
                      </a>
                    </>
                  )}
                  {' · '}
                  <a href="/account" className="fm-link-subtle">
                    Manage Kit &amp; MCP
                  </a>
                </>
              ) : (
                <>
                  Saved on this device ·{' '}
                  <a href="/account" className="fm-link-subtle">
                    Sign in to sync
                  </a>
                </>
              )}
            </div>
            {(kitItems.length > 0 || nonActiveKitEntries.length > 0) && (
              <div className="fm-kit-items" style={{ marginTop: 'var(--fm-space-2)' }}>
                {kitItems.map((it) => {
                  const st = kitStatusMap.get(it.id);
                  return (
                    <div key={it.id} className="fm-kit-tray-item">
                      <button
                        type="button"
                        className="fm-chip"
                        onClick={() => toggleInKit(it.id)}
                        title={`Remove ${it.storefront.displayName}`}
                      >
                        {it.storefront.displayName} ×
                      </button>
                      <KitLifecycleBadge
                        itemStatus={st}
                        swapping={swappingId === it.id}
                        onSwap={swapKitItem}
                      />
                    </div>
                  );
                })}
                {nonActiveKitEntries
                  .filter((st) => !kitItems.some((it) => it.id === st.id))
                  .map((st) => (
                    <div key={st.id} className="fm-kit-tray-item">
                      <button
                        type="button"
                        className="fm-chip"
                        onClick={() => toggleInKit(st.id)}
                        title={`Remove ${st.status === 'removed' ? 'Removed item' : st.id}`}
                      >
                        {st.status === 'removed' ? 'Removed item' : st.id} ×
                      </button>
                      <KitLifecycleBadge
                        itemStatus={st}
                        swapping={swappingId === st.id}
                        onSwap={swapKitItem}
                      />
                    </div>
                  ))}
              </div>
            )}
          </div>
          <div className="fm-sheet-actions">
            {copiedNotice && <span className="fm-trust">{copiedNotice}</span>}
            {installableKitItems.length > 0 && (
              <>
                <button type="button" className="fm-btn-glass" onClick={shareKitLink}>
                  Share link
                </button>
                <button
                  type="button"
                  className="fm-btn-primary"
                  onClick={() => setKitInstallOpen(true)}
                >
                  Add {installableKitItems.length} to {appDisplayLabel(selectedApp)}
                </button>
              </>
            )}
          </div>
        </section>
      )}

      {availableTypeTabs.length > 1 && (
        <div ref={typeTabsRef} className="fm-type-tabs" role="tablist" aria-label="Filter by type">
          {availableTypeTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selectedType === tab.id}
              className="fm-type-tab"
              onClick={() => setSelectedType(tab.id)}
            >
              <span>{tab.label}</span>
              <span className="fm-type-tab-count">{tab.count}</span>
            </button>
          ))}
        </div>
      )}

      <div className="fm-glass-filter-row" role="region" aria-label="Filter abilities">
        <div className="fm-glass-filter-group">
          <GlassDropdown
            multi
            label="Categories"
            allLabel="All Categories"
            values={selectedCategories}
            onChange={setSelectedCategories}
            options={dynamicCategories.map((c) => ({
              id: c.id,
              label: c.label,
              count: categoryCounts[c.id] ?? 0,
            }))}
          />
          <GlassDropdown
            multi
            label="Creators"
            allLabel="All Creators"
            values={selectedCreators}
            onChange={setSelectedCreators}
            options={dynamicCreators.map((c) => ({
              id: c.id,
              label: c.label,
              badge: c.official ? 'Official' : undefined,
              count: creatorCounts[c.id] ?? 0,
            }))}
          />
        </div>

        <div className="fm-glass-filter-group">
          <button
            type="button"
            className={`fm-view-toggle${viewMode === 'trending' ? ' is-active' : ''}`}
            aria-pressed={viewMode === 'trending'}
            onClick={() => setViewMode((m) => (m === 'trending' ? 'gallery' : 'trending'))}
            title="Toggle Trending leaderboard"
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M2.5 11.5l3.5-3.5 2.5 2.5 5-5.5" />
              <path d="M10.5 5h3v3" />
            </svg>
            <span>Trending</span>
          </button>
          <GlassDropdown
            label="Sort"
            value={sortBy}
            onChange={setSortBy}
            align="right"
            options={SORT_OPTIONS.map((s) => ({ id: s.id, label: `Sort: ${s.label}` }))}
          />
        </div>
      </div>

      <div className="fm-results-meta">
        <span>
          {isLoadingSelectedApp
            ? `Loading abilities… · ${appDisplayLabel(selectedApp)}`
            : `${
                viewMode === 'trending'
                  ? `Top ${leaderboardItems.length} of ${displayTotalCount}`
                  : `Showing ${visibleItems.length} of ${displayTotalCount}`
              } ${displayTotalCount === 1 ? 'ability' : 'abilities'}${
                !catalogLoaded && !indexFailed && hasActiveFilters
                  ? ' (loading full catalog…)'
                  : ''
              } · ${appDisplayLabel(selectedApp)}`}
        </span>
        <div className="fm-results-actions">
          {hasActiveFilters &&
            unaddedFilteredIds.length >= BULK_KIT_MIN &&
            unaddedFilteredIds.length <= BULK_KIT_MAX && (
              <button
                type="button"
                className="fm-btn-bulk"
                onClick={() => bulkAddIds(unaddedFilteredIds)}
              >
                + Add {unaddedFilteredIds.length} to My Kit
              </button>
            )}
          {hasActiveFilters && (
            <button type="button" className="fm-link-reset" onClick={resetFilters}>
              Reset filters
            </button>
          )}
        </div>
      </div>

      {lastBulkAdded && lastBulkAdded.length > 0 && (
        <div className="fm-undo-bar" role="status" aria-live="polite">
          <span>
            Added {lastBulkAdded.length} {lastBulkAdded.length === 1 ? 'ability' : 'abilities'} to My Kit.
          </span>
          <button type="button" className="fm-link-reset" onClick={undoBulkAdd}>
            Undo
          </button>
        </div>
      )}

      {viewMode === 'trending' ? (
        <main className="fm-leaderboard" aria-label="Trending abilities leaderboard">
          <div className="fm-leaderboard-head">
            <span className="fm-leaderboard-title">Trending Leaderboard</span>
            <span className="fm-sheet-by">
              Anonymous 30-day usage ·{' '}
              <a href="/trust" className="fm-link-subtle">
                How it works
              </a>
            </span>
          </div>
          {leaderboardItems.length === 0 ? (
            <div className="fm-empty">
              <p className="fm-item-title">
                No abilities match {query ? `“${query}”` : 'these filters'} yet.
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  className="fm-btn-glass"
                  style={{ marginTop: 'var(--fm-space-4)' }}
                  onClick={resetFilters}
                >
                  Show all for {appDisplayLabel(selectedApp)}
                </button>
              )}
            </div>
          ) : (
            <ol className="fm-leaderboard-list">
              {leaderboardItems.map((item, idx) => {
                const usageCount = trendingMap[item.id] ?? 0;
                const remoteBadge = remoteHostBadgeLabel(item);
                const rowAction = getPrimaryAction(item, selectedApp);
                const hasDirectLaunch = Boolean(
                  (rowAction.kind === 'external-link' || rowAction.kind === 'deeplink') &&
                    rowAction.href &&
                    isSafeActionHref(rowAction.href)
                );
                return (
                  <li
                    key={item.id}
                    className="fm-leaderboard-row"
                    onClick={() => handleOpenModal(item)}
                  >
                    <span className="fm-leaderboard-rank">#{idx + 1}</span>
                    <div
                      className="fm-leaderboard-icon"
                      style={
                        { '--fm-stage-glow': stageGlowVar(item.storefront.artifactSeed) } as React.CSSProperties
                      }
                    >
                      <ArtifactIcon seed={item.storefront.artifactSeed} idSuffix={`lb-${item.id}`} />
                    </div>
                    <div className="fm-leaderboard-info">
                      <div className="fm-card-creator">
                        <span>{typeShortLabel(item.type)}</span>
                        {remoteBadge ? (
                          <span className="fm-remote-badge">{remoteBadge}</span>
                        ) : (
                          isOfficialCreator(item.source.repo) && (
                            <span className="fm-card-official-tag">Official</span>
                          )
                        )}
                      </div>
                      <button
                        type="button"
                        className="fm-card-title-btn fm-item-title"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenModal(item);
                        }}
                      >
                        {item.storefront.displayName}
                      </button>
                      <p className="fm-item-tagline">{item.storefront.tagline}</p>
                    </div>
                    <div className="fm-leaderboard-right">
                      {usageCount >= MIN_POPULARITY_DISPLAY && (
                        <span className="fm-card-pop">{usageCount} uses</span>
                      )}
                      {hasDirectLaunch && rowAction.href ? (
                        <a
                          href={rowAction.href}
                          target={rowAction.kind === 'external-link' ? '_blank' : undefined}
                          rel={rowAction.kind === 'external-link' ? 'noopener noreferrer' : undefined}
                          className="fm-btn-action"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {rowAction.label}
                        </a>
                      ) : (
                        <button
                          type="button"
                          className="fm-btn-action"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenModal(item);
                          }}
                        >
                          Open
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </main>
      ) : (
        <main className="fm-gallery" aria-label="Verified abilities gallery">
          {isLoadingSelectedApp || (visibleItems.length === 0 && !catalogLoaded && !indexFailed) ? (
            <div className="fm-empty" role="status" aria-live="polite">
              <p className="fm-item-title">
                Loading abilities for {appDisplayLabel(selectedApp)}…
              </p>
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="fm-empty">
              <p className="fm-item-title">
                No abilities match {query ? `“${query}”` : 'these filters'} for{' '}
                {appDisplayLabel(selectedApp)} yet.
              </p>
              <p className="fm-item-tagline" style={{ marginTop: 'var(--fm-space-2)' }}>
                Try another keyword, switch AI apps, or reset filters.
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  className="fm-btn-glass"
                  style={{ marginTop: 'var(--fm-space-4)' }}
                  onClick={resetFilters}
                >
                  Show all for {appDisplayLabel(selectedApp)}
                </button>
              )}
            </div>
          ) : (
            visibleItems.map((item) => (
              <AbilityCard
                key={item.id}
                item={item}
                selectedApp={selectedApp}
                isOpen={activeItem?.id === item.id}
                compatState={getAppCompatState(item, selectedApp)}
                onOpen={handleOpenModal}
              />
            ))
          )}
        </main>
      )}

      {viewMode === 'gallery' && visibleCount < filteredItems.length && (
        <div className="fm-load-more">
          <button
            type="button"
            className="fm-btn-glass"
            onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
          >
            Show more ({filteredItems.length - visibleCount} remaining)
          </button>
        </div>
      )}

      <AbilityModal
        item={activeItem}
        selectedApp={selectedApp}
        onSelectApp={handleSelectApp}
        inKit={activeItem ? kitIds.includes(activeItem.id) : false}
        onClose={handleCloseModal}
        onToggleKit={toggleInKit}
        onDownload={handleDownloadEvent}
        onNotify={notify}
      />

      {kitInstallOpen && installableKitItems.length > 0 && (
        <div
          className="fm-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Install My Kit for ${appDisplayLabel(selectedApp)}`}
          onClick={() => setKitInstallOpen(false)}
        >
          <section
            ref={kitModalSheetRef}
            tabIndex={-1}
            className="fm-modal-sheet fm-kit-install-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <InstallPopover
              items={installableKitItems}
              selectedApp={selectedApp}
              onSelectApp={handleSelectApp}
              onDownload={handleDownloadEvent}
              onNotify={notify}
              onClose={() => setKitInstallOpen(false)}
              title={`Install My Kit (${installableKitItems.length}) for ${appDisplayLabel(selectedApp)}`}
            />
          </section>
        </div>
      )}

      <ActionToast notice={toastNotice} onDismiss={handleDismissToast} />
    </>
  );
}
