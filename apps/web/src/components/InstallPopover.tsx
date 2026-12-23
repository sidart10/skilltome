import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  EXTRA_AI_APPS,
  PRIMARY_AI_APPS,
  SKILLTOME_MCP_URL,
  appDisplayLabel,
  appToCliTarget,
  buildCliCommand,
  buildMcpSnippet,
  getPrimaryAction,
  getRemoteMcpUrl,
  isMarketplaceListing,
  isRemoteMcp,
  isSafeActionHref,
  itemHasSkillMd,
  nativeConfigMeta,
  type AiApp,
  type CatalogItem,
} from '../lib/install-actions';
import { buildShortAbilityUrl } from '../lib/short-doc';
import { CheckGlyph, ClipboardGlyph, DownloadGlyph } from './ActionGlyphs';
import { PlatformLogo } from './PlatformLogo';

export const AI_APPS = ['Claude', 'ChatGPT', 'Antigravity', 'Codex', 'Grokbot'] as const;
export type { AiApp };
export { EXTRA_AI_APPS, appToCliTarget };

const TELEMETRY_EVENT_URL = 'https://mcp.skilltome.xyz/api/v1/telemetry/event';

function emitDownloadTelemetry(abilityId: string, app: AiApp) {
  try {
    if (typeof navigator !== 'undefined' && navigator.doNotTrack === '1') return;
    fetch(TELEMETRY_EVENT_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        abilityId,
        eventType: 'download',
        platform: app.toLowerCase(),
      }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Ignore telemetry network errors
  }
}

export interface InstallPopoverProps {
  items: CatalogItem[];
  selectedApp: AiApp;
  onSelectApp?: (app: AiApp) => void;
  onClose?: () => void;
  onDownload?: (id: string) => void;
  inKit?: boolean;
  onToggleKit?: (id: string) => void;
  title?: string;
}

