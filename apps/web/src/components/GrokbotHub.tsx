import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addCloudKitItem,
  fetchCloudKit,
  fetchMe,
  mergeCloudKit,
  removeCloudKitItem,
  type AuthUser,
} from '../lib/api';
import {
  getPrimaryAction,
  isRemoteMcp,
  isSafeActionHref,
  remoteHostBadgeLabel,
  typeShortLabel,
  type CatalogItem,
  type GrokMode,
} from '../lib/install-actions';
import AbilitySheet from './AbilitySheet';
import AccountControl from './AccountControl';
import ActionToast, { type ToastNotice } from './ActionToast';
import { ArtifactIcon, stageGlowVar } from './ArtifactIcon';
import { SkilltomeMark } from './SkilltomeMark';

const STORAGE_KEY = 'skilltome-my-kit';
const PAGE_SIZE = 12;
const TELEMETRY_EVENT_URL = 'https://mcp.skilltome.xyz/api/v1/telemetry/event';

function recordAnonymousEvent(abilityId: string, eventType: string, platform: string) {
  try {
    if (typeof navigator !== 'undefined' && navigator.doNotTrack === '1') return;
    fetch(TELEMETRY_EVENT_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ abilityId, eventType, platform: platform.toLowerCase() }),
      keepalive: true,
    }).catch(() => {});
  } catch {}
}

const GROK_CATEGORIES = [
  { key: 'all', label: 'All' },
  { key: 'skill', label: 'Skills' },
  { key: 'plugin', label: 'Plugins' },
  { key: 'mcp', label: 'MCP' },
  { key: 'agent', label: 'Agents' },
  { key: 'team', label: 'Teams' },
  { key: 'routine', label: 'Routines' },
] as const;

export interface StarterKitStrip {
  slug: string;
  name: string;
  tagline: string;
  abilityIds: string[];
}

