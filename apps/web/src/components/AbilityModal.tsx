import React, { useEffect, useRef, useState } from 'react';
import {
  buildSourceUrl,
  creatorLabelFromRepo,
  formatCompatPills,
  getListingUrl,
  isMarketplaceListing,
  isRemoteMcp,
  marketplaceHostBadgeLabel,
  remoteHostBadgeLabel,
  typeShortLabel,
  type AiApp,
  type CatalogItem,
} from '../lib/install-actions';
import { getCachedAbilityDetail, prefetchAbilityDetail } from '../lib/ability-cache';
import { CompatGrid, HostedNoticeCard } from './AbilityInfoPanels';
import { ArtifactIcon, stageGlowVar } from './ArtifactIcon';
import { InstallPopover } from './InstallPopover';
import { SecurityScanPanel, type SecurityReport } from './SecurityScanPanel';

type DetailTab = 'details' | 'security' | 'compat';

export interface AbilityModalProps {
  item: CatalogItem | null;
  selectedApp: AiApp;
  onSelectApp: (app: AiApp) => void;
  inKit: boolean;
  onClose: () => void;
  onToggleKit: (id: string) => void;
  onDownload?: (id: string) => void;
  onNotify?: (message: string, sub?: string, uri?: string) => void;
}

export default function AbilityModal({
  item,
  selectedApp,
  onSelectApp,
  inKit,
  onClose,
  onToggleKit,
  onDownload,
  onNotify,
}: AbilityModalProps) {
  const [tab, setTab] = useState<DetailTab>('details');
  const [detailAbility, setDetailAbility] = useState<CatalogItem | null>(null);
  const [report, setReport] = useState<SecurityReport | null | undefined>(undefined);
  const [detailLoading, setDetailLoading] = useState(false);
  const modalRef = useRef<HTMLElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const activeItemId = item?.id ?? null;

  useEffect(() => {
    setTab('details');
    if (!activeItemId) {
      setDetailAbility(null);
      setReport(undefined);
      setDetailLoading(false);
      return;
    }
    const cached = getCachedAbilityDetail(activeItemId);
    if (cached) {
      setDetailAbility(cached.ability);
      setReport(cached.securityReport);
      setDetailLoading(false);
      return;
    }
    setDetailAbility(null);
    setReport(undefined);
    let cancelled = false;
    setDetailLoading(true);
    prefetchAbilityDetail(activeItemId)
      .then((entry) => {
        if (cancelled) return;
        if (entry?.ability) {
          setDetailAbility(entry.ability);
        }
        setReport(entry?.securityReport ?? null);
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeItemId]);

  useEffect(() => {
    if (!activeItemId) return;
    lastFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    modalRef.current?.focus();

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && modalRef.current) {
        const focusable = modalRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (
          e.shiftKey &&
          (document.activeElement === first || document.activeElement === modalRef.current)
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
  }, [activeItemId]);

  if (!item) return null;

  const merged: CatalogItem = detailAbility
    ? {
        ...item,
        ...detailAbility,
        install: {
          ...(detailAbility.install ?? {}),
          ...(item.install ?? {}),
        },
        storefront: {
          ...item.storefront,
          ...detailAbility.storefront,
          highlights:
            detailAbility.storefront.highlights?.length > 0
              ? detailAbility.storefront.highlights
              : item.storefront.highlights,
        },
      }
    : item;

  const remote = isRemoteMcp(merged);
  const remoteBadge = remoteHostBadgeLabel(merged);
  const hostedListing = isMarketplaceListing(merged);
  const listingBadge = marketplaceHostBadgeLabel(merged);
  const hostedBadge = remoteBadge ?? listingBadge;
  const listingUrl = getListingUrl(merged);
  const isHostedOnly = remote || hostedListing;
  const sourceUrl = buildSourceUrl(merged);
  const compatPills = formatCompatPills(merged.audit.harnessCompat);
  const supportedCount = compatPills.filter((p) => p.state !== 'unsupported').length;
  const creator = creatorLabelFromRepo(merged.source.repo);
  const tags = merged.storefront.tags ?? [];

  const tabOrder: DetailTab[] = ['details', 'security', 'compat'];
  function onTabKeyDown(e: React.KeyboardEvent) {
    const idx = tabOrder.indexOf(tab);
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = tabOrder[(idx + 1) % tabOrder.length];
      setTab(next);
      document.getElementById(`fm-modal-tab-${next}`)?.focus();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = tabOrder[(idx - 1 + tabOrder.length) % tabOrder.length];
      setTab(next);
      document.getElementById(`fm-modal-tab-${next}`)?.focus();
    }
  }

  return (
    <div
      className="fm-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="fm-ability-modal-title"
      onClick={onClose}
    >
      <section
        ref={modalRef}
        tabIndex={-1}
        className="fm-modal-sheet fm-ability-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="fm-btn-icon fm-modal-close"
          aria-label="Close"
          onClick={onClose}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>

        <div className="fm-sheet-header">
          <div
            className="fm-sheet-stage"
            style={
              { '--fm-stage-glow': stageGlowVar(merged.storefront.artifactSeed) } as React.CSSProperties
            }
          >
            <div className="fm-artifact">
              <ArtifactIcon seed={merged.storefront.artifactSeed} idSuffix={`modal-${merged.id}`} />
            </div>
          </div>

          <div className="fm-sheet-title-stack">
            <div className="fm-starter-badges">
              <span className="fm-chip">{typeShortLabel(merged.type)}</span>
              {isHostedOnly && hostedBadge ? (
                <span className="fm-remote-badge">{hostedBadge}</span>
              ) : (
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
                  Verified
                </span>
              )}
            </div>
            <h2 id="fm-ability-modal-title" className="fm-sheet-title">
              {merged.storefront.displayName}
            </h2>
            <p className="fm-sheet-by">
              {isHostedOnly && hostedBadge ? hostedBadge : creator}
              {merged.source.license ? ` · ${merged.source.license}` : ''}
              {merged.audit.craftScore ? ` · Craft ${merged.audit.craftScore}/100` : ''}
            </p>
          </div>
        </div>

        <div className="fm-sheet-content">
          <p className="fm-sheet-desc">
            {merged.storefront.plainSummary ?? merged.storefront.tagline}
          </p>

          {merged.storefront.highlights.length > 0 && (
            <div className="fm-chips">
              {merged.storefront.highlights.map((chip) => (
                <span key={chip} className="fm-chip">
                  {chip}
                </span>
              ))}
            </div>
          )}

          <InstallPopover
            items={[merged]}
            selectedApp={selectedApp}
            onSelectApp={onSelectApp}
            inKit={inKit}
            onToggleKit={onToggleKit}
            onDownload={onDownload}
            onNotify={onNotify}
          />

          <div
            className="fm-detail-tabs"
            role="tablist"
            aria-label="Ability details"
            onKeyDown={onTabKeyDown}
          >
            <button
              id="fm-modal-tab-details"
              type="button"
              role="tab"
              tabIndex={tab === 'details' ? 0 : -1}
              aria-selected={tab === 'details'}
              aria-controls="fm-modal-panel-details"
              className={`fm-detail-tab${tab === 'details' ? ' is-active' : ''}`}
              onClick={() => setTab('details')}
            >
              Details &amp; source
            </button>
            <button
              id="fm-modal-tab-security"
              type="button"
              role="tab"
              tabIndex={tab === 'security' ? 0 : -1}
              aria-selected={tab === 'security'}
              aria-controls="fm-modal-panel-security"
              className={`fm-detail-tab${tab === 'security' ? ' is-active' : ''}`}
              onClick={() => setTab('security')}
            >
              <span>{isHostedOnly ? 'Hosting' : 'Security scan'}</span>
              {!isHostedOnly && report && (
                <span className="fm-tab-badge">
                  {report.observationCount === 0
                    ? 'Clean'
                    : `${report.observationCount} ${report.observationCount === 1 ? 'flag' : 'flags'}`}
                </span>
              )}
            </button>
            <button
              id="fm-modal-tab-compat"
              type="button"
              role="tab"
              tabIndex={tab === 'compat' ? 0 : -1}
              aria-selected={tab === 'compat'}
              aria-controls="fm-modal-panel-compat"
              className={`fm-detail-tab${tab === 'compat' ? ' is-active' : ''}`}
              onClick={() => setTab('compat')}
            >
              <span>Compatibility</span>
              <span className="fm-tab-badge">
                {supportedCount}/{compatPills.length}
              </span>
            </button>
          </div>

          {tab === 'details' && (
            <div
              id="fm-modal-panel-details"
              role="tabpanel"
              aria-labelledby="fm-modal-tab-details"
              className="fm-tab-panel"
            >
              <div className="fm-kv-list">
                <div className="fm-kv-row">
                  <span className="fm-kv-label">
                    {hostedListing ? 'Listing' : remote ? 'Hosting' : 'Source'}
                  </span>
                  <span className="fm-kv-value">
                    {hostedListing && listingUrl ? (
                      <a
                        href={listingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="fm-text-link"
                      >
                        {listingBadge ?? listingUrl} ↗
                      </a>
                    ) : remote && remoteBadge ? (
                      remoteBadge
                    ) : sourceUrl && merged.source.repo ? (
                      <a
                        href={sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="fm-text-link"
                      >
                        {merged.source.repo}
                        {merged.source.commit ? ` @ ${merged.source.commit.slice(0, 7)}` : ''} ↗
                      </a>
                    ) : (
                      merged.source.repo || 'Skilltome'
                    )}
                  </span>
                </div>

                {merged.source.license && (
                  <div className="fm-kv-row">
                    <span className="fm-kv-label">License</span>
                    <span className="fm-kv-value">{merged.source.license}</span>
                  </div>
                )}

                <div className="fm-kv-row">
                  <span className="fm-kv-label">Short link</span>
                  <span className="fm-kv-value">
                    <a href={`/s/${encodeURIComponent(merged.id)}`} className="fm-text-link">
                      /s/{merged.id}
                    </a>
                  </span>
                </div>

                {tags.length > 0 && (
                  <div className="fm-kv-row">
                    <span className="fm-kv-label">Tags</span>
                    <span className="fm-kv-value">{tags.map((t) => `#${t}`).join('  ')}</span>
                  </div>
                )}
              </div>

              <div className="fm-sheet-details-foot">
                <a href={`/ability/${encodeURIComponent(merged.id)}`} className="fm-text-link">
                  Open full page →
                </a>
                <a href="/trust" className="fm-link-subtle">
                  Standards
                </a>
              </div>
            </div>
          )}

          {tab === 'security' && (
            <div
              id="fm-modal-panel-security"
              role="tabpanel"
              aria-labelledby="fm-modal-tab-security"
              className="fm-tab-panel"
            >
              {hostedListing && listingBadge ? (
                <HostedNoticeCard
                  badge={listingBadge}
                  message={`Hosted on ${merged.source.vendor || 'Official'} Marketplace. Pointer-only listing; runtime and prompts are hosted directly by the vendor and are not source-scanned.`}
                />
              ) : remote && remoteBadge ? (
                <HostedNoticeCard
                  badge={remoteBadge}
                  message="Remote hosted MCP endpoint. Runtime code is hosted externally by the vendor and is not source-scanned."
                />
              ) : detailLoading && report === undefined ? (
                <div className="fm-scan-card">
                  <div className="fm-sheet-by">Loading NVIDIA SkillSpector report…</div>
                </div>
              ) : (
                <SecurityScanPanel report={report ?? null} sourceUrl={sourceUrl ?? undefined} />
              )}
            </div>
          )}

          {tab === 'compat' && (
            <div
              id="fm-modal-panel-compat"
              role="tabpanel"
              aria-labelledby="fm-modal-tab-compat"
              className="fm-tab-panel"
            >
              <CompatGrid pills={compatPills} />
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
