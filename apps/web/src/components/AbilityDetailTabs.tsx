import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  addCloudKitItem,
  fetchCloudKit,
  fetchMe,
  removeCloudKitItem,
  type AuthUser,
} from '../lib/api';
import ActionToast, { type ToastNotice } from './ActionToast';
import { CompatGrid, HostedNoticeCard } from './AbilityInfoPanels';
import { InstallPopover } from './InstallPopover';
import { PlatformLogo } from './PlatformLogo';
import { SecurityScanPanel, type SecurityReport } from './SecurityScanPanel';
import {
  ALL_AI_APPS,
  formatCompatPills,
  getAppCompatState,
  isMarketplaceListing,
  isRemoteMcp,
  marketplaceHostBadgeLabel,
  remoteHostBadgeLabel,
  type AiApp,
  type CatalogItem,
} from '../lib/install-actions';

type TabId = 'overview' | 'security' | 'compat';

const KIT_STORAGE_KEY = 'skilltome-my-kit';

function readLocalKitIds(): string[] {
  try {
    const raw = localStorage.getItem(KIT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeLocalKitIds(ids: string[]) {
  try {
    if (ids.length === 0) localStorage.removeItem(KIT_STORAGE_KEY);
    else localStorage.setItem(KIT_STORAGE_KEY, JSON.stringify(ids));
  } catch {}
}

export function AbilityDetailTabs({
  item,
  securityReport = null,
  observationCount = 0,
  sourceUrl,
  tags = [],
}: {
  item: CatalogItem;
  securityReport?: SecurityReport | null;
  observationCount?: number;
  sourceUrl: string;
  tags?: string[];
}) {
  const [tab, setTab] = useState<TabId>('overview');
  const [lazyReport, setLazyReport] = useState<SecurityReport | null>(securityReport);
  const [reportLoading, setReportLoading] = useState(false);
  const [inKit, setInKit] = useState(false);
  const [toastNotice, setToastNotice] = useState<ToastNotice | null>(null);
  const inKitRef = useRef(false);
  const authUserRef = useRef<AuthUser | null>(null);
  const toggleSeqRef = useRef(0);

  const notify = useCallback((message: string, sub?: string, uri?: string) => {
    setToastNotice({ message, sub, uri });
  }, []);
  const dismissToast = useCallback(() => setToastNotice(null), []);

  useEffect(() => {
    inKitRef.current = inKit;
  }, [inKit]);

  useEffect(() => {
    let cancelled = false;
    setInKit(readLocalKitIds().includes(item.id));

    fetchMe()
      .then((me) => {
        if (cancelled) return;
        authUserRef.current = me.user;
        if (!me.user) {
          setInKit(readLocalKitIds().includes(item.id));
          return;
        }
        fetchCloudKit()
          .then((kit) => {
            if (!cancelled) setInKit(kit.abilityIds.includes(item.id));
          })
          .catch(() => {});
      })
      .catch(() => {});

    const onAuthChanged = (e: Event) => {
      const nextUser = ((e as CustomEvent<{ user?: AuthUser | null }>).detail?.user) ?? null;
      authUserRef.current = nextUser;
      if (!nextUser) {
        setInKit(readLocalKitIds().includes(item.id));
        return;
      }
      fetchCloudKit()
        .then((kit) => {
          if (!cancelled) setInKit(kit.abilityIds.includes(item.id));
        })
        .catch(() => {});
    };

    const onKitUpdated = () => {
      if (!authUserRef.current) {
        setInKit(readLocalKitIds().includes(item.id));
      }
    };

    const onStorage = (e: StorageEvent) => {
      if (e.key === KIT_STORAGE_KEY && !authUserRef.current) {
        setInKit(readLocalKitIds().includes(item.id));
      }
    };

    window.addEventListener('skilltome-auth-changed', onAuthChanged);
    window.addEventListener('skilltome-kit-updated', onKitUpdated);
    window.addEventListener('storage', onStorage);
    return () => {
      cancelled = true;
      window.removeEventListener('skilltome-auth-changed', onAuthChanged);
      window.removeEventListener('skilltome-kit-updated', onKitUpdated);
      window.removeEventListener('storage', onStorage);
    };
  }, [item.id]);

  const handleToggleKit = useCallback((id: string) => {
    const activeUser = authUserRef.current;
    const seq = ++toggleSeqRef.current;
    const adding = !inKitRef.current;
    inKitRef.current = adding;
    setInKit(adding);

    if (!activeUser) {
      const current = readLocalKitIds();
      const next = adding
        ? Array.from(new Set([...current, id]))
        : current.filter((x) => x !== id);
      writeLocalKitIds(next);
      window.dispatchEvent(
        new CustomEvent('skilltome-kit-updated', { detail: { count: next.length } })
      );
      notify(
        adding ? 'Saved to My Kit on this device' : 'Removed from My Kit',
        adding ? 'Sign in on Account to sync across Claude & ChatGPT MCP' : undefined
      );
      return;
    }

    const op = adding ? addCloudKitItem(id) : removeCloudKitItem(id);
    op.then((updated) => {
      if (seq !== toggleSeqRef.current || authUserRef.current?.id !== activeUser.id) return;
      const saved = updated.abilityIds.includes(id);
      inKitRef.current = saved;
      setInKit(saved);
      window.dispatchEvent(
        new CustomEvent('skilltome-kit-updated', { detail: { count: updated.abilityIds.length } })
      );
      notify(
        saved ? 'Saved to Cloud Kit' : 'Removed from Cloud Kit',
        saved ? 'Ready in connected Skilltome MCP apps' : undefined
      );
    }).catch(() => {
      if (seq !== toggleSeqRef.current || authUserRef.current?.id !== activeUser.id) return;
      inKitRef.current = !adding;
      setInKit(!adding);
      notify('Could not sync Kit', 'Please try again');
    });
  }, [notify]);

  const compatPills = formatCompatPills(item.audit.harnessCompat);
  const supportedPills = compatPills.filter(
    (p) => p.state === 'native' || p.state === 'adapted'
  );
  const obsCount = lazyReport?.observationCount ?? observationCount;
  const remote = isRemoteMcp(item);
  const remoteBadge = remoteHostBadgeLabel(item);
  const hostedListing = isMarketplaceListing(item);
  const listingBadge = marketplaceHostBadgeLabel(item);
  const isHostedOnly = remote || hostedListing;
  const defaultSelectedApp: AiApp =
    ALL_AI_APPS.find((app) => getAppCompatState(item, app) === 'native') ??
    ALL_AI_APPS.find((app) => getAppCompatState(item, app) === 'adapted') ??
    'Claude';

  useEffect(() => {
    if (tab !== 'security' || lazyReport || isHostedOnly) return;
    let cancelled = false;
    setReportLoading(true);
    fetch(`/api/v1/abilities/${encodeURIComponent(item.id)}.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.securityReport) {
          setLazyReport(data.securityReport as SecurityReport);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setReportLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab, lazyReport, item.id, isHostedOnly]);

  const tabOrder: TabId[] = ['overview', 'security', 'compat'];
  const onTabKeyDown = (e: React.KeyboardEvent) => {
    const idx = tabOrder.indexOf(tab);
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = tabOrder[(idx + 1) % tabOrder.length];
      setTab(next);
      document.getElementById(`fm-tab-${next}`)?.focus();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = tabOrder[(idx - 1 + tabOrder.length) % tabOrder.length];
      setTab(next);
      document.getElementById(`fm-tab-${next}`)?.focus();
    }
  };

  return (
    <div className="fm-tabs-shell">
      <div className="fm-detail-tabs" role="tablist" aria-label="Ability details" onKeyDown={onTabKeyDown}>
        <button
          id="fm-tab-overview"
          type="button"
          role="tab"
          tabIndex={tab === 'overview' ? 0 : -1}
          aria-selected={tab === 'overview'}
          aria-controls="fm-panel-overview"
          className={`fm-detail-tab${tab === 'overview' ? ' is-active' : ''}`}
          onClick={() => setTab('overview')}
        >
          Overview
        </button>
        <button
          id="fm-tab-security"
          type="button"
          role="tab"
          tabIndex={tab === 'security' ? 0 : -1}
          aria-selected={tab === 'security'}
          aria-controls="fm-panel-security"
          className={`fm-detail-tab${tab === 'security' ? ' is-active' : ''}`}
          onClick={() => setTab('security')}
        >
          <span>{isHostedOnly ? 'Hosting' : 'Security scan'}</span>
          {!isHostedOnly && (
            <span className="fm-tab-badge">
              {obsCount === 0 ? 'Clean' : `${obsCount} ${obsCount === 1 ? 'flag' : 'flags'}`}
            </span>
          )}
        </button>
        <button
          id="fm-tab-compat"
          type="button"
          role="tab"
          tabIndex={tab === 'compat' ? 0 : -1}
          aria-selected={tab === 'compat'}
          aria-controls="fm-panel-compat"
          className={`fm-detail-tab${tab === 'compat' ? ' is-active' : ''}`}
          onClick={() => setTab('compat')}
        >
          <span>Compatibility</span>
          <span className="fm-tab-badge">
            {supportedPills.length}/{compatPills.length}
          </span>
        </button>
      </div>

      {tab === 'overview' && (
        <div id="fm-panel-overview" className="fm-tab-panel" role="tabpanel" aria-labelledby="fm-tab-overview">
          <p className="fm-sheet-desc">{item.storefront.plainSummary ?? item.storefront.tagline}</p>

          <InstallPopover
            items={[item]}
            selectedApp={defaultSelectedApp}
            inKit={inKit}
            onToggleKit={handleToggleKit}
            onNotify={notify}
          />

          <div className="fm-chips">
            {item.storefront.highlights.map((chip) => (
              <span key={chip} className="fm-chip">
                {chip}
              </span>
            ))}
          </div>

          {tags.length > 0 && (
            <div className="fm-sheet-by">Tags: {tags.map((t) => `#${t}`).join('  ')}</div>
          )}

          {supportedPills.length > 0 && (
            <div className="fm-logo-strip" aria-label="Supported platforms">
              {supportedPills.map((pill) => (
                <span
                  key={pill.key}
                  className="fm-logo-pill"
                  title={`${pill.label}: ${pill.state === 'native' ? 'Native support' : 'Adapted'}`}
                >
                  <PlatformLogo platform={pill.key} size={13} />
                  <span>{pill.label}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'security' && (
        <div id="fm-panel-security" className="fm-tab-panel" role="tabpanel" aria-labelledby="fm-tab-security">
          {hostedListing && listingBadge ? (
            <HostedNoticeCard
              badge={listingBadge}
              message={`Hosted on ${item.source.vendor || 'Official'} Marketplace. Pointer-only listing; runtime and prompts are hosted directly by the vendor and are not source-scanned.`}
            />
          ) : remote && remoteBadge ? (
            <HostedNoticeCard
              badge={remoteBadge}
              message="Remote hosted MCP endpoint. Runtime code is hosted externally by the vendor and is not source-scanned."
            />
          ) : reportLoading && !lazyReport ? (
            <div className="fm-scan-card">
              <div className="fm-sheet-by">Loading NVIDIA SkillSpector report…</div>
            </div>
          ) : (
            <SecurityScanPanel report={lazyReport} sourceUrl={sourceUrl} />
          )}
        </div>
      )}

      {tab === 'compat' && (
        <div id="fm-panel-compat" className="fm-tab-panel" role="tabpanel" aria-labelledby="fm-tab-compat">
          <CompatGrid pills={compatPills} />
        </div>
      )}

      <ActionToast notice={toastNotice} onDismiss={dismissToast} />
    </div>
  );
}

export default AbilityDetailTabs;
