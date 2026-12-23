import React, { useEffect, useState } from 'react';
import { InstallPopover } from './InstallPopover';
import { PlatformLogo } from './PlatformLogo';
import { SecurityScanPanel, type SecurityReport } from './SecurityScanPanel';
import { isRemoteMcp, remoteHostBadgeLabel, type CatalogItem } from '../lib/install-actions';

const HARNESS_LABELS: Record<string, string> = {
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
  codex: 'Codex',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  'gemini-cli': 'Gemini CLI',
  'copilot-cli': 'Copilot CLI',
  grokbot: 'Grokbot',
  'grok-bot': 'Grok Bot',
  'grok-build': 'Grok Build CLI',
};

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

  const compatEntries = Object.entries(item.audit.harnessCompat ?? {});
  const supportedEntries = compatEntries.filter(
    ([, state]) => state === 'native' || state === 'adapted'
  );
  const obsCount = lazyReport?.observationCount ?? observationCount;
  const remote = isRemoteMcp(item);
  const remoteBadge = remoteHostBadgeLabel(item);

  useEffect(() => {
    if (tab !== 'security' || lazyReport || remote) return;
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
  }, [tab, lazyReport, item.id, remote]);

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
          <span>{remote ? 'Hosting' : 'Security scan'}</span>
          {!remote && <span className="fm-tab-badge">{obsCount === 0 ? 'Clean' : `${obsCount} ${obsCount === 1 ? 'flag' : 'flags'}`}</span>}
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
            {supportedEntries.length}/{compatEntries.length}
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

          {supportedEntries.length > 0 && (
            <div className="fm-logo-strip" aria-label="Supported platforms">
              {supportedEntries.map(([harness, state]) => (
                <span
                  key={harness}
                  className="fm-logo-pill"
                  title={`${HARNESS_LABELS[harness] ?? harness} — ${state === 'native' ? 'Native support' : 'Adapted'}`}
                >
                  <PlatformLogo platform={harness} size={13} />
                  <span>{HARNESS_LABELS[harness] ?? harness}</span>
                </span>
              ))}
            </div>
          )}

          <InstallPopover items={[item]} selectedApp="Claude" />
        </div>
      )}

      {tab === 'security' && (
        <div id="fm-panel-security" className="fm-tab-panel" role="tabpanel" aria-labelledby="fm-tab-security">
          {remote && remoteBadge ? (
            <div className="fm-scan-card">
              <div className="fm-scan-head">
                <div>
                  <div className="fm-item-title">{remoteBadge}</div>
                  <div className="fm-sheet-by">
                    Remote hosted MCP endpoint — runtime code is hosted externally by the vendor and is not source-scanned.
                  </div>
                </div>
                <span className="fm-remote-badge">{remoteBadge}</span>
              </div>
            </div>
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
          <div className="fm-compat-grid">
            {compatEntries.map(([harness, state]) => (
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
    </div>
  );
}

export default AbilityDetailTabs;