export function InstallPopover({
  items,
  selectedApp,
  onSelectApp,
  onClose,
  onDownload,
  inKit = false,
  onToggleKit,
  title,
}: InstallPopoverProps) {
  const [localApp, setLocalApp] = useState<AiApp>(selectedApp);
  const [moreAppsOpen, setMoreAppsOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string>('');
  const [showMoreOptions, setShowMoreOptions] = useState(false);
  const moreAppsWrapRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  const activeApp: AiApp = onSelectApp ? selectedApp : localApp;
  const activeLabel = appDisplayLabel(activeApp);
  const handleSelectApp = (app: AiApp) => {
    setMoreAppsOpen(false);
    if (onSelectApp) onSelectApp(app);
    else setLocalApp(app);
  };
  const handleDownload = (id: string) => {
    if (onDownload) onDownload(id);
    else emitDownloadTelemetry(id, activeApp);
  };

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!moreAppsOpen) return;
    function onPointerDown(e: MouseEvent) {
      if (moreAppsWrapRef.current && !moreAppsWrapRef.current.contains(e.target as Node)) {
        setMoreAppsOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMoreAppsOpen(false);
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [moreAppsOpen]);

  const isSingle = items.length === 1;
  const primaryItem = items[0] ?? null;
  const isExtraActive = (EXTRA_AI_APPS as readonly string[]).includes(activeApp);

  const cliCommand = useMemo(() => {
    if (isSingle && primaryItem) return buildCliCommand(primaryItem, activeApp);
    const ids = items.map((i) => i.id).join(' ');
    const target = appToCliTarget(activeApp);
    return `npx skilltome add ${ids}${target === 'auto' ? '' : ` --agent ${target}`}`;
  }, [items, isSingle, primaryItem, activeApp]);

  const mcpSnippet = useMemo(() => buildMcpSnippet(items, activeApp), [items, activeApp]);
  const singleAction = useMemo(
    () => (isSingle && primaryItem ? getPrimaryAction(primaryItem, activeApp, { inKit }) : null),
    [isSingle, primaryItem, activeApp, inKit]
  );

  async function writeClipboard(text: string, key: string) {
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? '' : current));
      }, 1400);
    } catch {
      // Clipboard blocked or unavailable
    }
  }

  if (items.length === 0) return null;

  const nativeMeta = nativeConfigMeta(activeApp);
  const singleHasSkillMd = primaryItem ? itemHasSkillMd(primaryItem) : false;
  const singleIsMarketplace = primaryItem ? isMarketplaceListing(primaryItem) : false;
  const singleIsRemote = primaryItem ? isRemoteMcp(primaryItem) : false;
  const claudePluginCmd =
    activeApp === 'Claude' && primaryItem?.install?.marketplaceIds?.['claude-official']
      ? buildCliCommand(primaryItem, 'Claude')
      : null;
  const showArchiveButton =
    !singleIsMarketplace &&
    !singleIsRemote &&
    activeApp !== 'Grokbot' &&
    activeApp !== 'ChatGPT';
  const singleMcpbHref = primaryItem?.install?.mcpbUrl
    ? `/bundles/${encodeURIComponent(primaryItem.id)}.mcpb`
    : null;
  const singleRemoteUrl = primaryItem ? getRemoteMcpUrl(primaryItem) : null;
  const isVerifiedExternalLink =
    Boolean(
      singleAction &&
        (singleAction.kind === 'external-link' || singleAction.kind === 'deeplink') &&
        singleAction.href &&
        isSafeActionHref(singleAction.href)
    );
  const showGrokCliRow =
    activeApp === 'Grok Build' &&
    !isVerifiedExternalLink &&
    !singleRemoteUrl &&
    !singleIsMarketplace &&
    !(primaryItem && primaryItem.type === 'mcp' && !singleMcpbHref);

  const stepOne = (() => {
    if (singleIsMarketplace) {
      return isVerifiedExternalLink
        ? `Click "${singleAction?.label}" above to open the native marketplace dialog and add it.`
        : `Switch to a supported platform tab above to open this listing in its native marketplace.`;
    }
    if (activeApp === 'Grokbot') {
      if (singleRemoteUrl) return 'Open Grok Bot → Connect apps and paste the remote MCP endpoint above.';
      if (isVerifiedExternalLink) return `Click "${singleAction?.label}" above to add this directly inside Grok Bot.`;
      return 'Open official Grok Bot links above, or connect Skilltome personal MCP once to load saved items.';
    }
    if (activeApp === 'ChatGPT') {
      if (isVerifiedExternalLink) return `Click "${singleAction?.label}" above to open it directly in ChatGPT.`;
      if (singleRemoteUrl) return 'Add the remote MCP endpoint under ChatGPT Settings → Connectors.';
      return 'Save to My Kit and connect your personal Skilltome MCP endpoint once for instant access.';
    }
    if (activeApp === 'Claude') {
      if (singleMcpbHref) return 'Download the .mcpb bundle and double-click it to install in Claude Desktop.';
      if (claudePluginCmd) return 'Run the official Claude Code plugin command above, or save it to My Kit.';
      if (singleHasSkillMd) return 'Save to My Kit for Skilltome MCP, or drop the .skill file into Claude Skills.';
      return 'Save to My Kit to load via Skilltome MCP, or download the archive below.';
    }
    if (activeApp === 'Grok Build') {
      if (isVerifiedExternalLink) return `Use "${singleAction?.label}" above or install via CLI in CLI command & short link.`;
      if (singleRemoteUrl) return 'Use the verified Grok Build (Cursor) link above or run grok mcp add.';
      return `Run the CLI command above to install into ${nativeMeta.skillsDir} (shared with Cursor).`;
    }
    if (isVerifiedExternalLink) {
      return `Click "${singleAction?.label}" above to open the native ${activeLabel} install dialog.`;
    }
    return `Local skills live in ${nativeMeta.skillsDir}. Save to My Kit for instant MCP access.`;
  })();

  const stepTwo = (() => {
    if (singleIsMarketplace) {
      return 'Pointer-only listing hosted directly by the vendor. Nothing is downloaded locally.';
    }
    if (activeApp === 'Grokbot') {
      return `Personal MCP endpoint: ${SKILLTOME_MCP_URL}/personal`;
    }
    if (activeApp === 'Claude') {
      return `Local MCP config file: ${nativeMeta.configFile}.`;
    }
    return `MCP config file: ${nativeMeta.configFile}.`;
  })();

  return (
    <div className="fm-install-panel" role="region" aria-label={`Install for ${activeLabel}`}>
      <div className="fm-install-head">
        <div>
          <div className="fm-install-title">
            {title ??
              (isSingle
                ? `Add to ${activeLabel}`
                : `Add ${items.length} abilities to ${activeLabel}`)}
          </div>
          <div className="fm-sheet-by">
            Tailored for {activeLabel} · Removable anytime
          </div>
        </div>

        <div className="fm-install-head-actions">
          <a href="/setup" className="fm-link-subtle">
            Setup guide →
          </a>
          {onClose && (
            <button
              type="button"
              className="fm-btn-icon"
              aria-label="Close install options"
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
          )}
        </div>
      </div>

      <div className="fm-more-apps-wrap" ref={moreAppsWrapRef}>
        <div className="fm-install-apps" role="group" aria-label="Switch AI app">
          {PRIMARY_AI_APPS.map((app) => (
            <button
              key={app}
              type="button"
              className="fm-pill-tab"
              aria-pressed={activeApp === app}
              onClick={() => handleSelectApp(app)}
            >
              <PlatformLogo platform={app} size={13} />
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
          <span>{isExtraActive ? activeLabel : 'More apps'}</span>
          <span aria-hidden="true">▾</span>
        </button>

        {moreAppsOpen && (
          <div className="fm-more-apps-menu" role="menu">
            {EXTRA_AI_APPS.map((app) => (
              <button
                key={app}
                type="button"
                role="menuitemradio"
                aria-checked={activeApp === app}
                className="fm-more-apps-item"
                onClick={() => handleSelectApp(app)}
              >
                <span className="fm-dd-label">{appDisplayLabel(app)}</span>
                {activeApp === app && <span aria-hidden="true">✓</span>}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="fm-install-body">
        {isSingle && primaryItem && singleAction ? (
          <div className="fm-sheet-actions">
            {isVerifiedExternalLink && singleAction.href && (
              <a
                href={singleAction.href}
                target={singleAction.kind === 'external-link' ? '_blank' : undefined}
                rel={singleAction.kind === 'external-link' ? 'noopener noreferrer' : undefined}
                className="fm-btn-primary"
              >
                {singleAction.label}
              </a>
            )}

            {singleAction.kind === 'download' &&
              singleAction.href &&
              isSafeActionHref(singleAction.href) && (
                <a
                  href={singleAction.href}
                  download
                  className="fm-btn-primary"
                  onClick={() => handleDownload(primaryItem.id)}
                >
                  {singleAction.label}
                </a>
              )}

            {singleRemoteUrl && !isVerifiedExternalLink && (
              <div className="fm-option-row" style={{ flex: '1 1 260px' }}>
                <code>{singleRemoteUrl}</code>
                <button
                  type="button"
                  className="fm-copy-icon-btn"
                  aria-label="MCP endpoint URL"
                  onClick={() => writeClipboard(singleRemoteUrl, 'mcp-url')}
                >
                  {copiedKey === 'mcp-url' ? <CheckGlyph /> : <ClipboardGlyph />}
                </button>
              </div>
            )}

            {primaryItem.type === 'mcp' && !singleRemoteUrl && !singleMcpbHref && (
              <div className="fm-option-row" style={{ flex: '1 1 260px' }}>
                <code>{cliCommand}</code>
                <button
                  type="button"
                  className="fm-copy-icon-btn"
                  aria-label="Terminal command"
                  onClick={() => writeClipboard(cliCommand, 'cli-primary')}
                >
                  {copiedKey === 'cli-primary' ? <CheckGlyph /> : <ClipboardGlyph />}
                </button>
              </div>
            )}

            {claudePluginCmd && !isVerifiedExternalLink && (
              <div className="fm-option-row" style={{ flex: '1 1 260px' }}>
                <code>{claudePluginCmd}</code>
                <button
                  type="button"
                  className="fm-copy-icon-btn"
                  aria-label="Official Claude plugin command"
                  onClick={() => writeClipboard(claudePluginCmd, 'claude-plugin-cmd')}
                >
                  {copiedKey === 'claude-plugin-cmd' ? <CheckGlyph /> : <ClipboardGlyph />}
                </button>
              </div>
            )}

            {showGrokCliRow && (
              <div className="fm-option-row" style={{ flex: '1 1 260px' }}>
                <code>{cliCommand}</code>
                <button
                  type="button"
                  className="fm-copy-icon-btn"
                  aria-label="Terminal command"
                  onClick={() => writeClipboard(cliCommand, 'grok-cli-primary')}
                >
                  {copiedKey === 'grok-cli-primary' ? <CheckGlyph /> : <ClipboardGlyph />}
                </button>
              </div>
            )}

            {onToggleKit && !singleIsMarketplace && (
              <button
                type="button"
                className={
                  !isVerifiedExternalLink &&
                  singleAction.kind !== 'download' &&
                  !singleRemoteUrl &&
                  !claudePluginCmd &&
                  !showGrokCliRow &&
                  !(primaryItem.type === 'mcp' && !singleMcpbHref)
                    ? 'fm-btn-primary'
                    : 'fm-btn-glass'
                }
                onClick={() => onToggleKit(primaryItem.id)}
              >
                {inKit ? 'Saved in My Kit ✓' : 'Save to My Kit'}
              </button>
            )}

            {singleMcpbHref &&
              isSafeActionHref(singleMcpbHref) &&
              singleAction.kind !== 'download' && (
                <a
                  href={singleMcpbHref}
                  download
                  className="fm-btn-glass"
                  onClick={() => handleDownload(primaryItem.id)}
                >
                  Install .mcpb
                </a>
              )}

            {showArchiveButton &&
              (() => {
                const archiveIsPrimary =
                  !isVerifiedExternalLink &&
                  singleAction.kind !== 'download' &&
                  !singleRemoteUrl &&
                  !claudePluginCmd &&
                  !showGrokCliRow &&
                  !(primaryItem.type === 'mcp' && !singleMcpbHref) &&
                  !onToggleKit;
                const cls = archiveIsPrimary ? 'fm-btn-primary' : 'fm-btn-glass';
                return singleHasSkillMd ? (
                  <a
                    href={`/bundles/${encodeURIComponent(primaryItem.id)}.skill`}
                    download
                    className={cls}
                    onClick={() => handleDownload(primaryItem.id)}
                  >
                    <DownloadGlyph />
                    <span>Download .skill</span>
                  </a>
                ) : (
                  <a
                    href={`/bundles/${encodeURIComponent(primaryItem.id)}.zip`}
                    download
                    className={cls}
                    onClick={() => handleDownload(primaryItem.id)}
                  >
                    <DownloadGlyph />
                    <span>Download .zip</span>
                  </a>
                );
              })()}
          </div>
        ) : (
          <div className="fm-install-bundle-list">
            {items.map((item) => {
              const itemIsMarketplace = isMarketplaceListing(item);
              const itemIsRemote = isRemoteMcp(item);
              const rowAction = getPrimaryAction(item, activeApp, { inKit: true });
              const rowHasSafeLink =
                (rowAction.kind === 'external-link' || rowAction.kind === 'deeplink') &&
                rowAction.href &&
                isSafeActionHref(rowAction.href);
              const canDownloadForApp =
                !itemIsMarketplace &&
                !itemIsRemote &&
                activeApp !== 'Grokbot' &&
                activeApp !== 'ChatGPT';
              const canSkill = itemHasSkillMd(item);
              const href = canSkill
                ? `/bundles/${encodeURIComponent(item.id)}.skill`
                : `/bundles/${encodeURIComponent(item.id)}.zip`;
              return (
                <div key={item.id} className="fm-install-bundle-row">
                  <span className="fm-install-bundle-name">{item.storefront.displayName}</span>
                  <div className="fm-sheet-actions">
                    {rowHasSafeLink && rowAction.href ? (
                      <a
                        href={rowAction.href}
                        target={rowAction.kind === 'external-link' ? '_blank' : undefined}
                        rel={rowAction.kind === 'external-link' ? 'noopener noreferrer' : undefined}
                        className="fm-btn-mini"
                      >
                        {itemIsMarketplace ? 'Open ↗' : rowAction.label}
                      </a>
                    ) : itemIsRemote ? (
                      <span className="fm-remote-badge">Remote MCP</span>
                    ) : canDownloadForApp ? (
                      <a
                        href={href}
                        download
                        className="fm-btn-mini"
                        onClick={() => handleDownload(item.id)}
                      >
                        {canSkill ? '.skill' : '.zip'}
                      </a>
                    ) : (
                      <span className="fm-remote-badge">In Kit</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <ol className="fm-install-steps">
          <li>
            <span className="fm-step-num">1</span>
            <span>{stepOne}</span>
          </li>
          <li>
            <span className="fm-step-num">2</span>
            <span>{stepTwo}</span>
          </li>
        </ol>
      </div>

      <div className="fm-disclosure-block">
        <button
          type="button"
          className="fm-disclosure-toggle"
          aria-expanded={showMoreOptions}
          onClick={() => setShowMoreOptions((v) => !v)}
        >
          <span>{singleIsMarketplace ? 'More options' : 'CLI command & short link'}</span>
          <span aria-hidden="true">{showMoreOptions ? '▴' : '▾'}</span>
        </button>

        {showMoreOptions && (
          <div className="fm-disclosure-body">
            {isSingle && primaryItem && (
              <div className="fm-option-row">
                <code>{buildShortAbilityUrl(primaryItem.id)}</code>
                <button
                  type="button"
                  className="fm-copy-icon-btn"
                  aria-label="Short link"
                  onClick={() =>
                    writeClipboard(buildShortAbilityUrl(primaryItem.id), 'short-url')
                  }
                >
                  {copiedKey === 'short-url' ? <CheckGlyph /> : <ClipboardGlyph />}
                </button>
              </div>
            )}

            {!singleIsMarketplace && (
              <div className="fm-option-row">
                <code>{cliCommand}</code>
                <button
                  type="button"
                  className="fm-copy-icon-btn"
                  aria-label="Terminal command"
                  onClick={() => writeClipboard(cliCommand, 'cli-cmd')}
                >
                  {copiedKey === 'cli-cmd' ? <CheckGlyph /> : <ClipboardGlyph />}
                </button>
              </div>
            )}

            {!singleIsMarketplace &&
              isSingle &&
              primaryItem &&
              !showArchiveButton &&
              !singleIsRemote && (
                <div className="fm-option-row">
                  <a
                    href={`/bundles/${encodeURIComponent(primaryItem.id)}.${singleHasSkillMd ? 'skill' : 'zip'}`}
                    download
                    className="fm-text-link"
                    onClick={() => handleDownload(primaryItem.id)}
                  >
                    Download .{singleHasSkillMd ? 'skill' : 'zip'} archive
                  </a>
                </div>
              )}

            {!singleIsMarketplace && activeApp !== 'Grokbot' && (singleRemoteUrl || !isSingle) && (
              <>
                <div className="fm-option-row">
                  <code>{nativeMeta.configFile}</code>
                  <button
                    type="button"
                    className="fm-copy-icon-btn"
                    aria-label={mcpSnippet.label}
                    onClick={() => writeClipboard(mcpSnippet.code, 'mcp-snippet')}
                  >
                    {copiedKey === 'mcp-snippet' ? <CheckGlyph /> : <ClipboardGlyph />}
                  </button>
                </div>
                <pre className="fm-code-block fm-install-pre">{mcpSnippet.code}</pre>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default InstallPopover;
