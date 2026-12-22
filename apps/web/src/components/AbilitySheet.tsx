import React, { useEffect, useRef, useState } from 'react';
import {
  buildCliCommand,
  buildSourceUrl,
  getPrimaryAction,
  getRemoteMcpUrl,
  isRemoteMcp,
  isSafeActionHref,
  itemHasSkillMd,
  remoteHostBadgeLabel,
  type AiApp,
  type CatalogItem,
  type GrokMode,
} from '../lib/install-actions';
import { buildShortAbilityUrl } from '../lib/short-doc';
import { ArtifactIcon, stageGlowVar } from './ArtifactIcon';
import { SecurityScanPanel, type SecurityReport } from './SecurityScanPanel';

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

function typeDisplayLabel(type: CatalogItem['type']): string {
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
      return 'Team';
    case 'routine':
      return 'Routine';
  }
}

export function ClipboardGlyph() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

export function CheckGlyph() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 6L9 17l-5-5" />
    </svg>
  );
}

export interface AbilitySheetProps {
  item: CatalogItem | null;
  selectedApp: AiApp;
  grokMode?: GrokMode;
  inKit: boolean;
  onClose: () => void;
  onRunPrimary: (item: CatalogItem) => void;
  onToggleKit: (id: string) => void;
  onNotify: (msg: string, sub?: string, uri?: string) => void;
  onDownload?: (id: string) => void;
}

