import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  addCloudKitItem,
  fetchCloudKit,
  fetchMe,
  mergeCloudKit,
  removeCloudKitItem,
  type AuthUser,
  type CloudKit,
} from '../lib/api';
import AccountControl from './AccountControl';
import { ArtifactIcon, stageGlowVar, type ArtifactSeed } from './ArtifactIcon';
import GlassDropdown from './GlassDropdown';
import { AI_APPS, InstallPopover, type AiApp } from './InstallPopover';
import { PlatformLogo } from './PlatformLogo';
import { SecurityScanPanel, type SecurityReport } from './SecurityScanPanel';
import { SkilltomeMark } from './SkilltomeMark';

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

export interface CatalogItem {
  id: string;
  type: 'skill' | 'plugin' | 'mcp' | 'agent' | 'team' | 'routine';
  source: {
    repo: string;
    path: string;
    commit: string;
    license: string;
  };
  storefront: {
    displayName: string;
    category: string;
    tags?: string[];
    experimental?: boolean;
    tagline: string;
    plainSummary?: string;
    highlights: string[];
    artifactSeed: ArtifactSeed;
  };
  audit: {
    tier: 'featured' | 'listed';
    craftScore: number;
    securityVerdict: 'pass' | 'reviewed' | 'llm-reviewed';
    harnessCompat?: Record<string, string>;
  };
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
  { id: 'trending', label: 'Trending' },
  { id: 'az', label: 'A–Z' },
  { id: 'portable', label: 'Most platforms' },
] as const;

const PAGE_SIZE = 18;
const STORAGE_KEY = 'skilltome-my-kit';
const MIN_POPULARITY_DISPLAY = 10;
const BULK_KIT_MIN = 2;
const BULK_KIT_MAX = 25;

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

function creatorKey(repo: string): string {
  return (repo.split('/')[0] || 'community').toLowerCase();
}

function isOfficialCreator(repo: string): boolean {
  return OFFICIAL_CREATORS.has(creatorKey(repo));
}

