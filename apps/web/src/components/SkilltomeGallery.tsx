import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addCloudKitItem,
  fetchCloudKit,
  fetchMe,
  mergeCloudKit,
  removeCloudKitItem,
  swapCloudKitItem,
  type AuthUser,
  type CloudKit,
  type KitItemStatus,
} from '../lib/api';
import {
  EXTRA_AI_APPS,
  creatorKey,
  creatorLabelFromRepo,
  getPrimaryAction,
  isRemoteMcp,
  isSafeActionHref,
  remoteHostBadgeLabel,
  typeShortLabel,
  type AiApp,
  type CatalogItem,
} from '../lib/install-actions';
import AbilitySheet from './AbilitySheet';
import AccountControl from './AccountControl';
import ActionToast, { type ToastNotice } from './ActionToast';
import { ArtifactIcon, stageGlowVar } from './ArtifactIcon';
import GlassDropdown from './GlassDropdown';
import { AI_APPS, InstallPopover } from './InstallPopover';
import { KitLifecycleBadge } from './KitLifecycleBadge';
import { PlatformLogo } from './PlatformLogo';
import { SkilltomeMark } from './SkilltomeMark';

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

const TYPE_OPTIONS = [
  { id: 'all', label: 'All types' },
  { id: 'skill', label: 'Skills' },
  { id: 'plugin', label: 'Plugins' },
  { id: 'mcp', label: 'MCP Servers' },
  { id: 'agent', label: 'Agents' },
  { id: 'team', label: 'Agent Teams (Exp.)' },
  { id: 'routine', label: 'Routines' },
] as const;

const SORT_OPTIONS = [
  { id: 'curated', label: 'Curated' },
  { id: 'new-rising', label: 'New & Rising' },
  { id: 'trending', label: 'Trending' },
  { id: 'az', label: 'A–Z' },
  { id: 'portable', label: 'Most platforms' },
] as const;

const PAGE_SIZE = 18;
const STORAGE_KEY = 'skilltome-my-kit';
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
  'sidart10',
]);

function isOfficialCreator(repo?: string): boolean {
  if (!repo) return false;
  return OFFICIAL_CREATORS.has(creatorKey(repo));
}

function typeLabel(type: CatalogItem['type']): string {
  switch (type) {
    case 'skill':
      return 'Skill';
    case 'plugin':
      return 'Plugin';
    case 'mcp':
      return 'MCP Server';
    case 'agent':
      return 'Agent';
    case 'team':
      return 'Agent Team (Experimental)';
    case 'routine':
      return 'Routine';
  }
}

function portabilityScore(item: CatalogItem): number {
  const compat = item.audit.harnessCompat;
  if (!compat) return 0;
  return Object.values(compat).reduce(
    (sum, v) => sum + (v === 'native' ? 2 : v === 'adapted' ? 1 : 0),
    0
  );
}

