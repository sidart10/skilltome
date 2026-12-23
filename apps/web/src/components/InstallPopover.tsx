import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  EXTRA_AI_APPS,
  PRIMARY_AI_APPS,
  SKILLTOME_MCP_URL,
  appDisplayLabel,
  appToCliTarget,
  appToQueryParam,
  buildCliCommand,
  buildMcpSnippet,
  getAppCompatState,
  getPrimaryAction,
  getRemoteMcpUrl,
  isMarketplaceListing,
  isRemoteMcp,
  isSafeActionHref,
  itemHasSkillMd,
  nativeConfigMeta,
  typeShortLabel,
  type AiApp,
  type CatalogItem,
} from '../lib/install-actions';
import { shareLink } from '../lib/share';
import { buildShortAbilityUrl } from '../lib/short-doc';
import { CheckGlyph, ClipboardGlyph, DownloadGlyph, ShareGlyph } from './ActionGlyphs';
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
  onNotify?: (message: string, sub?: string, uri?: string) => void;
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
  onNotify,
  title,
}: InstallPopoverProps) {
  const [localApp, setLocalApp] = useState<AiApp>(selectedApp);
  const [moreAppsOpen, setMoreAppsOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string>('');
  const [shareState, setShareState] = useState<'' | 'shared' | 'copied'>('');
  const [showMoreOptions, setShowMoreOptions] = useState(false);
  const moreAppsWrapRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const shareTimerRef = useRef<number | null>(null);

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
      if (shareTimerRef.current !== null) window.clearTimeout(shareTimerRef.current);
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
  const isCliFirstApp =
    activeApp === 'Antigravity' ||
    activeApp === 'Codex' ||
    activeApp === 'Grok Build' ||
    activeApp === 'VS Code';
  const showDevCliRow =
    isCliFirstApp &&
    !isVerifiedExternalLink &&
    !singleRemoteUrl &&
    !singleIsMarketplace &&
    !(primaryItem && primaryItem.type === 'mcp' && !singleMcpbHref);
  const singleCompatState =
    isSingle && primaryItem ? getAppCompatState(primaryItem, activeApp) : 'native';
  const isUnsupportedOnApp = Boolean(
    isSingle && primaryItem && singleCompatState === 'unsupported'
  );
  const showGrokBlueprintLink = Boolean(
    isSingle &&
      primaryItem &&
      !isUnsupportedOnApp &&
      activeApp === 'Grokbot' &&
      !isVerifiedExternalLink &&
      !singleRemoteUrl &&
      !singleIsMarketplace &&
      primaryItem.type !== 'mcp'
  );

  async function handleShareAbility() {
    if (!primaryItem) return;
    const origin =
      typeof window !== 'undefined' &&
      (window.location.protocol === 'https:' || window.location.protocol === 'http:') &&
      (window.location.hostname === 'skilltome.xyz' || window.location.hostname.endsWith('.skilltome.xyz'))
        ? window.location.origin
        : 'https://skilltome.xyz';
    const url = `${origin}/ability/${encodeURIComponent(primaryItem.id)}`;
    const result = await shareLink({
      title: primaryItem.storefront.displayName,
      text: primaryItem.storefront.tagline,
      url,
    });
    if (result === 'shared') {
      setShareState('shared');
      if (shareTimerRef.current !== null) window.clearTimeout(shareTimerRef.current);
      shareTimerRef.current = window.setTimeout(() => setShareState(''), 1800);
      onNotify?.('Shared ability', primaryItem.storefront.displayName);
    } else if (result === 'copied') {
      setShareState('copied');
      if (shareTimerRef.current !== null) window.clearTimeout(shareTimerRef.current);
      shareTimerRef.current = window.setTimeout(() => setShareState(''), 1800);
      onNotify?.('Share link ready', 'Paste anywhere to share this ability', url);
    } else if (result === 'unavailable') {
      onNotify?.('Share link', 'Open CLI command & short link below to grab the URL', url);
    }
  }

  const { stepOne, stepTwo } = ((): { stepOne: string; stepTwo: string } => {
    if (!isSingle || !primaryItem) {
      return {
        stepOne: 'Download individual bundles or save the Kit to access via Skilltome MCP.',
        stepTwo: 'Or run the CLI sync command below to install everything at once.',
      };
    }

    if (singleIsMarketplace) {
      return {
        stepOne: isVerifiedExternalLink
          ? `Open "${singleAction?.label}" above to add it directly from the vendor's marketplace.`
          : 'Switch to a supported platform tab above to open this listing in its native marketplace.',
        stepTwo: 'Pointer-only listing hosted directly by the vendor — nothing is downloaded locally.',
      };
    }

    if (primaryItem.type === 'mcp' && singleRemoteUrl) {
      if (activeApp === 'Claude') {
        return {
          stepOne: 'Claude Desktop / Claude.ai: open Settings → Connectors and paste the HTTPS endpoint above.',
          stepTwo: 'Claude Code CLI: run the CLI command below to write it into .mcp.json.',
        };
      }
      if (activeApp === 'ChatGPT') {
        return {
          stepOne: 'Open ChatGPT → Settings → Apps & Connectors → Create and paste the HTTPS endpoint above.',
          stepTwo: 'Runs remotely over HTTPS — no local files or terminal needed.',
        };
      }
      if (activeApp === 'Grokbot') {
        return {
          stepOne: 'Open Grok Bot → Connect apps and paste the HTTPS endpoint above.',
          stepTwo: 'Runs remotely in the cloud — no local install needed.',
        };
      }
      return {
        stepOne: isVerifiedExternalLink
          ? `Tap "${singleAction?.label}" above or add the HTTPS endpoint to ${nativeMeta.configFile}.`
          : `Paste the HTTPS endpoint above into ${nativeMeta.configFile}.`,
        stepTwo: 'Or open CLI command & short link below to configure it automatically.',
      };
    }

    if (primaryItem.type === 'mcp' && !singleRemoteUrl) {
      if (activeApp === 'Claude') {
        return {
          stepOne: singleMcpbHref
            ? 'Download the .mcpb bundle above and double-click it to install in Claude Desktop.'
            : 'Run the CLI command above for Claude Code (configures .mcp.json).',
          stepTwo: 'Claude Desktop uses claude_desktop_config.json · Claude Code uses .mcp.json.',
        };
      }
      if (activeApp === 'ChatGPT' || activeApp === 'Grokbot') {
        return {
          stepOne: 'Local MCP servers run on your computer — cloud chat apps only connect to remote HTTPS MCP endpoints.',
          stepTwo: 'Run the CLI command above on your machine, or Save to My Kit to keep track of it.',
        };
      }
      return {
        stepOne: `Run the CLI command above to configure this server in ${nativeMeta.configFile}.`,
        stepTwo: 'Verify your setup anytime with npx skilltome doctor.',
      };
    }

    if (activeApp === 'Claude') {
      if (claudePluginCmd) {
        return {
          stepOne: 'Claude Code: run the official plugin command above.',
          stepTwo: 'Claude Desktop / Claude.ai: Save to My Kit and connect Skilltome MCP once in Settings → Connectors.',
        };
      }
      if (singleHasSkillMd) {
        return {
          stepOne: 'Claude Desktop / Claude.ai: tap Download .skill and upload it in Settings → Capabilities → Skills (or Save to My Kit with Skilltome MCP).',
          stepTwo: 'Claude Code CLI: open CLI command below to install into .agents/skills/ & .claude/skills/.',
        };
      }
      return {
        stepOne: 'Save to My Kit and connect Skilltome MCP once in Claude Settings → Connectors, or tap Download .zip.',
        stepTwo: 'Claude Code CLI: open CLI command below to install locally.',
      };
    }

    if (activeApp === 'ChatGPT') {
      if (isVerifiedExternalLink) {
        return {
          stepOne: `Tap "${singleAction?.label}" above to open directly in ChatGPT.`,
          stepTwo: 'Or Save to My Kit for instant access via your Skilltome connector.',
        };
      }
      return {
        stepOne: `Connect ${SKILLTOME_MCP_URL}/personal once in ChatGPT Settings → Apps & Connectors, then Save to My Kit.`,
        stepTwo: 'Or open the short link below to paste the instructions directly into a ChatGPT chat or Custom GPT.',
      };
    }

    if (isUnsupportedOnApp) {
      const kindWord = typeShortLabel(primaryItem.type).toLowerCase();
      if (activeApp === 'Grokbot') {
        return {
          stepOne: `Grok Bot runs cloud Bots, Plugins, Remote MCP connectors, and Routines rather than standalone ${kindWord}s.`,
          stepTwo: 'Browse Grokbot above to add official Bots & Plugins directly in one tap — no My Kit needed.',
        };
      }
      return {
        stepOne: `This ${kindWord} isn't built for ${activeLabel}.`,
        stepTwo: `Switch to a supported platform tab above or browse ${activeLabel} abilities.`,
      };
    }

    if (activeApp === 'Grokbot') {
      if (isVerifiedExternalLink) {
        return {
          stepOne: `Tap "${singleAction?.label}" above to add directly in Grok Bot.`,
          stepTwo: `Or connect ${SKILLTOME_MCP_URL}/personal in Connect apps to load saved Kit items.`,
        };
      }
      return {
        stepOne: 'Community MIT blueprint on GitHub (not listed on x.ai/bot). Tap "Open blueprint ↗" to view or paste into Grok Bot.',
        stepTwo: `Or Save to My Kit to load via Skilltome personal MCP (${SKILLTOME_MCP_URL}/personal).`,
      };
    }

    if (isVerifiedExternalLink) {
      return {
        stepOne: `Tap "${singleAction?.label}" above to open the native ${activeLabel} install dialog.`,
        stepTwo: `Or install locally into ${nativeMeta.skillsDir} via CLI.`,
      };
    }
    return {
      stepOne: `Run the CLI command above to install into ${nativeMeta.skillsDir} (or Save to My Kit for Skilltome MCP).`,
      stepTwo: 'Check installation and updates anytime with npx skilltome doctor.',
    };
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
            {isUnsupportedOnApp
              ? `Not supported on ${activeLabel} · Switch apps above`
              : `Tailored for ${activeLabel} · Removable anytime`}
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
        {isSingle && primaryItem && isUnsupportedOnApp ? (
          <div className="fm-sheet-actions">
            <a
              href={`/?app=${appToQueryParam(activeApp)}`}
              className="fm-btn-primary"
            >
              {activeApp === 'Grokbot'
                ? 'Browse Grokbot Bots & Plugins →'
                : `Browse ${activeLabel} abilities →`}
            </a>

            <button
              type="button"
              className="fm-btn-glass"
              onClick={handleShareAbility}
            >
              <ShareGlyph />
              <span>
                {shareState === 'shared'
                  ? 'Shared ✓'
                  : shareState === 'copied'
                    ? 'Link ready ✓'
                    : 'Share'}
              </span>
            </button>
          </div>
        ) : isSingle && primaryItem && singleAction ? (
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

            {showDevCliRow && (
              <div className="fm-option-row" style={{ flex: '1 1 260px' }}>
                <code>{cliCommand}</code>
                <button
                  type="button"
                  className="fm-copy-icon-btn"
                  aria-label="Terminal command"
                  onClick={() => writeClipboard(cliCommand, 'dev-cli-primary')}
                >
                  {copiedKey === 'dev-cli-primary' ? <CheckGlyph /> : <ClipboardGlyph />}
                </button>
              </div>
            )}

            {showGrokBlueprintLink && (
              <a
                href={`/s/${encodeURIComponent(primaryItem.id)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="fm-btn-primary"
              >
                Open blueprint ↗
              </a>
            )}

            {onToggleKit && !singleIsMarketplace && (
              <button
                type="button"
                className={
                  !isVerifiedExternalLink &&
                  singleAction.kind !== 'download' &&
                  !singleRemoteUrl &&
                  !claudePluginCmd &&
                  !showDevCliRow &&
                  !showGrokBlueprintLink &&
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
                  !showDevCliRow &&
                  !showGrokBlueprintLink &&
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

            <button
              type="button"
              className="fm-btn-glass"
              onClick={handleShareAbility}
            >
              <ShareGlyph />
              <span>
                {shareState === 'shared'
                  ? 'Shared ✓'
                  : shareState === 'copied'
                    ? 'Link ready ✓'
                    : 'Share'}
              </span>
            </button>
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

      {!isUnsupportedOnApp && (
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
      )}
    </div>
  );
}

export default InstallPopover;
