import React, { useEffect, useState } from 'react';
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

          <InstallPopover items={[item]} selectedApp={defaultSelectedApp} />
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
    </div>
  );
}

export default AbilityDetailTabs;