function launchSafeHref(href: string, { external = false, download = false } = {}) {
  if (!isSafeActionHref(href)) return;
  if (external) {
    window.open(href, '_blank', 'noopener,noreferrer');
    return;
  }
  const a = document.createElement('a');
  a.href = href;
  if (download) a.download = '';
  a.rel = 'noreferrer';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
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
  const displayTotalCount = catalogLoaded ? items.length : (totalCount ?? items.length);
  const catalogItemsRef = useRef<CatalogItem[]>(catalogItems);
  const catalogLoadedRef = useRef<boolean>(catalogLoaded);
  const indexFailedRef = useRef<boolean>(indexFailed);
  catalogItemsRef.current = catalogItems;
  catalogLoadedRef.current = catalogLoaded;
  indexFailedRef.current = indexFailed;
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  const [selectedCreators, setSelectedCreators] = useState<string[]>([]);
  const [viewMode, setViewMode] = useState<'gallery' | 'trending'>('gallery');
  const [sortBy, setSortBy] = useState<string>('curated');
  const [selectedApp, setSelectedApp] = useState<AiApp>('Claude');
  const [moreAppsOpen, setMoreAppsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_SIZE);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [kitIds, setKitIds] = useState<string[]>([]);
  const [sharedPreviewIds, setSharedPreviewIds] = useState<string[]>([]);
  const [lastBulkAdded, setLastBulkAdded] = useState<string[] | null>(null);
  const [authResolved, setAuthResolved] = useState(false);
  const [kitOpen, setKitOpen] = useState(false);
  const [kitInstallOpen, setKitInstallOpen] = useState(false);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [cloudKit, setCloudKit] = useState<CloudKit | null>(null);
  const [swappingId, setSwappingId] = useState<string | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [copiedNotice, setCopiedNotice] = useState<string>('');
  const [toastNotice, setToastNotice] = useState<ToastNotice | null>(null);
  const [trendingMap, setTrendingMap] = useState<Record<string, number>>({});
  const moreAppsWrapRef = useRef<HTMLDivElement>(null);
  const kitModalSheetRef = useRef<HTMLElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const bulkUndoTimerRef = useRef<number | null>(null);
  const flashCopyTimerRef = useRef<number | null>(null);
  const kitIdsRef = useRef<string[]>([]);
  const authUserRef = useRef<AuthUser | null>(null);
  const syncGenRef = useRef(0);
  const toggleSeqRef = useRef(0);

  kitIdsRef.current = kitIds;
  authUserRef.current = authUser;

  const notify = useCallback((message: string, sub?: string, uri?: string) => {
    setToastNotice({ message, sub, uri });
  }, []);
  const handleCloseSheet = useCallback(() => setSelectedId(null), []);
  const handleDismissToast = useCallback(() => setToastNotice(null), []);
  const handleDownloadEvent = useCallback(
    (id: string) => recordAnonymousEvent(id, 'download', selectedApp),
    [selectedApp]
  );

  // Debounce gallery search for smooth filtering at large catalog sizes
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

  // Mount-only hydration: theme, one-time #kit= drawer preview, and initial localStorage read.
  // Never re-runs on catalogLoaded so in-memory guest edits and closed drawers are never clobbered.
  useEffect(() => {
    const attrTheme = document.documentElement.getAttribute('data-theme');
    if (attrTheme === 'dark' || attrTheme === 'light') {
      setTheme(attrTheme);
    } else if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      setTheme('dark');
    }

    const hashMatch = window.location.hash.match(/kit=([a-z0-9,-]+)/i);
    if (hashMatch) {
      const fromUrl = Array.from(
        new Set(
          hashMatch[1]
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        )
      );
      if (fromUrl.length > 0) {
        setSharedPreviewIds(fromUrl);
        setKitOpen(true);
      }
    }

    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const loaded = parsed.filter((id) => typeof id === 'string');
          setKitIds(loaded);
          kitIdsRef.current = loaded;
        }
      }
    } catch {}
  }, []);

  // Once the full catalog index loads, prune any stale unknown IDs without overwriting live toggles.
  useEffect(() => {
    if (!catalogLoaded) return;
    const validIds = new Set(items.map((i) => i.id));
    setKitIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
    setSharedPreviewIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [items, catalogLoaded]);

  // Persist guest My Kit to localStorage after auth resolves AND either full catalog loaded or fetch failed
  useEffect(() => {
    if (!authResolved || (!catalogLoaded && !indexFailed) || authUser) return;
    try {
      if (kitIds.length === 0) {
        localStorage.removeItem(STORAGE_KEY);
      } else {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(kitIds));
      }
    } catch {}
  }, [kitIds, authUser, authResolved, catalogLoaded, indexFailed]);

  // Sync & merge local guest Kit with cloud Kit once (single fetchMe() on mount); defer guest merge if catalog still loading
  const pendingMergeUserRef = useRef<AuthUser | null>(null);
  const pendingGuestIdsRef = useRef<string[]>([]);
  useEffect(() => {
    let cancelled = false;

    async function syncUserKit(nextUser: AuthUser | null, isExplicitEvent = false) {
      const gen = ++syncGenRef.current;
      const previousUser = authUserRef.current;
      setAuthUser(nextUser);
      authUserRef.current = nextUser;

      if (!nextUser) {
        pendingMergeUserRef.current = null;
        pendingGuestIdsRef.current = [];
        setCloudKit(null);
        if (isExplicitEvent && previousUser) {
          setKitIds([]);
          kitIdsRef.current = [];
          try {
            localStorage.removeItem(STORAGE_KEY);
          } catch {}
        }
        return;
      }

      if (!catalogLoadedRef.current && !indexFailedRef.current) {
        pendingMergeUserRef.current = nextUser;
        pendingGuestIdsRef.current = previousUser ? [] : [...kitIdsRef.current];
        try {
          const remote = await fetchCloudKit();
          if (cancelled || gen !== syncGenRef.current) return;
          setCloudKit(remote);
          setKitIds(remote.abilityIds);
          kitIdsRef.current = remote.abilityIds;
        } catch {
          // Wait for catalog load before retrying merge
        }
        return;
      }

      pendingMergeUserRef.current = null;
      pendingGuestIdsRef.current = [];
      const validIds = new Set(catalogItemsRef.current.map((i) => i.id));
      try {
        const guestIds = previousUser
          ? []
          : kitIdsRef.current.filter((id) => !catalogLoadedRef.current || validIds.has(id));
        const remote = await fetchCloudKit();
        if (cancelled || gen !== syncGenRef.current) return;
        const missingLocal = guestIds.filter((id) => !remote.abilityIds.includes(id));
        const synced =
          missingLocal.length > 0 ? (await mergeCloudKit(missingLocal)).kit : remote;
        if (cancelled || gen !== syncGenRef.current) return;
        setCloudKit(synced);
        const syncedIds = synced.abilityIds;
        setKitIds(syncedIds);
        kitIdsRef.current = syncedIds;
        try {
          localStorage.removeItem(STORAGE_KEY);
        } catch {}
      } catch {
        // Keep local state if network or session lookup fails
      }
    }

    fetchMe().then((me) => {
      if (!cancelled) {
        setAuthResolved(true);
        if (syncGenRef.current === 0) syncUserKit(me.user, false);
      }
    });

    const onAuthChanged = (e: Event) => {
      setAuthResolved(true);
      const nextUser = ((e as CustomEvent).detail?.user as AuthUser | null) ?? null;
      syncUserKit(nextUser, true);
    };
    window.addEventListener('skilltome-auth-changed', onAuthChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('skilltome-auth-changed', onAuthChanged);
    };
  }, []);

  // Flush any deferred guest-to-cloud merge once full catalog resolves
  useEffect(() => {
    const user = pendingMergeUserRef.current;
    if (!user || (!catalogLoaded && !indexFailed)) return;
    pendingMergeUserRef.current = null;
    const captured = pendingGuestIdsRef.current;
    pendingGuestIdsRef.current = [];
    const validIds = new Set(catalogItemsRef.current.map((i) => i.id));
    const guestIds = captured.filter((id) => !catalogLoaded || validIds.has(id));
    if (guestIds.length === 0) return;
    mergeCloudKit(guestIds)
      .then(({ kit }) => {
        if (authUserRef.current?.id !== user.id) return;
        setCloudKit(kit);
        setKitIds(kit.abilityIds);
        kitIdsRef.current = kit.abilityIds;
        try {
          localStorage.removeItem(STORAGE_KEY);
        } catch {}
      })
      .catch(() => {});
  }, [catalogLoaded, indexFailed]);

  // Reset pagination whenever filters/search/sort change
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [selectedCategories, selectedTypes, selectedCreators, sortBy, debouncedQuery]);

  // Clear pending timers on unmount
  useEffect(() => {
    return () => {
      if (bulkUndoTimerRef.current !== null) {
        window.clearTimeout(bulkUndoTimerRef.current);
      }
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
        if (e.shiftKey && (document.activeElement === first || document.activeElement === targetRef)) {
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

  // Precompute lowercase search text once per catalog load
  const searchIndex = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of items) {
      map.set(
        item.id,
        [
          item.id,
          item.storefront.displayName,
          item.storefront.tagline,
          item.storefront.plainSummary ?? '',
          ...item.storefront.highlights,
          item.storefront.category,
          ...(item.storefront.tags ?? []),
          typeLabel(item.type),
          creatorLabelFromRepo(item.source.repo),
          remoteHostBadgeLabel(item) ?? '',
        ]
          .join(' ')
          .toLowerCase()
      );
    }
    return map;
  }, [items]);

  const indexOrderMap = useMemo(() => {
    const map = new Map<string, number>();
    items.forEach((item, idx) => map.set(item.id, idx));
    return map;
  }, [items]);

  const dynamicCategories = useMemo(() => {
    const totals = new Map<string, number>();
    for (const item of items) {
      const cat = item.storefront.category;
      totals.set(cat, (totals.get(cat) ?? 0) + 1);
    }
    return Array.from(totals.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([id]) => ({ id, label: formatCategoryLabel(id) }));
  }, [items]);

  const dynamicCreators = useMemo(() => {
    const map = new Map<string, { id: string; label: string; official: boolean; total: number }>();
    for (const item of items) {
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
  }, [items]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const item of items) {
      if (selectedTypes.length > 0 && !selectedTypes.includes(item.type)) continue;
      if (selectedCreators.length > 0 && !selectedCreators.includes(creatorKey(item.source.repo))) continue;
      counts[item.storefront.category] = (counts[item.storefront.category] ?? 0) + 1;
    }
    return counts;
  }, [items, selectedTypes, selectedCreators]);

  const typeCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const item of items) {
      if (selectedCategories.length > 0 && !selectedCategories.includes(item.storefront.category)) continue;
      if (selectedCreators.length > 0 && !selectedCreators.includes(creatorKey(item.source.repo))) continue;
      counts[item.type] = (counts[item.type] ?? 0) + 1;
    }
    return counts;
  }, [items, selectedCategories, selectedCreators]);

  const creatorCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const item of items) {
      if (selectedCategories.length > 0 && !selectedCategories.includes(item.storefront.category)) continue;
      if (selectedTypes.length > 0 && !selectedTypes.includes(item.type)) continue;
      const key = creatorKey(item.source.repo);
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }, [items, selectedCategories, selectedTypes]);

  const filteredItems = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase();
    const list = items.filter((item) => {
      if (selectedCategories.length > 0 && !selectedCategories.includes(item.storefront.category)) return false;
      if (selectedTypes.length > 0 && !selectedTypes.includes(item.type)) return false;
      if (selectedCreators.length > 0 && !selectedCreators.includes(creatorKey(item.source.repo))) return false;
      if (!q) return true;
      return (searchIndex.get(item.id) ?? '').includes(q);
    });

    if (sortBy === 'new-rising') {
      return [...list].sort((a, b) => {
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
          (trendingMap[b.id] ?? 0) - (trendingMap[a.id] ?? 0) ||
          b.audit.craftScore - a.audit.craftScore
      );
    }
    if (sortBy === 'az') {
      return [...list].sort((a, b) =>
        a.storefront.displayName.localeCompare(b.storefront.displayName)
      );
    }
    if (sortBy === 'portable') {
      return [...list].sort(
        (a, b) =>
          portabilityScore(b) - portabilityScore(a) ||
          b.audit.craftScore - a.audit.craftScore
      );
    }
    return list;
  }, [
    items,
    selectedCategories,
    selectedTypes,
    selectedCreators,
    sortBy,
    debouncedQuery,
    searchIndex,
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
    () => filteredItems.map((i) => i.id).filter((id) => !kitIds.includes(id)),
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
    selectedCategories.length > 0 ||
    selectedTypes.length > 0 ||
    selectedCreators.length > 0 ||
    query.trim() !== '';

  const isExtraAppActive = (EXTRA_AI_APPS as readonly string[]).includes(selectedApp);

  function resetFilters() {
    setSelectedCategories([]);
    setSelectedTypes([]);
    setSelectedCreators([]);
    setSortBy('curated');
    setQuery('');
    setDebouncedQuery('');
  }

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('skilltome-theme', next);
    } catch {}
  }

  function toggleInKit(id: string) {
    const activeUser = authUserRef.current;
    const activeSyncGen = syncGenRef.current;
    const seq = ++toggleSeqRef.current;
    const adding = !kitIdsRef.current.includes(id);
    if (adding) recordAnonymousEvent(id, 'kit_add', selectedApp);
    setKitIds((prev) => (adding ? Array.from(new Set([...prev, id])) : prev.filter((x) => x !== id)));

    if (activeUser) {
      const op = adding ? addCloudKitItem(id) : removeCloudKitItem(id);
      op.then((updated) => {
        if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
        if (seq !== toggleSeqRef.current) return;
        setCloudKit(updated);
        setKitIds(updated.abilityIds);
        kitIdsRef.current = updated.abilityIds;
      }).catch(() => {
        if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
        setKitIds((prev) => (adding ? prev.filter((x) => x !== id) : Array.from(new Set([...prev, id]))));
        notify('Could not sync Kit');
      });
    }
  }

  async function handleSwapKitItem(oldId: string, newId: string) {
    const activeUser = authUserRef.current;
    const activeSyncGen = syncGenRef.current;
    const seq = ++toggleSeqRef.current;
    setSwappingId(oldId);
    try {
      const updated = await swapCloudKitItem(oldId, newId);
      if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser?.id) return;
      if (seq !== toggleSeqRef.current) return;
      setCloudKit(updated);
      setKitIds(updated.abilityIds);
      kitIdsRef.current = updated.abilityIds;
      notify(`Swapped to ${newId}`);
    } catch {
      if (activeUser && syncGenRef.current === activeSyncGen) {
        fetchCloudKit()
          .then((remote) => {
            if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
            setCloudKit(remote);
            setKitIds(remote.abilityIds);
            kitIdsRef.current = remote.abilityIds;
          })
          .catch(() => {});
      }
      notify('Could not swap Kit item');
    } finally {
      setSwappingId(null);
    }
  }

  function runPrimaryAction(item: CatalogItem) {
    const inKit = kitIdsRef.current.includes(item.id);
    const action = getPrimaryAction(item, selectedApp, { grokMode: 'cloud', inKit });

    if (action.kind === 'kit') {
      toggleInKit(item.id);
      notify(
        inKit ? `Removed ${item.storefront.displayName}` : `Saved ${item.storefront.displayName} to Kit`,
        action.meta,
        action.uriPreview
      );
      return;
    }

    if (action.kind === 'open-sheet') {
      setSelectedId(item.id);
      return;
    }

    if (action.kind === 'copy-cli' && action.command) {
      navigator.clipboard?.writeText(action.command).catch(() => {});
      notify('Ready to paste in terminal', action.meta, action.uriPreview);
      return;
    }

    if (action.kind === 'download' && action.href) {
      recordAnonymousEvent(item.id, 'download', selectedApp);
      launchSafeHref(action.href, { download: true });
      notify(`Downloading ${item.storefront.displayName}`, action.meta, action.uriPreview);
      return;
    }

    if (action.kind === 'external-link' && action.href) {
      launchSafeHref(action.href, { external: true });
      notify(`Opening ${item.storefront.displayName}`, action.meta, action.uriPreview);
      return;
    }

    if (action.kind === 'deeplink' && action.href) {
      launchSafeHref(action.href);
      notify(`Opening ${item.storefront.displayName}`, action.meta, action.uriPreview);
    }
  }

  function bulkAddFiltered() {
    if (!hasActiveFilters) return;
    if (unaddedFilteredIds.length < BULK_KIT_MIN || unaddedFilteredIds.length > BULK_KIT_MAX) return;
    const toAdd = [...unaddedFilteredIds];
    const prev = [...kitIdsRef.current];
    const activeUser = authUserRef.current;
    const activeSyncGen = syncGenRef.current;
    const seq = ++toggleSeqRef.current;
    const next = Array.from(new Set([...prev, ...toAdd]));

    setKitIds(next);
    kitIdsRef.current = next;
    setLastBulkAdded(toAdd);
    if (bulkUndoTimerRef.current !== null) {
      window.clearTimeout(bulkUndoTimerRef.current);
    }
    bulkUndoTimerRef.current = window.setTimeout(() => {
      setLastBulkAdded(null);
      bulkUndoTimerRef.current = null;
    }, 8000);

    if (activeUser) {
      mergeCloudKit(toAdd)
        .then(({ kit }) => {
          if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
          if (seq !== toggleSeqRef.current) return;
          setCloudKit(kit);
          setKitIds(kit.abilityIds);
          kitIdsRef.current = kit.abilityIds;
        })
        .catch(() => {
          if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
          setKitIds(prev);
          kitIdsRef.current = prev;
          setLastBulkAdded(null);
          notify('Could not sync Kit');
        });
    }
  }

  function undoBulkAdd() {
    if (!lastBulkAdded || lastBulkAdded.length === 0) return;
    const toRemove = [...lastBulkAdded];
    const removeSet = new Set(toRemove);
    const activeUser = authUserRef.current;
    const activeSyncGen = syncGenRef.current;
    const seq = ++toggleSeqRef.current;

    if (bulkUndoTimerRef.current !== null) {
      window.clearTimeout(bulkUndoTimerRef.current);
      bulkUndoTimerRef.current = null;
    }
    setLastBulkAdded(null);
    setKitIds((prev) => {
      const updated = prev.filter((id) => !removeSet.has(id));
      kitIdsRef.current = updated;
      return updated;
    });

    if (activeUser) {
      Promise.allSettled(toRemove.map((id) => removeCloudKitItem(id)))
        .then(() => fetchCloudKit())
        .then((remote) => {
          if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
          if (seq !== toggleSeqRef.current) return;
          setCloudKit(remote);
          setKitIds(remote.abilityIds);
          kitIdsRef.current = remote.abilityIds;
        })
        .catch(() => {
          if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
          notify('Could not sync undo');
        });
    }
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

  function shareKitLink() {
    if (cloudKit?.isPublic && cloudKit.shareUrl) {
      flashCopy(cloudKit.shareUrl, 'Link ready');
      notify('Cloud Kit link ready', '', cloudKit.shareUrl);
      return;
    }
    const url = new URL(window.location.href);
    url.hash = kitIds.length ? `kit=${kitIds.join(',')}` : '';
    flashCopy(url.toString(), 'Link ready');
    notify('Kit link ready', '', url.toString());
  }

  return (
    <>
      <header className="fm-nav">
        <a href="/" className="fm-brand">
          <SkilltomeMark size={18} />
          <span>skilltome</span>
        </a>

        <nav className="fm-nav-links" aria-label="Primary">
          <a href="/" className="fm-nav-link is-active" aria-current="page">
            Explore
          </a>
          <a href="/grokbot" className="fm-nav-link">
            Grokbot
          </a>
          <a href="/kits" className="fm-nav-link">
            Starter Kits
          </a>
          <a href="/setup" className="fm-nav-link">
            Setup &amp; MCP
          </a>
          <a href="/trust" className="fm-nav-link">
            Trust
          </a>
          <a href="/submit" className="fm-nav-link">
            Submit
          </a>
        </nav>

        <div className="fm-nav-right">
          <button
            type="button"
            className="fm-btn-icon"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {theme === 'dark' ? (
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                <circle cx="8" cy="8" r="3" />
                <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                <path d="M13.2 9.6A5.4 5.4 0 0 1 6.4 2.8a5.4 5.4 0 1 0 6.8 6.8Z" />
              </svg>
            )}
          </button>

          <AccountControl />

          <button
            type="button"
            className="fm-btn-glass"
            onClick={() => setKitOpen((v) => !v)}
            aria-expanded={kitOpen}
          >
            <span>My Kit</span>
            <span className="fm-bag-count">{kitIds.length}</span>
          </button>
        </div>
      </header>

      <section className="fm-hero">
        <h1 className="fm-h1">One click, any AI app.</h1>
        <p className="fm-sub">
          Curated skills, tools, and MCP servers for everyday work. Switch apps to update every install button below.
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
            {AI_APPS.map((app) => (
              <button
                key={app}
                type="button"
                className="fm-pill-tab"
                aria-pressed={selectedApp === app}
                onClick={() => {
                  setSelectedApp(app);
                  setMoreAppsOpen(false);
                }}
              >
                <PlatformLogo platform={app} size={14} />
                <span>{app}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            className="fm-more-apps-btn"
            aria-haspopup="menu"
            aria-expanded={moreAppsOpen}
            onClick={() => setMoreAppsOpen((v) => !v)}
          >
            <span>{isExtraAppActive ? selectedApp : 'More apps'}</span>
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
                  onClick={() => {
                    setSelectedApp(app);
                    setMoreAppsOpen(false);
                  }}
                >
                  <span className="fm-dd-label">{app}</span>
                  {selectedApp === app && <span aria-hidden="true">✓</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {selectedApp === 'Grokbot' && (
        <div className="fm-grok-link-strip">
          <span>Using Grok Build CLI or looking for Routines?</span>
          <a href="/grokbot" className="fm-text-link">
            Open /grokbot →
          </a>
        </div>
      )}

      {sharedPreviewIds.length > 0 && (
        <section className="fm-sheet fm-kit-tray" aria-label="Shared Kit preview">
          <div>
            <div className="fm-item-title">Shared Kit link preview ({sharedPreviewIds.length})</div>
            <div className="fm-sheet-by">
              Review before adding — links never modify your saved Kit automatically.
            </div>
          </div>
          <div className="fm-sheet-actions">
            <button
              type="button"
              className="fm-btn-primary"
              onClick={() => {
                const prev = kitIdsRef.current;
                const activeUser = authUserRef.current;
                const activeSyncGen = syncGenRef.current;
                const seq = ++toggleSeqRef.current;
                const toMerge = sharedPreviewIds.filter((id) => !prev.includes(id));
                const next = Array.from(new Set([...prev, ...sharedPreviewIds]));
                setKitIds(next);
                kitIdsRef.current = next;
                if (activeUser && toMerge.length > 0) {
                  mergeCloudKit(toMerge)
                    .then(({ kit }) => {
                      if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
                      if (seq !== toggleSeqRef.current) return;
                      setCloudKit(kit);
                      setKitIds(kit.abilityIds);
                      kitIdsRef.current = kit.abilityIds;
                    })
                    .catch(() => {
                      if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
                      setKitIds(prev);
                      kitIdsRef.current = prev;
                      notify('Could not merge shared Kit');
                    });
                }
                setSharedPreviewIds([]);
              }}
            >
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
                      <a href={`/kit?id=${encodeURIComponent(cloudKit.slug)}`} className="fm-link-subtle">
                        View shared page
                      </a>
                    </>
                  )}
                  {' · '}
                  <a href="/account" className="fm-link-subtle">Manage Kit &amp; MCP</a>
                </>
              ) : (
                <>
                  Saved on this device ·{' '}
                  <a href="/account" className="fm-link-subtle">Sign in to sync</a>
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
                        onSwap={handleSwapKitItem}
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
                        onSwap={handleSwapKitItem}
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
                  Add {installableKitItems.length} to {selectedApp}
                </button>
              </>
            )}
          </div>
        </section>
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
            label="Types"
            allLabel="All Types"
            values={selectedTypes}
            onChange={setSelectedTypes}
            options={TYPE_OPTIONS.filter((t) => t.id !== 'all').map((t) => ({
              id: t.id,
              label: t.label,
              count: typeCounts[t.id] ?? 0,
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
          {viewMode === 'trending'
            ? `Top ${leaderboardItems.length} of ${catalogLoaded || hasActiveFilters ? filteredItems.length : displayTotalCount}`
            : `Showing ${visibleItems.length} of ${catalogLoaded || hasActiveFilters ? filteredItems.length : displayTotalCount}`}{' '}
          {(catalogLoaded || hasActiveFilters ? filteredItems.length : displayTotalCount) === 1 ? 'ability' : 'abilities'}
          {!catalogLoaded && !indexFailed && hasActiveFilters ? ' (loading full catalog…)' : ''} · {selectedApp}
        </span>
        <div className="fm-results-actions">
          {hasActiveFilters &&
            unaddedFilteredIds.length >= BULK_KIT_MIN &&
            unaddedFilteredIds.length <= BULK_KIT_MAX && (
              <button
                type="button"
                className="fm-btn-bulk"
                onClick={bulkAddFiltered}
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
              <a href="/trust" className="fm-link-subtle">How it works</a>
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
                  Show all abilities
                </button>
              )}
            </div>
          ) : (
            <ol className="fm-leaderboard-list">
              {leaderboardItems.map((item, idx) => {
                const added = kitIds.includes(item.id);
                const usageCount = trendingMap[item.id] ?? 0;
                const action = getPrimaryAction(item, selectedApp, { grokMode: 'cloud', inKit: added });
                const remoteBadge = remoteHostBadgeLabel(item);
                return (
                  <li
                    key={item.id}
                    className="fm-leaderboard-row"
                    onClick={() => {
                      setSelectedId(item.id);
                      recordAnonymousEvent(item.id, 'view', selectedApp);
                    }}
                  >
                    <span className="fm-leaderboard-rank">#{idx + 1}</span>
                    <div
                      className="fm-leaderboard-icon"
                      style={{ '--fm-stage-glow': stageGlowVar(item.storefront.artifactSeed) } as React.CSSProperties}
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
                          setSelectedId(item.id);
                          recordAnonymousEvent(item.id, 'view', selectedApp);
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
                      <button
                        type="button"
                        className={`fm-btn-action${action.saved ? ' is-saved' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          runPrimaryAction(item);
                        }}
                      >
                        {action.label}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </main>
      ) : (
        <main className="fm-gallery" aria-label="Verified abilities gallery">
          {visibleItems.length === 0 ? (
            <div className="fm-empty">
              <p className="fm-item-title">
                No abilities match {query ? `“${query}”` : 'these filters'} yet.
              </p>
              <p className="fm-item-tagline" style={{ marginTop: 'var(--fm-space-2)' }}>
                Try another keyword or reset your filters to browse all {displayTotalCount} abilities.
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  className="fm-btn-glass"
                  style={{ marginTop: 'var(--fm-space-4)' }}
                  onClick={resetFilters}
                >
                  Show all abilities
                </button>
              )}
            </div>
          ) : (
            visibleItems.map((item) => {
              const added = kitIds.includes(item.id);
              const open = activeItem?.id === item.id;
              const action = getPrimaryAction(item, selectedApp, { grokMode: 'cloud', inKit: added });
              const remote = isRemoteMcp(item);
              const remoteBadge = remoteHostBadgeLabel(item);
              return (
                <article
                  key={item.id}
                  className={`fm-plinth fm-clean-card${open ? ' is-open' : ''}`}
                >
                  <div className="fm-clean-card-top">
                    <div className="fm-clean-card-copy">
                      <span className="fm-grok-eyebrow">{typeShortLabel(item.type)}</span>
                      <h2 className="fm-item-title">
                        <button
                          type="button"
                          className="fm-card-title-btn"
                          onClick={() => {
                            setSelectedId(item.id);
                            recordAnonymousEvent(item.id, 'view', selectedApp);
                          }}
                        >
                          {item.storefront.displayName}
                        </button>
                      </h2>
                      <p className="fm-item-tagline fm-clamp-1">{item.storefront.tagline}</p>
                    </div>
                    <div
                      className="fm-grok-medallion"
                      style={{ '--fm-stage-glow': stageGlowVar(item.storefront.artifactSeed) } as React.CSSProperties}
                      aria-hidden="true"
                    >
                      <ArtifactIcon seed={item.storefront.artifactSeed} idSuffix={`c-${item.id}`} />
                    </div>
                  </div>

                  <div className="fm-plinth-foot">
                    <div className="fm-card-meta">
                      <button
                        type="button"
                        className={`fm-btn-action${action.saved ? ' is-saved' : ''}`}
                        onClick={() => runPrimaryAction(item)}
                      >
                        {action.label}
                      </button>
                      {remote && remoteBadge ? (
                        <span className="fm-remote-badge">{remoteBadge}</span>
                      ) : (
                        <span
                          className="fm-trust-glyph"
                          title="Verified by NVIDIA SkillSpector"
                          aria-label="Verified by NVIDIA SkillSpector"
                        >
                          <svg
                            className="fm-trust-icon"
                            width="13"
                            height="13"
                            viewBox="0 0 16 16"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M5.2 8.2l2 2 3.8-4.2" />
                            <circle cx="8" cy="8" r="6" />
                          </svg>
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      className="fm-btn-more"
                      aria-label={`More options for ${item.storefront.displayName}`}
                      onClick={() => {
                        setSelectedId(item.id);
                        recordAnonymousEvent(item.id, 'view', selectedApp);
                      }}
                    >
                      ···
                    </button>
                  </div>
                </article>
              );
            })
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

      <AbilitySheet
        item={activeItem}
        selectedApp={selectedApp}
        inKit={activeItem ? kitIds.includes(activeItem.id) : false}
        onClose={handleCloseSheet}
        onRunPrimary={runPrimaryAction}
        onToggleKit={toggleInKit}
        onNotify={notify}
        onDownload={handleDownloadEvent}
      />

      {kitInstallOpen && installableKitItems.length > 0 && (
        <div
          className="fm-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Install My Kit for ${selectedApp}`}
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
              onSelectApp={setSelectedApp}
              onDownload={handleDownloadEvent}
              onClose={() => setKitInstallOpen(false)}
              title={`Install My Kit (${installableKitItems.length}) for ${selectedApp}`}
            />
          </section>
        </div>
      )}

      <ActionToast notice={toastNotice} onDismiss={handleDismissToast} />
    </>
  );
}