function grokCompatRank(item: CatalogItem): number {
  const compat = item.audit.harnessCompat ?? {};
  const cloud = compat['grok-bot'];
  const cli = compat['grok-build'];
  const legacy = compat['grokbot'];
  if (cloud === 'native' || cli === 'native' || legacy === 'native') return 2;
  if (cloud === 'adapted' || cli === 'adapted' || legacy === 'adapted') return 1;
  return 0;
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

export default function GrokbotHub({
  items: itemsProp,
  initialItems,
  totalCount: _totalCount,
  indexUrl,
  starterKit,
}: {
  items?: CatalogItem[];
  initialItems?: CatalogItem[];
  totalCount?: number;
  indexUrl?: string;
  starterKit: StarterKitStrip | null;
}) {
  const [catalogItems, setCatalogItems] = useState<CatalogItem[]>(
    () => itemsProp ?? initialItems ?? []
  );
  const [catalogLoaded, setCatalogLoaded] = useState<boolean>(
    () => Boolean(itemsProp || !indexUrl)
  );
  const [indexFailed, setIndexFailed] = useState(false);
  const items = catalogItems;
  const catalogItemsRef = useRef<CatalogItem[]>(catalogItems);
  const catalogLoadedRef = useRef<boolean>(catalogLoaded);
  const indexFailedRef = useRef<boolean>(indexFailed);
  const pendingMergeUserRef = useRef<AuthUser | null>(null);
  const pendingGuestIdsRef = useRef<string[]>([]);
  catalogItemsRef.current = catalogItems;
  catalogLoadedRef.current = catalogLoaded;
  indexFailedRef.current = indexFailed;
  const [grokMode, setGrokMode] = useState<GrokMode>('cloud');
  const [category, setCategory] = useState<string>('all');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [kitIds, setKitIds] = useState<string[]>([]);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authResolved, setAuthResolved] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [toastNotice, setToastNotice] = useState<ToastNotice | null>(null);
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
    (id: string) => recordAnonymousEvent(id, 'download', grokMode === 'cli' ? 'grok-build' : 'grok-bot'),
    [grokMode]
  );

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

  // Mount-only hydration so live guest toggles are never overwritten when index resolves
  useEffect(() => {
    const attrTheme = document.documentElement.getAttribute('data-theme');
    if (attrTheme === 'dark' || attrTheme === 'light') {
      setTheme(attrTheme);
    } else if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      setTheme('dark');
    }

    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const valid = parsed.filter((id) => typeof id === 'string');
          setKitIds(valid);
          kitIdsRef.current = valid;
        }
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (!catalogLoaded) return;
    const validIds = new Set(items.map((i) => i.id));
    setKitIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [items, catalogLoaded]);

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
        setKitIds(synced.abilityIds);
        kitIdsRef.current = synced.abilityIds;
        try {
          localStorage.removeItem(STORAGE_KEY);
        } catch {}
      } catch {
        // Keep local state if session lookup fails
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
        setKitIds(kit.abilityIds);
        kitIdsRef.current = kit.abilityIds;
        try {
          localStorage.removeItem(STORAGE_KEY);
        } catch {}
      })
      .catch(() => {});
  }, [catalogLoaded, indexFailed]);

  useEffect(() => {
    if (!authResolved || (!catalogLoaded && !indexFailed) || authUser) return;
    try {
      if (kitIds.length === 0) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, JSON.stringify(kitIds));
    } catch {}
  }, [kitIds, authUser, authResolved, catalogLoaded, indexFailed]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [category, grokMode]);

  const sortedItems = useMemo(() => {
    return [...items].sort(
      (a, b) =>
        grokCompatRank(b) - grokCompatRank(a) ||
        b.audit.craftScore - a.audit.craftScore
    );
  }, [items]);

  const filteredItems = useMemo(() => {
    if (category === 'all') return sortedItems;
    return sortedItems.filter((item) => item.type === category);
  }, [sortedItems, category]);

  const visibleItems = useMemo(
    () => filteredItems.slice(0, visibleCount),
    [filteredItems, visibleCount]
  );

  const activeItem = useMemo(
    () => (selectedId ? items.find((i) => i.id === selectedId) ?? null : null),
    [items, selectedId]
  );

  const starterAllSaved = Boolean(
    starterKit &&
      starterKit.abilityIds.length > 0 &&
      starterKit.abilityIds.every((id) => kitIds.includes(id))
  );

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
    if (adding) recordAnonymousEvent(id, 'kit_add', grokMode === 'cli' ? 'grok-build' : 'grok-bot');
    setKitIds((prev) =>
      adding ? Array.from(new Set([...prev, id])) : prev.filter((x) => x !== id)
    );
    if (activeUser) {
      const op = adding ? addCloudKitItem(id) : removeCloudKitItem(id);
      op.then((updated) => {
        if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
        if (seq !== toggleSeqRef.current) return;
        setKitIds(updated.abilityIds);
        kitIdsRef.current = updated.abilityIds;
      }).catch(() => {
        if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
        setKitIds((prev) =>
          adding ? prev.filter((x) => x !== id) : Array.from(new Set([...prev, id]))
        );
        notify('Could not sync Kit');
      });
    }
  }

  function saveStarterKit() {
    if (!starterKit || starterKit.abilityIds.length === 0) return;
    const activeUser = authUserRef.current;
    const activeSyncGen = syncGenRef.current;
    const seq = ++toggleSeqRef.current;
    const prev = [...kitIdsRef.current];
    const next = Array.from(new Set([...prev, ...starterKit.abilityIds]));
    setKitIds(next);
    kitIdsRef.current = next;
    if (activeUser) {
      mergeCloudKit(starterKit.abilityIds)
        .then(({ kit }) => {
          if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
          if (seq !== toggleSeqRef.current) return;
          setKitIds(kit.abilityIds);
          kitIdsRef.current = kit.abilityIds;
          notify(`Saved ${starterKit.name}`, `${starterKit.abilityIds.length} items ready in My Kit`);
        })
        .catch(() => {
          if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
          setKitIds(prev);
          kitIdsRef.current = prev;
          notify('Could not save Starter Kit');
        });
    } else {
      notify(`Saved ${starterKit.name}`, `${starterKit.abilityIds.length} items saved on this device`);
    }
  }

  function runPrimaryAction(item: CatalogItem) {
    const inKit = kitIdsRef.current.includes(item.id);
    const action = getPrimaryAction(item, 'Grokbot', { grokMode, inKit });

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

  return (
    <>
      <header className="fm-nav">
        <a href="/" className="fm-brand">
          <SkilltomeMark size={18} />
          <span>skilltome</span>
        </a>

        <nav className="fm-nav-links" aria-label="Primary">
          <a href="/" className="fm-nav-link">
            Explore
          </a>
          <a href="/grokbot" className="fm-nav-link is-active" aria-current="page">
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

          <a href="/account" className="fm-btn-glass">
            <span>My Kit</span>
            <span className="fm-bag-count">{kitIds.length}</span>
          </a>
        </div>
      </header>

      <main className="fm-grok-shell">
        <section className="fm-grok-hero">
          <h1 className="fm-h1">Grokbot</h1>
          <p className="fm-sub">Skills, routines, and apps — ready in one click.</p>
        </section>

        <div className="fm-grok-controls">
          <div className="fm-segmented" role="group" aria-label="Grok mode">
            <button
              type="button"
              className="fm-seg-btn"
              aria-pressed={grokMode === 'cloud'}
              onClick={() => setGrokMode('cloud')}
            >
              Grok Bot
            </button>
            <button
              type="button"
              className="fm-seg-btn"
              aria-pressed={grokMode === 'cli'}
              onClick={() => setGrokMode('cli')}
            >
              Grok Build CLI
            </button>
          </div>

          <div className="fm-grok-pills" role="group" aria-label="Filter by type">
            {GROK_CATEGORIES.map((c) => (
              <button
                key={c.key}
                type="button"
                className="fm-grok-pill"
                aria-pressed={category === c.key}
                onClick={() => setCategory(c.key)}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>

        <div className="fm-grok-grid" aria-label="Grokbot abilities">
          {visibleItems.length === 0 ? (
            <div className="fm-empty">
              <p className="fm-item-title">No {category === 'routine' ? 'routines' : 'items'} published yet.</p>
              <p className="fm-item-tagline" style={{ marginTop: 'var(--fm-space-2)' }}>
                Switch back to All to browse skills, plugins, MCP servers, agents, and teams.
              </p>
              <button
                type="button"
                className="fm-btn-glass"
                style={{ marginTop: 'var(--fm-space-4)' }}
                onClick={() => setCategory('all')}
              >
                Show all
              </button>
            </div>
          ) : (
            visibleItems.map((item) => {
              const inKit = kitIds.includes(item.id);
              const action = getPrimaryAction(item, 'Grokbot', { grokMode, inKit });
              const remote = isRemoteMcp(item);
              const remoteBadge = remoteHostBadgeLabel(item);
              return (
                <article key={item.id} className="fm-grok-card">
                  <div className="fm-grok-card-top">
                    <div className="fm-clean-card-copy">
                      <span className="fm-grok-eyebrow">
                        {typeShortLabel(item.type)}
                      </span>
                      <h2 className="fm-grok-card-title">
                        <button
                          type="button"
                          className="fm-card-title-btn"
                          onClick={() => {
                            setSelectedId(item.id);
                            recordAnonymousEvent(item.id, 'view', grokMode === 'cli' ? 'grok-build' : 'grok-bot');
                          }}
                        >
                          {item.storefront.displayName}
                        </button>
                      </h2>
                      <p className="fm-grok-card-tagline">{item.storefront.tagline}</p>
                    </div>
                    <div
                      className="fm-grok-medallion"
                      style={{ '--fm-stage-glow': stageGlowVar(item.storefront.artifactSeed) } as React.CSSProperties}
                      aria-hidden="true"
                    >
                      <ArtifactIcon seed={item.storefront.artifactSeed} idSuffix={`gb-${item.id}`} />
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
                      {remote && remoteBadge && (
                        <span className="fm-remote-badge">{remoteBadge}</span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="fm-btn-more"
                      aria-label={`More options for ${item.storefront.displayName}`}
                      onClick={() => setSelectedId(item.id)}
                    >
                      ···
                    </button>
                  </div>
                </article>
              );
            })
          )}
        </div>

        {visibleCount < filteredItems.length && (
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

        {starterKit && (
          <section className="fm-starter-strip" aria-label="Daily Grokbot Starter Kit">
            <div className="fm-starter-strip-copy">
              <strong>{starterKit.name}</strong>
              <span>{starterKit.tagline}</span>
            </div>
            <div className="fm-sheet-actions">
              <a
                href={`/kit?id=${encodeURIComponent(starterKit.slug)}`}
                className="fm-text-link"
              >
                View kit →
              </a>
              <button
                type="button"
                className={`fm-btn-action${starterAllSaved ? ' is-saved' : ''}`}
                onClick={saveStarterKit}
              >
                {starterAllSaved ? 'Saved ✓' : 'Save Kit'}
              </button>
            </div>
          </section>
        )}
      </main>

      <AbilitySheet
        item={activeItem}
        selectedApp="Grokbot"
        grokMode={grokMode}
        inKit={activeItem ? kitIds.includes(activeItem.id) : false}
        onClose={handleCloseSheet}
        onRunPrimary={runPrimaryAction}
        onToggleKit={toggleInKit}
        onNotify={notify}
        onDownload={handleDownloadEvent}
      />

      <ActionToast notice={toastNotice} onDismiss={handleDismissToast} />
    </>
  );
}