export default function AbilitySheet({
  item,
  selectedApp,
  grokMode = 'cloud',
  inKit,
  onClose,
  onRunPrimary,
  onToggleKit,
  onNotify,
  onDownload,
}: AbilitySheetProps) {
  const [tab, setTab] = useState<'install' | 'details'>('install');
  const [moreOpen, setMoreOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');
  const [scanOpen, setScanOpen] = useState(false);
  const [report, setReport] = useState<SecurityReport | null | undefined>(undefined);
  const [reportLoading, setReportLoading] = useState(false);
  const sheetRef = useRef<HTMLElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const activeItemId = item?.id ?? null;

  useEffect(() => {
    setTab('install');
    setMoreOpen(false);
    setScanOpen(false);
    setReport(undefined);
    setReportLoading(false);
    setCopiedKey('');
  }, [activeItemId]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!activeItemId) return;
    lastFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    sheetRef.current?.focus();

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && sheetRef.current) {
        const focusable = sheetRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (
          e.shiftKey &&
          (document.activeElement === first || document.activeElement === sheetRef.current)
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

  useEffect(() => {
    if (!item || !scanOpen || report !== undefined || isRemoteMcp(item)) return;
    let cancelled = false;
    setReportLoading(true);
    fetch(`/api/v1/abilities/${encodeURIComponent(item.id)}.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled) {
          setReport((data?.securityReport as SecurityReport | undefined) ?? null);
        }
      })
      .catch(() => {
        if (!cancelled) setReport(null);
      })
      .finally(() => {
        if (!cancelled) setReportLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [item, scanOpen, report]);

  if (!item) return null;

  const primary = getPrimaryAction(item, selectedApp, { grokMode, inKit });
  const remote = isRemoteMcp(item);
  const remoteBadge = remoteHostBadgeLabel(item);
  const remoteUrl = getRemoteMcpUrl(item);
  const sourceUrl = buildSourceUrl(item);
  const shortUrl = buildShortAbilityUrl(item.id);
  const cliCmd = buildCliCommand(item, selectedApp, grokMode);
  const hasSkillMd = itemHasSkillMd(item);
  const mcpbHref = item.install?.mcpbUrl ? `/bundles/${encodeURIComponent(item.id)}.mcpb` : null;
  const bundleHref = hasSkillMd
    ? `/bundles/${encodeURIComponent(item.id)}.skill`
    : `/bundles/${encodeURIComponent(item.id)}.zip`;
  const bundleName = hasSkillMd ? `${item.id}.skill` : `${item.id}.zip`;
  const supportedPlatforms = Object.entries(item.audit.harnessCompat ?? {})
    .filter(([, state]) => state === 'native' || state === 'adapted')
    .map(([harness]) => HARNESS_LABELS[harness] ?? harness);

  async function writeClipboard(value: string, key: string, msg: string) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      }
    } catch {
      // Fallback handled by toast URI preview
    }
    setCopiedKey(key);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setCopiedKey((curr) => (curr === key ? '' : curr));
    }, 1400);
    onNotify(msg, '', value);
  }

  function onTabKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = tab === 'install' ? 'details' : 'install';
      setTab(next);
      document.getElementById(`fm-sheet-tab-${next}`)?.focus();
    }
  }

  return (
    <div
      className="fm-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="fm-sheet-modal-title"
      onClick={onClose}
    >
      <section
        ref={sheetRef}
        tabIndex={-1}
        className="fm-modal-sheet fm-sheet-compact"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="fm-sheet-compact-head">
          <div className="fm-sheet-compact-brand">
            <div
              className="fm-sheet-compact-stage"
              style={
                {
                  '--fm-stage-glow': stageGlowVar(item.storefront.artifactSeed),
                } as React.CSSProperties
              }
              aria-hidden="true"
            >
              <ArtifactIcon seed={item.storefront.artifactSeed} idSuffix={`sheet-${item.id}`} />
            </div>
            <div className="fm-sheet-title-stack">
              <h2 id="fm-sheet-modal-title" className="fm-sheet-title">
                {item.storefront.displayName}
              </h2>
              <p className="fm-sheet-compact-sub">{item.storefront.tagline}</p>
            </div>
          </div>
          <button
            type="button"
            className="fm-btn-icon"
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
            >
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>

        <div className="fm-sheet-tabs" role="tablist" aria-label="Ability options" onKeyDown={onTabKeyDown}>
          <button
            id="fm-sheet-tab-install"
            type="button"
            role="tab"
            tabIndex={tab === 'install' ? 0 : -1}
            aria-selected={tab === 'install'}
            aria-controls="fm-sheet-panel-install"
            className="fm-sheet-tab"
            onClick={() => setTab('install')}
          >
            Install options
          </button>
          <button
            id="fm-sheet-tab-details"
            type="button"
            role="tab"
            tabIndex={tab === 'details' ? 0 : -1}
            aria-selected={tab === 'details'}
            aria-controls="fm-sheet-panel-details"
            className="fm-sheet-tab"
            onClick={() => setTab('details')}
          >
            Details &amp; source
          </button>
        </div>

        {tab === 'install' ? (
          <div
            id="fm-sheet-panel-install"
            role="tabpanel"
            aria-labelledby="fm-sheet-tab-install"
            className="fm-sheet-panel"
          >
            {primary.kind === 'open-sheet' ? (
              remoteUrl ? (
                <div className="fm-sheet-connect-box">
                  <div className="fm-option-row">
                    <code>{remoteUrl}</code>
                    <button
                      type="button"
                      className="fm-copy-icon-btn"
                      aria-label="MCP endpoint URL"
                      onClick={() =>
                        writeClipboard(remoteUrl, 'mcp-endpoint', 'Ready to paste endpoint')
                      }
                    >
                      {copiedKey === 'mcp-endpoint' ? <CheckGlyph /> : <ClipboardGlyph />}
                    </button>
                  </div>
                  <p className="fm-sheet-by">
                    Add as Streamable HTTP MCP endpoint in {selectedApp}.
                  </p>
                </div>
              ) : (
                <div className="fm-sheet-connect-box">
                  <div className="fm-option-row">
                    <code>{cliCmd}</code>
                    <button
                      type="button"
                      className="fm-copy-icon-btn"
                      aria-label="Terminal command"
                      onClick={() =>
                        writeClipboard(cliCmd, 'mcp-cli-primary', 'Ready to paste in terminal')
                      }
                    >
                      {copiedKey === 'mcp-cli-primary' ? <CheckGlyph /> : <ClipboardGlyph />}
                    </button>
                  </div>
                  <p className="fm-sheet-by">
                    Local MCP server — run the command above or download the bundle in More options.
                  </p>
                </div>
              )
            ) : (
              <button
                type="button"
                className="fm-btn-primary fm-sheet-focal-cta"
                onClick={() => onRunPrimary(item)}
              >
                {primary.label}
              </button>
            )}

            <div className="fm-disclosure-block">
              <button
                type="button"
                className="fm-disclosure-toggle"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((v) => !v)}
              >
                <span>More options</span>
                <span aria-hidden="true">{moreOpen ? '▴' : '▾'}</span>
              </button>

              {moreOpen && (
                <div className="fm-disclosure-body">
                  <div className="fm-option-row">
                    <code>{shortUrl}</code>
                    <button
                      type="button"
                      className="fm-copy-icon-btn"
                      aria-label="Short link"
                      onClick={() => writeClipboard(shortUrl, 'short-url', 'Ready to paste link')}
                    >
                      {copiedKey === 'short-url' ? <CheckGlyph /> : <ClipboardGlyph />}
                    </button>
                  </div>

                  <div className="fm-option-row">
                    <code>{cliCmd}</code>
                    <button
                      type="button"
                      className="fm-copy-icon-btn"
                      aria-label="Terminal command"
                      onClick={() =>
                        writeClipboard(cliCmd, 'cli-cmd', 'Ready to paste in terminal')
                      }
                    >
                      {copiedKey === 'cli-cmd' ? <CheckGlyph /> : <ClipboardGlyph />}
                    </button>
                  </div>

                  <div className="fm-option-row">
                    <code>{inKit ? 'Saved in My Kit' : 'Save to My Kit for MCP access'}</code>
                    <button
                      type="button"
                      className="fm-btn-mini"
                      onClick={() => onToggleKit(item.id)}
                    >
                      {inKit ? 'Remove' : 'Save'}
                    </button>
                  </div>

                  {mcpbHref && isSafeActionHref(mcpbHref) && (
                    <div className="fm-option-row">
                      <code>{item.id}.mcpb</code>
                      <a
                        href={mcpbHref}
                        download
                        className="fm-btn-mini"
                        onClick={() => onDownload?.(item.id)}
                      >
                        Download
                      </a>
                    </div>
                  )}

                  <div className="fm-option-row">
                    <code>{bundleName}</code>
                    <a
                      href={bundleHref}
                      download
                      className="fm-btn-mini"
                      onClick={() => onDownload?.(item.id)}
                    >
                      Download
                    </a>
                  </div>

                  {selectedApp === 'Claude' && (
                    <div className="fm-option-row">
                      <code>claude-cli://open</code>
                      <a href="claude-cli://open" className="fm-btn-mini">
                        Open CLI
                      </a>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div
            id="fm-sheet-panel-details"
            role="tabpanel"
            aria-labelledby="fm-sheet-tab-details"
            className="fm-sheet-panel"
          >
            <div className="fm-kv-list">
              <div className="fm-kv-row">
                <span className="fm-kv-label">Type</span>
                <span className="fm-kv-value">{typeDisplayLabel(item.type)}</span>
              </div>

              <div className="fm-kv-row">
                <span className="fm-kv-label">{remote ? 'Hosting' : 'Source'}</span>
                <span className="fm-kv-value">
                  {remote && remoteBadge ? (
                    <span className="fm-remote-badge">{remoteBadge}</span>
                  ) : sourceUrl && item.source.repo ? (
                    <a
                      href={sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="fm-text-link"
                    >
                      {item.source.repo}
                      {item.source.commit ? ` @ ${item.source.commit.slice(0, 7)}` : ''} ↗
                    </a>
                  ) : (
                    item.source.repo || 'Skilltome'
                  )}
                </span>
              </div>

              {item.source.license && (
                <div className="fm-kv-row">
                  <span className="fm-kv-label">License</span>
                  <span className="fm-kv-value">{item.source.license}</span>
                </div>
              )}

              <div className="fm-kv-row">
                <span className="fm-kv-label">Short URL</span>
                <span className="fm-kv-value">
                  <a href={`/s/${encodeURIComponent(item.id)}`} className="fm-text-link">
                    /s/{item.id}
                  </a>
                </span>
              </div>

              <div className="fm-kv-row">
                <span className="fm-kv-label">Active protocol</span>
                <span className="fm-kv-value">{primary.meta}</span>
              </div>

              <div className="fm-kv-row">
                <span className="fm-kv-label">Verification</span>
                <span className="fm-kv-value">
                  {remote
                    ? 'Endpoint metadata checked (Remote)'
                    : 'Verified by NVIDIA SkillSpector'}
                </span>
              </div>

              {supportedPlatforms.length > 0 && (
                <div className="fm-kv-row">
                  <span className="fm-kv-label">Works with</span>
                  <span className="fm-kv-value">{supportedPlatforms.join(', ')}</span>
                </div>
              )}
            </div>

            {!remote && (
              <div className="fm-disclosure-block">
                <button
                  type="button"
                  className="fm-disclosure-toggle"
                  aria-expanded={scanOpen}
                  onClick={() => setScanOpen((v) => !v)}
                >
                  <span>Static scan breakdown</span>
                  <span aria-hidden="true">{scanOpen ? '▴' : '▾'}</span>
                </button>
                {scanOpen && (
                  <div className="fm-disclosure-body">
                    {reportLoading ? (
                      <span className="fm-sheet-by">Loading scan report…</span>
                    ) : (
                      <SecurityScanPanel report={report ?? null} sourceUrl={sourceUrl ?? undefined} />
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="fm-sheet-details-foot">
              <a href={`/ability/${encodeURIComponent(item.id)}`} className="fm-text-link">
                Open full page →
              </a>
              <a href="/trust" className="fm-link-subtle">
                Standards
              </a>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