function creatorLabel(repo: string): string {
  const rawOwner = repo.split('/')[0] || 'Community';
  const labels: Record<string, string> = {
    anthropics: 'Anthropic',
    openai: 'OpenAI',
    microsoft: 'Microsoft',
    cloudflare: 'Cloudflare',
    'vercel-labs': 'Vercel Labs',
    modelcontextprotocol: 'MCP Official',
    'google-labs-code': 'Google Labs',
    google: 'Google',
    github: 'GitHub',
    'supabase-community': 'Supabase',
    supabase: 'Supabase',
    huggingface: 'Hugging Face',
    neondatabase: 'Neon',
    upstash: 'Upstash',
    firecrawl: 'Firecrawl',
    makenotion: 'Notion',
    stripe: 'Stripe',
    aimlapi: 'AI/ML API',
    obra: 'Obra',
    t3dotgg: 'T3',
    'off-grid-ai': 'Off-Grid AI',
    'heygen-com': 'HeyGen',
    sidart10: 'Skilltome Originals',
    'skilltome-community': 'Skilltome Curated',
  };
  return labels[rawOwner.toLowerCase()] ?? rawOwner;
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

const HARNESS_LABELS: Record<string, string> = {
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
  codex: 'Codex',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  'gemini-cli': 'Gemini CLI',
  'copilot-cli': 'Copilot CLI',
  grokbot: 'Grokbot',
  'grok-bot': 'Grok Bot (Cloud)',
  'grok-build': 'Grok Build CLI',
};

function portabilityScore(item: CatalogItem): number {
  const compat = item.audit.harnessCompat;
  if (!compat) return 0;
  return Object.values(compat).reduce(
    (sum, v) => sum + (v === 'native' ? 2 : v === 'adapted' ? 1 : 0),
    0
  );
}

export default function SkilltomeGallery({ items }: { items: CatalogItem[] }) {
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  const [selectedCreators, setSelectedCreators] = useState<string[]>([]);
  const [viewMode, setViewMode] = useState<'gallery' | 'trending'>('gallery');
  const [sortBy, setSortBy] = useState<string>('curated');
  const [selectedApp, setSelectedApp] = useState<AiApp>('Claude');
  const [query, setQuery] = useState('');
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
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [copiedNotice, setCopiedNotice] = useState<string>('');
  const [trendingMap, setTrendingMap] = useState<Record<string, number>>({});
  const [modalTab, setModalTab] = useState<'overview' | 'security' | 'compat'>('overview');
  const [reportCache, setReportCache] = useState<Record<string, SecurityReport | null>>({});
  const [reportLoading, setReportLoading] = useState(false);
  const modalSheetRef = useRef<HTMLElement>(null);
  const kitModalSheetRef = useRef<HTMLElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const bulkUndoTimerRef = useRef<number | null>(null);
  const kitIdsRef = useRef<string[]>([]);
  const authUserRef = useRef<AuthUser | null>(null);
  const syncGenRef = useRef(0);
  const toggleSeqRef = useRef(0);

  kitIdsRef.current = kitIds;
  authUserRef.current = authUser;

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

  // Hydrate theme + My Kit from URL hash (#kit=...) or localStorage
  useEffect(() => {
    const attrTheme = document.documentElement.getAttribute('data-theme');
    if (attrTheme === 'dark' || attrTheme === 'light') {
      setTheme(attrTheme);
    } else if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      setTheme('dark');
    }

    const validIds = new Set(items.map((i) => i.id));
    const hashMatch = window.location.hash.match(/kit=([a-z0-9,-]+)/i);
    if (hashMatch) {
      const fromUrl = Array.from(
        new Set(
          hashMatch[1]
            .split(',')
            .map((s) => s.trim())
            .filter((s) => validIds.has(s))
        )
      );
      if (fromUrl.length > 0) {
        // Hold #kit= link IDs in a read-only preview — never silently overwrite localStorage or merge into Cloud Kit
        setSharedPreviewIds(fromUrl);
        setKitOpen(true);
      }
    }

    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setKitIds(parsed.filter((id) => typeof id === 'string' && validIds.has(id)));
        }
      }
    } catch {}
  }, [items]);

  // Persist guest My Kit to localStorage ONLY after auth resolves and user is signed out
  useEffect(() => {
    if (!authResolved || authUser) return;
    try {
      if (kitIds.length === 0) {
        localStorage.removeItem(STORAGE_KEY);
      } else {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(kitIds));
      }
    } catch {}
  }, [kitIds, authUser, authResolved]);

  // Sync & merge local guest Kit with cloud Kit when authenticated; clear state on sign-out
  useEffect(() => {
    const validIds = new Set(items.map((i) => i.id));
    let cancelled = false;

    async function syncUserKit(nextUser: AuthUser | null, isExplicitEvent = false) {
      const gen = ++syncGenRef.current;
      const previousUser = authUserRef.current;
      setAuthUser(nextUser);
      authUserRef.current = nextUser;

      if (!nextUser) {
        setCloudKit(null);
        // On sign-out transition, clear cloud items and localStorage so another account never inherits them
        if (isExplicitEvent && previousUser) {
          setKitIds([]);
          kitIdsRef.current = [];
          try {
            localStorage.removeItem(STORAGE_KEY);
          } catch {}
        }
        return;
      }

      try {
        const guestIds = previousUser
          ? []
          : kitIdsRef.current.filter((id) => validIds.has(id));
        const remote = await fetchCloudKit();
        if (cancelled || gen !== syncGenRef.current) return;
        const missingLocal = guestIds.filter((id) => !remote.abilityIds.includes(id));
        const synced =
          missingLocal.length > 0 ? (await mergeCloudKit(missingLocal)).kit : remote;
        if (cancelled || gen !== syncGenRef.current) return;
        setCloudKit(synced);
        const validSynced = synced.abilityIds.filter((id) => validIds.has(id));
        setKitIds(validSynced);
        kitIdsRef.current = validSynced;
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
  }, [items]);

  // Reset pagination whenever filters/search/sort change
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [selectedCategories, selectedTypes, selectedCreators, sortBy, query]);

  // Clear pending bulk undo timer on unmount
  useEffect(() => {
    return () => {
      if (bulkUndoTimerRef.current !== null) {
        window.clearTimeout(bulkUndoTimerRef.current);
      }
    };
  }, []);

  // Reset modal tab and lazily load full SkillSpector report for the active ability
  useEffect(() => {
    setModalTab('overview');
    if (!selectedId || Object.prototype.hasOwnProperty.call(reportCache, selectedId)) {
      setReportLoading(false);
      return;
    }
    let cancelled = false;
    setReportLoading(true);
    fetch(`/api/v1/abilities/${selectedId}.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        setReportCache((prev) => ({
          ...prev,
          [selectedId]: (data?.securityReport as SecurityReport | undefined) ?? null,
        }));
      })
      .catch(() => {
        if (!cancelled) {
          setReportCache((prev) => ({ ...prev, [selectedId]: null }));
        }
      })
      .finally(() => {
        if (!cancelled) setReportLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  // Close modal on Escape, lock background scroll, and manage focus entry/restore
  useEffect(() => {
    if (!selectedId && !kitInstallOpen) return;
    lastFocusedRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const targetRef = selectedId ? modalSheetRef.current : kitModalSheetRef.current;
    targetRef?.focus();

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setSelectedId(null);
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
  }, [selectedId, kitInstallOpen]);

  // Derive categories dynamically from catalog items so any new category works with zero code changes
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

  // Derive creators dynamically, sorting official verified organizations first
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
          label: creatorLabel(item.source.repo),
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
    const q = query.trim().toLowerCase();
    const list = items.filter((item) => {
      if (selectedCategories.length > 0 && !selectedCategories.includes(item.storefront.category)) return false;
      if (selectedTypes.length > 0 && !selectedTypes.includes(item.type)) return false;
      if (selectedCreators.length > 0 && !selectedCreators.includes(creatorKey(item.source.repo))) return false;
      if (!q) return true;
      const haystack = [
        item.storefront.displayName,
        item.storefront.tagline,
        item.storefront.plainSummary ?? '',
        ...item.storefront.highlights,
        item.storefront.category,
        ...(item.storefront.tags ?? []),
        typeLabel(item.type),
        creatorLabel(item.source.repo),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });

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
  }, [items, selectedCategories, selectedTypes, selectedCreators, sortBy, query, trendingMap]);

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

  const kitItems = useMemo(
    () => kitIds.map((id) => items.find((i) => i.id === id)).filter(Boolean) as CatalogItem[],
    [kitIds, items]
  );

  const hasActiveFilters =
    selectedCategories.length > 0 ||
    selectedTypes.length > 0 ||
    selectedCreators.length > 0 ||
    query.trim() !== '';

  function resetFilters() {
    setSelectedCategories([]);
    setSelectedTypes([]);
    setSelectedCreators([]);
    setSortBy('curated');
    setQuery('');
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
        setCopiedNotice('Could not sync Kit');
        window.setTimeout(() => setCopiedNotice(''), 2200);
      });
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
          setCopiedNotice('Could not sync Kit');
          window.setTimeout(() => setCopiedNotice(''), 2200);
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
          setCopiedNotice('Could not sync undo');
          window.setTimeout(() => setCopiedNotice(''), 2200);
        });
    }
  }

  async function flashCopy(text: string, label: string) {
    try {
      if (!navigator.clipboard?.writeText) return;
      await navigator.clipboard.writeText(text);
      setCopiedNotice(label);
      window.setTimeout(() => setCopiedNotice(''), 2000);
    } catch {
      // Clipboard blocked or unavailable
    }
  }

  function copyShareableKitLink() {
    if (cloudKit?.isPublic && cloudKit.shareUrl) {
      flashCopy(cloudKit.shareUrl, 'Cloud Kit link copied');
      return;
    }
    const url = new URL(window.location.href);
    url.hash = kitIds.length ? `kit=${kitIds.join(',')}` : '';
    flashCopy(url.toString(), 'Kit link copied');
  }

  return (
    <>
      {/* Evergreen Minimal Top Bar — stays clean at any catalog scale */}
      <header className="fm-nav">
        <a href="/" className="fm-brand">
          <SkilltomeMark size={18} />
          <span>skilltome</span>
        </a>

        <nav className="fm-nav-links" aria-label="Primary">
          <a href="/" className="fm-nav-link is-active" aria-current="page">
            Explore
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

      {/* Quiet Gallery Hero */}
      <section className="fm-hero">
        <h1 className="fm-h1">Give your AI new abilities.</h1>
        <p className="fm-sub">
          Curated, safety-checked add-ons built for everyday work. Pick what you need and add it in one click.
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

        <div className="fm-apps" role="group" aria-label="Choose your AI app">
          {AI_APPS.map((app) => (
            <button
              key={app}
              type="button"
              className="fm-pill-tab"
              aria-pressed={selectedApp === app}
              onClick={() => setSelectedApp(app)}
            >
              <PlatformLogo platform={app} size={14} />
              <span>{app}</span>
            </button>
          ))}
        </div>
      </section>

      {/* Zero-Login My Kit Tray */}
      {!kitOpen && copiedNotice && (
        <div className="fm-sheet-by" role="status" aria-live="polite" style={{ textAlign: 'center', marginBottom: 'var(--fm-space-3)' }}>
          {copiedNotice}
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
                const toMerge = sharedPreviewIds.filter((id) => !prev.includes(id));
                const next = Array.from(new Set([...prev, ...sharedPreviewIds]));
                setKitIds(next);
                kitIdsRef.current = next;
                if (authUserRef.current && toMerge.length > 0) {
                  mergeCloudKit(toMerge)
                    .then(({ kit }) => {
                      setCloudKit(kit);
                      setKitIds(kit.abilityIds);
                      kitIdsRef.current = kit.abilityIds;
                    })
                    .catch(() => {
                      setKitIds(prev);
                      kitIdsRef.current = prev;
                      setCopiedNotice('Could not merge shared Kit');
                      window.setTimeout(() => setCopiedNotice(''), 2200);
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
            <div className="fm-item-title">My Kit ({kitItems.length})</div>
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
                  Saved on this device · shareable with one link, no account needed ·{' '}
                  <a href="/account" className="fm-link-subtle">Sign in to sync</a>
                </>
              )}
            </div>
            {kitItems.length > 0 && (
              <div className="fm-kit-items" style={{ marginTop: 'var(--fm-space-2)' }}>
                {kitItems.map((it) => (
                  <button
                    key={it.id}
                    type="button"
                    className="fm-chip"
                    onClick={() => toggleInKit(it.id)}
                    title={`Remove ${it.storefront.displayName}`}
                  >
                    {it.storefront.displayName} ×
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="fm-sheet-actions">
            {copiedNotice && <span className="fm-trust">{copiedNotice}</span>}
            {kitItems.length > 0 && (
              <>
                <button type="button" className="fm-btn-glass" onClick={copyShareableKitLink}>
                  Share kit link
                </button>
                <button
                  type="button"
                  className="fm-btn-primary"
                  onClick={() => setKitInstallOpen(true)}
                >
                  Add {kitItems.length} to {selectedApp}
                </button>
              </>
            )}
          </div>
        </section>
      )}

      {/* Sticky Apple Liquid Glass Filter Bar — multi-select categories & types */}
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

      {/* Subtle Results Meta */}
      <div className="fm-results-meta">
        <span>
          {viewMode === 'trending'
            ? `Top ${leaderboardItems.length} of ${filteredItems.length}`
            : `Showing ${visibleItems.length} of ${filteredItems.length}`}{' '}
          verified {filteredItems.length === 1 ? 'ability' : 'abilities'} · Installing for {selectedApp}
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

      {/* Open-Stage Liquid Glass Gallery or Trending Leaderboard */}
      {viewMode === 'trending' ? (
        <main className="fm-leaderboard" aria-label="Trending abilities leaderboard">
          <div className="fm-leaderboard-head">
            <span className="fm-leaderboard-title">Trending Leaderboard</span>
            <span className="fm-sheet-by">
              Ranked by anonymous 30-day usage (Do Not Track respected) ·{' '}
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
                const official = isOfficialCreator(item.source.repo);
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
                        <span>{creatorLabel(item.source.repo)}</span>
                        {official && <span className="fm-card-official-tag">Official</span>}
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
                      <span className="fm-card-pop">
                        {usageCount >= MIN_POPULARITY_DISPLAY
                          ? `${usageCount} uses`
                          : item.audit.tier === 'featured'
                            ? 'Featured'
                            : 'Rising'}
                      </span>
                      <button
                        type="button"
                        className={`fm-btn-glass${added ? ' is-added' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleInKit(item.id);
                        }}
                      >
                        {added ? 'Added' : 'Get'}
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
              Try another keyword or reset your filters to browse all {items.length} curated abilities.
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
            return (
              <article
                key={item.id}
                className={`fm-plinth fm-plinth-interactive${open ? ' is-open' : ''}`}
                onClick={() => {
                  setSelectedId(item.id);
                  recordAnonymousEvent(item.id, 'view', selectedApp);
                }}
              >
                <div
                  className="fm-stage"
                  style={{ '--fm-stage-glow': stageGlowVar(item.storefront.artifactSeed) } as React.CSSProperties}
                >
                  <div className="fm-artifact">
                    <ArtifactIcon seed={item.storefront.artifactSeed} idSuffix={item.id} />
                  </div>
                </div>

                <div className="fm-caption">
                  <div className="fm-card-creator">
                    <span>{creatorLabel(item.source.repo)}</span>
                    {isOfficialCreator(item.source.repo) && (
                      <span className="fm-card-official-tag">Official</span>
                    )}
                  </div>
                  <h2 className="fm-item-title">
                    <button
                      type="button"
                      className="fm-card-title-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedId(item.id);
                        recordAnonymousEvent(item.id, 'view', selectedApp);
                      }}
                    >
                      {item.storefront.displayName}
                    </button>
                  </h2>
                  <p className="fm-item-tagline">{item.storefront.tagline}</p>
                </div>

                <div className="fm-plinth-foot">
                  <div className="fm-card-meta">
                    <span
                      className="fm-trust"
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
                      Verified
                    </span>
                    {(trendingMap[item.id] ?? 0) >= MIN_POPULARITY_DISPLAY && (
                      <span className="fm-card-pop" title="Anonymous 30-day usage">
                        {trendingMap[item.id]} uses
                      </span>
                    )}
                    <div className="fm-card-logos" aria-label="Compatible platforms">
                      {Object.entries(item.audit.harnessCompat ?? {})
                        .filter(([, s]) => s === 'native')
                        .slice(0, 4)
                        .map(([harness]) => (
                          <span
                            key={harness}
                            className="fm-card-logo-item"
                            title={HARNESS_LABELS[harness] ?? harness}
                          >
                            <PlatformLogo platform={harness} size={12} />
                          </span>
                        ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`fm-btn-glass${added ? ' is-added' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleInKit(item.id);
                    }}
                  >
                    {added ? 'Added' : 'Get'}
                  </button>
                </div>
              </article>
            );
          })
        )}
      </main>
      )}

      {/* Paginated Load-More Bar */}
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

      {/* Frosted Glass Modal Detail Sheet — opens immediately in place */}
      {activeItem && (
        <div
          className="fm-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="fm-modal-title"
          onClick={() => setSelectedId(null)}
        >
          <section
            ref={modalSheetRef}
            tabIndex={-1}
            className="fm-modal-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="fm-btn-icon fm-modal-close"
              aria-label="Close details"
              onClick={() => setSelectedId(null)}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>

            <div className="fm-sheet-header">
              <div
                className="fm-sheet-stage"
                style={{ '--fm-stage-glow': stageGlowVar(activeItem.storefront.artifactSeed) } as React.CSSProperties}
              >
                <div className="fm-artifact">
                  <ArtifactIcon seed={activeItem.storefront.artifactSeed} idSuffix={`sheet-${activeItem.id}`} />
                </div>
              </div>

              <div className="fm-sheet-title-stack">
                <h2 id="fm-modal-title" className="fm-sheet-title">
                  {activeItem.storefront.displayName}
                </h2>
                <div className="fm-sheet-by">
                  By {creatorLabel(activeItem.source.repo)} · {typeLabel(activeItem.type)} · Free &amp; Open ({activeItem.source.license})
                </div>
                <div className="fm-trust-row">
                  <span className="fm-trust">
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
                      <path d="M8 2L13 4v4c0 3.2-2.2 5.5-5 6.5C5.2 13.5 3 11.2 3 8V4l5-2Z" />
                      <path d="M5.8 8.2l1.5 1.5 3.1-3.2" />
                    </svg>
                    Safety &amp; quality verified
                  </span>
                </div>
              </div>
            </div>

            <div
              className="fm-detail-tabs"
              role="tablist"
              aria-label="Ability details"
              onKeyDown={(e) => {
                const order: Array<'overview' | 'security' | 'compat'> = ['overview', 'security', 'compat'];
                const idx = order.indexOf(modalTab);
                if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  const next = order[(idx + 1) % order.length];
                  setModalTab(next);
                  document.getElementById(`fm-modal-tab-${next}`)?.focus();
                } else if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  const next = order[(idx - 1 + order.length) % order.length];
                  setModalTab(next);
                  document.getElementById(`fm-modal-tab-${next}`)?.focus();
                }
              }}
            >
              <button
                id="fm-modal-tab-overview"
                type="button"
                role="tab"
                tabIndex={modalTab === 'overview' ? 0 : -1}
                aria-selected={modalTab === 'overview'}
                aria-controls="fm-modal-panel-overview"
                className={`fm-detail-tab${modalTab === 'overview' ? ' is-active' : ''}`}
                onClick={() => setModalTab('overview')}
              >
                Overview
              </button>
              <button
                id="fm-modal-tab-security"
                type="button"
                role="tab"
                tabIndex={modalTab === 'security' ? 0 : -1}
                aria-selected={modalTab === 'security'}
                aria-controls="fm-modal-panel-security"
                className={`fm-detail-tab${modalTab === 'security' ? ' is-active' : ''}`}
                onClick={() => setModalTab('security')}
              >
                <span>Security scan</span>
                {reportCache[activeItem.id]?.observationCount !== undefined && (
                  <span className="fm-tab-badge">
                    {reportCache[activeItem.id]?.observationCount}
                  </span>
                )}
              </button>
              <button
                id="fm-modal-tab-compat"
                type="button"
                role="tab"
                tabIndex={modalTab === 'compat' ? 0 : -1}
                aria-selected={modalTab === 'compat'}
                aria-controls="fm-modal-panel-compat"
                className={`fm-detail-tab${modalTab === 'compat' ? ' is-active' : ''}`}
                onClick={() => setModalTab('compat')}
              >
                <span>Compatibility</span>
                <span className="fm-tab-badge">
                  {
                    Object.values(activeItem.audit.harnessCompat ?? {}).filter(
                      (s) => s === 'native' || s === 'adapted'
                    ).length
                  }
                  /{Object.keys(activeItem.audit.harnessCompat ?? {}).length}
                </span>
              </button>
            </div>

            {modalTab === 'overview' && (
              <div id="fm-modal-panel-overview" className="fm-sheet-content" role="tabpanel" aria-labelledby="fm-modal-tab-overview">
                <p className="fm-sheet-desc">
                  {activeItem.storefront.plainSummary ?? activeItem.storefront.tagline}
                </p>

                <div className="fm-chips">
                  {activeItem.storefront.highlights.map((chip) => (
                    <span key={chip} className="fm-chip">
                      {chip}
                    </span>
                  ))}
                </div>

                <div className="fm-logo-strip" aria-label="Works with">
                  {Object.entries(activeItem.audit.harnessCompat ?? {})
                    .filter(([, s]) => s === 'native' || s === 'adapted')
                    .map(([harness, state]) => (
                      <span
                        key={harness}
                        className="fm-logo-pill"
                        title={`${HARNESS_LABELS[harness] ?? harness}${state === 'adapted' ? ' (adapted)' : ''}`}
                      >
                        <PlatformLogo platform={harness} size={13} />
                        <span>
                          {HARNESS_LABELS[harness] ?? harness}
                          {state === 'adapted' ? ' · adapted' : ''}
                        </span>
                      </span>
                    ))}
                </div>

                <div className="fm-sheet-foot">
                  <div className="fm-sheet-actions">
                    <button
                      type="button"
                      className={`fm-btn-glass${kitIds.includes(activeItem.id) ? ' is-added' : ''}`}
                      onClick={() => toggleInKit(activeItem.id)}
                    >
                      {kitIds.includes(activeItem.id) ? 'Saved in My Kit' : 'Save to My Kit'}
                    </button>
                    <a href={`/ability/${activeItem.id}`} className="fm-link-subtle">
                      Full page →
                    </a>
                    <a
                      href={`https://github.com/${activeItem.source.repo}/tree/${activeItem.source.commit}${activeItem.source.path ? `/${activeItem.source.path}` : ''}`}
                      target="_blank"
                      rel="noreferrer"
                      className="fm-link-subtle"
                    >
                      Source ↗
                    </a>
                  </div>
                  <span className="fm-trust">Pinned &amp; verified · Remove anytime</span>
                </div>

                <InstallPopover
                  items={[activeItem]}
                  selectedApp={selectedApp}
                  onSelectApp={setSelectedApp}
                  onDownload={(id) => recordAnonymousEvent(id, 'download', selectedApp)}
                />
              </div>
            )}

            {modalTab === 'security' && (
              <div id="fm-modal-panel-security" className="fm-tab-panel" role="tabpanel" aria-labelledby="fm-modal-tab-security">
                {reportLoading && !Object.prototype.hasOwnProperty.call(reportCache, activeItem.id) ? (
                  <div className="fm-scan-card">
                    <div className="fm-sheet-by">Loading NVIDIA SkillSpector report…</div>
                  </div>
                ) : (
                  <SecurityScanPanel
                    report={reportCache[activeItem.id] ?? null}
                    sourceUrl={`https://github.com/${activeItem.source.repo}/tree/${activeItem.source.commit}${activeItem.source.path ? `/${activeItem.source.path}` : ''}`}
                  />
                )}
              </div>
            )}

            {modalTab === 'compat' && (
              <div id="fm-modal-panel-compat" className="fm-tab-panel" role="tabpanel" aria-labelledby="fm-modal-tab-compat">
                <div className="fm-compat-grid">
                  {Object.entries(activeItem.audit.harnessCompat ?? {}).map(([harness, state]) => (
                    <div key={harness} className="fm-compat-card">
                      <div className="fm-compat-logo">
                        <PlatformLogo platform={harness} size={18} />
                      </div>
                      <div className="fm-compat-meta">
                        <div className="fm-compat-name">{HARNESS_LABELS[harness] ?? harness}</div>
                        <div className="fm-compat-status">
                          <span
                            className={`fm-compat-dot${state === 'native' ? ' is-native' : state === 'adapted' ? ' is-adapted' : ''}`}
                            aria-hidden="true"
                          />
                          <span>
                            {state === 'native'
                              ? 'Native'
                              : state === 'adapted'
                                ? 'Adapted'
                                : 'Not supported'}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {/* My Kit Install Popover Modal */}
      {kitInstallOpen && kitItems.length > 0 && (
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
              items={kitItems}
              selectedApp={selectedApp}
              onSelectApp={setSelectedApp}
              onDownload={(id) => recordAnonymousEvent(id, 'download', selectedApp)}
              onClose={() => setKitInstallOpen(false)}
              title={`Install My Kit (${kitItems.length}) for ${selectedApp}`}
            />
          </section>
        </div>
      )}
    </>
  );
}
