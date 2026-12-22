import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  EXTRA_AI_APPS,
  PRIMARY_AI_APPS,
  appToCliTarget,
  buildCliCommand,
  buildMcpSnippet,
  getPrimaryAction,
  getRemoteMcpUrl,
  isSafeActionHref,
  itemHasSkillMd,
  nativeConfigMeta,
  type AiApp,
  type CatalogItem,
} from '../lib/install-actions';
import { buildShortAbilityUrl } from '../lib/short-doc';
import { CheckGlyph, ClipboardGlyph } from './AbilitySheet';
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

function buildCompactInstallPrompt(items: CatalogItem[], app: AiApp): string {
  if (items.length === 1) {
    const item = items[0];
    return `Install ${item.storefront.displayName} for ${app}: ${buildShortAbilityUrl(item.id)}`;
  }
  const lines = items.map((i) => `- ${i.storefront.displayName}: ${buildShortAbilityUrl(i.id)}`);
  return `Install these ${items.length} Skilltome abilities for ${app}:\n${lines.join('\n')}`;
}

export interface InstallPopoverProps {
  items: CatalogItem[];
  selectedApp: AiApp;
  onSelectApp?: (app: AiApp) => void;
  onClose?: () => void;
  onDownload?: (id: string) => void;
  title?: string;
}

export function InstallPopover({
  items,
  selectedApp,
  onSelectApp,
  onClose,
  onDownload,
  title,
}: InstallPopoverProps) {
  const [localApp, setLocalApp] = useState<AiApp>(selectedApp);
  const [moreAppsOpen, setMoreAppsOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string>('');
  const [showMoreOptions, setShowMoreOptions] = useState(false);
  const moreAppsWrapRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  const activeApp: AiApp = onSelectApp ? selectedApp : localApp;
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
    () => (isSingle && primaryItem ? getPrimaryAction(primaryItem, activeApp) : null),
    [isSingle, primaryItem, activeApp]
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
  const singleMcpbHref = primaryItem?.install?.mcpbUrl
    ? `/bundles/${encodeURIComponent(primaryItem.id)}.mcpb`
    : null;
  const singleRemoteUrl = primaryItem ? getRemoteMcpUrl(primaryItem) : null;

  return (
    <div className="fm-install-panel" role="region" aria-label={`Install for ${activeApp}`}>
      <div className="fm-install-head">
        <div>
          <div className="fm-install-title">
            {title ??
              (isSingle
                ? `Add to ${activeApp}`
                : `Add ${items.length} abilities to ${activeApp}`)}
          </div>
          <div className="fm-sheet-by">
            Tailored for {activeApp} · Removable anytime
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
          <span>{isExtraActive ? activeApp : 'More apps'}</span>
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
                <span className="fm-dd-label">{app}</span>
                {activeApp === app && <span aria-hidden="true">✓</span>}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="fm-install-body">
        {isSingle && primaryItem && singleAction ? (
          <div className="fm-sheet-actions">
            {singleAction.kind === 'download' && singleAction.href && isSafeActionHref(singleAction.href) ? (
              <a
                href={singleAction.href}
                download
                className="fm-btn-primary"
                onClick={() => handleDownload(primaryItem.id)}
              >
                {singleAction.label}
              </a>
            ) : (singleAction.kind === 'deeplink' || singleAction.kind === 'external-link') &&
              singleAction.href &&
              isSafeActionHref(singleAction.href) ? (
              <a
                href={singleAction.href}
                target={singleAction.kind === 'external-link' ? '_blank' : undefined}
                rel={singleAction.kind === 'external-link' ? 'noopener noreferrer' : undefined}
                className="fm-btn-primary"
              >
                {singleAction.label}
              </a>
            ) : singleAction.kind === 'open-sheet' ? (
              singleRemoteUrl ? (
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
              ) : (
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
              )
            ) : (
              <button
                type="button"
                className="fm-btn-primary"
                onClick={() => writeClipboard(buildCompactInstallPrompt(items, activeApp), 'prompt')}
              >
                {copiedKey === 'prompt' ? 'Ready to paste ✓' : 'Open prompt'}
              </button>
            )}

            {singleMcpbHref && isSafeActionHref(singleMcpbHref) && singleAction.kind !== 'download' && (
              <a
                href={singleMcpbHref}
                download
                className="fm-btn-glass"
                onClick={() => handleDownload(primaryItem.id)}
              >
                Install .mcpb
              </a>
            )}

            {singleHasSkillMd ? (
              <a
                href={`/bundles/${encodeURIComponent(primaryItem.id)}.skill`}
                download
                className="fm-btn-glass"
                onClick={() => handleDownload(primaryItem.id)}
              >
                .skill
              </a>
            ) : (
              <a
                href={`/bundles/${encodeURIComponent(primaryItem.id)}.zip`}
                download
                className="fm-btn-glass"
                onClick={() => handleDownload(primaryItem.id)}
              >
                .zip
              </a>
            )}
          </div>
        ) : (
          <div className="fm-install-bundle-list">
            {items.map((item) => {
              const canSkill = itemHasSkillMd(item);
              const href = canSkill
                ? `/bundles/${encodeURIComponent(item.id)}.skill`
                : `/bundles/${encodeURIComponent(item.id)}.zip`;
              return (
                <div key={item.id} className="fm-install-bundle-row">
                  <span className="fm-install-bundle-name">{item.storefront.displayName}</span>
                  <div className="fm-sheet-actions">
                    <a
                      href={href}
                      download
                      className="fm-btn-mini"
                      onClick={() => handleDownload(item.id)}
                    >
                      {canSkill ? '.skill' : '.zip'}
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <ol className="fm-install-steps">
          <li>
            <span className="fm-step-num">1</span>
            <span>
              {activeApp === 'Claude'
                ? 'Open Claude or drop the downloaded bundle into Skills.'
                : activeApp === 'ChatGPT'
                  ? 'Connect the MCP endpoint or save this Kit for quick access.'
                  : `Local skills live in ${nativeMeta.skillsDir}.`}
            </span>
          </li>
          <li>
            <span className="fm-step-num">2</span>
            <span>
              {activeApp === 'Claude'
                ? 'For Claude Code CLI, open with claude-cli://open or run the command below.'
                : `MCP config file: ${nativeMeta.configFile}.`}
            </span>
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
          <span>More options</span>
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

            {(singleRemoteUrl || !isSingle) && (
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

            {activeApp === 'Claude' && (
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
  );
}

export default InstallPopover;
