import React, { useMemo, useState } from 'react';
import type { CatalogItem } from './SkilltomeGallery';
import { PlatformLogo } from './PlatformLogo';

export const AI_APPS = ['Claude', 'ChatGPT', 'Cursor', 'Gemini', 'Codex', 'Grokbot'] as const;
export type AiApp = (typeof AI_APPS)[number];

const SKILLTOME_MCP_URL = 'https://mcp.skilltome.xyz/mcp';

export function appToCliTarget(app: AiApp): string {
  switch (app) {
    case 'Claude':
      return 'claude';
    case 'Cursor':
      return 'cursor';
    case 'Gemini':
      return 'gemini';
    case 'Codex':
      return 'codex';
    case 'Grokbot':
      return 'grokbot';
    default:
      return 'auto';
  }
}

function buildDirectInstallPrompt(items: CatalogItem[], app: AiApp): string {
  if (items.length === 1) {
    const item = items[0];
    return [
      `Install the verified Skilltome ${item.type} "${item.storefront.displayName}" for ${app}.`,
      `Catalog metadata: https://skilltome.xyz/api/v1/abilities/${item.id}.json`,
      `Downloadable bundle: https://skilltome.xyz/bundles/${item.id}.skill`,
      `Pinned source: https://github.com/${item.source.repo}/tree/${item.source.commit}${item.source.path ? `/${item.source.path}` : ''} (${item.source.license})`,
      `If you have the Skilltome MCP server connected (https://mcp.skilltome.xyz/mcp), call inspect_ability("${item.id}") and get_install_guide("${item.id}", "${app.toLowerCase()}"). Otherwise fetch the bundle or pinned source and install it cleanly for ${app}.`,
    ].join('\n');
  }
  const list = items
    .map((i) => `- ${i.storefront.displayName} (${i.id}): https://skilltome.xyz/bundles/${i.id}.skill`)
    .join('\n');
  return [
    `Install these ${items.length} verified Skilltome abilities for ${app}:`,
    list,
    `Or use the Skilltome MCP server at https://mcp.skilltome.xyz/mcp.`,
  ].join('\n');
}

function buildCopyableInstructions(items: CatalogItem[], app: AiApp): string {
  const targetSurface = app === 'ChatGPT' ? 'Custom GPT' : 'Gemini Gem';
  if (items.length === 1) {
    const item = items[0];
    const highlights = item.storefront.highlights.map((h) => `- ${h}`).join('\n');
    return [
      `# ${item.storefront.displayName} (${targetSurface} Instructions)`,
      '',
      item.storefront.plainSummary ?? item.storefront.tagline,
      '',
      'Key capabilities:',
      highlights,
      '',
      `Verified open-source reference: https://github.com/${item.source.repo}/tree/${item.source.commit}${item.source.path ? `/${item.source.path}` : ''}`,
    ].join('\n');
  }

  const sections = items.map((item, idx) =>
    [
      `${idx + 1}. ${item.storefront.displayName}`,
      `   ${item.storefront.plainSummary ?? item.storefront.tagline}`,
      `   Highlights: ${item.storefront.highlights.join(', ')}`,
    ].join('\n')
  );

  return [
    `# My Skilltome Kit (${items.length} abilities for ${targetSurface})`,
    '',
    'Apply the following verified abilities when helping me:',
    '',
    ...sections,
  ].join('\n');
}

function buildMcpSnippet(items: CatalogItem[], app: AiApp): string {
  const serverEntries: Record<string, Record<string, unknown>> = {
    skilltome: {
      url: SKILLTOME_MCP_URL,
    },
  };

  for (const item of items) {
    if (item.type === 'mcp') {
      serverEntries[item.id] = {
        command: 'npx',
        args: ['-y', `@skilltome-mcp/${item.id}`],
      };
    }
  }

  if (app === 'Cursor' || app === 'Codex' || app === 'Grokbot') {
    return JSON.stringify({ mcpServers: serverEntries }, null, 2);
  }

  return JSON.stringify({ mcpServers: serverEntries }, null, 2);
}

function nativeConfigMeta(app: AiApp): { configFile: string; skillsDir: string } {
  switch (app) {
    case 'Cursor':
      return { configFile: '.cursor/mcp.json', skillsDir: '.cursor/skills/' };
    case 'Codex':
      return { configFile: '.codex/mcp.json', skillsDir: '.codex/skills/' };
    case 'Grokbot':
      return { configFile: '.grokbot/mcp.json', skillsDir: '.grokbot/skills/' };
    default:
      return { configFile: '.mcp.json', skillsDir: '.agents/skills/' };
  }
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
  const [copiedKey, setCopiedKey] = useState<string>('');
  const [showClaudeMcp, setShowClaudeMcp] = useState(false);

  const isSingle = items.length === 1;
  const primaryItem = items[0] ?? null;

  const cliCommand = useMemo(() => {
    const ids = items.map((i) => i.id).join(' ');
    const target = appToCliTarget(selectedApp);
    return `npx skilltome add ${ids}${target === 'auto' ? '' : ` --agent ${target}`}`;
  }, [items, selectedApp]);

  const instructionsBlock = useMemo(
    () => buildCopyableInstructions(items, selectedApp),
    [items, selectedApp]
  );

  const mcpSnippet = useMemo(
    () => buildMcpSnippet(items, selectedApp),
    [items, selectedApp]
  );

  function copyText(text: string, key: string) {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((current) => (current === key ? '' : current));
    }, 2000);
  }

  if (items.length === 0) return null;

  const nativeMeta = nativeConfigMeta(selectedApp);

  return (
    <div className="fm-install-panel" role="region" aria-label={`Install for ${selectedApp}`}>
      <div className="fm-install-head">
        <div>
          <div className="fm-install-title">
            {title ??
              (isSingle
                ? `Add to ${selectedApp}`
                : `Add ${items.length} abilities to ${selectedApp}`)}
          </div>
          <div className="fm-sheet-by">
            Tailored for {selectedApp} · Verified &amp; removable anytime
          </div>
        </div>

        <div className="fm-install-head-actions">
          <a href="/setup" className="fm-link-subtle">
            Full MCP &amp; setup guide →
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

      {onSelectApp && (
        <div className="fm-install-apps" role="group" aria-label="Switch AI app">
          {AI_APPS.map((app) => (
            <button
              key={app}
              type="button"
              className="fm-pill-tab"
              aria-pressed={selectedApp === app}
              onClick={() => onSelectApp(app)}
            >
              <PlatformLogo platform={app} size={13} />
              <span>{app}</span>
            </button>
          ))}
        </div>
      )}

      {/* Claude: single unified row — primary Download .skill (or Copy prompt for kits) */}
      {selectedApp === 'Claude' && (
        <div className="fm-install-body">
          {isSingle && primaryItem ? (
            <div className="fm-sheet-actions">
              <a
                href={`/bundles/${primaryItem.id}.skill`}
                download
                className="fm-btn-primary"
                onClick={() => onDownload?.(primaryItem.id)}
              >
                Download .skill
              </a>
              <button
                type="button"
                className="fm-btn-glass"
                onClick={() =>
                  copyText(buildDirectInstallPrompt(items, selectedApp), 'direct-prompt')
                }
              >
                {copiedKey === 'direct-prompt' ? 'Copied install prompt ✓' : 'Copy AI install prompt'}
              </button>
              <a
                href={`/bundles/${primaryItem.id}.zip`}
                download
                className="fm-btn-glass"
                onClick={() => onDownload?.(primaryItem.id)}
              >
                Download .zip
              </a>
              <button
                type="button"
                className="fm-btn-glass"
                aria-expanded={showClaudeMcp}
                onClick={() => setShowClaudeMcp((v) => !v)}
              >
                {showClaudeMcp ? 'Hide Skilltome MCP' : 'Connect via Skilltome MCP'}
              </button>
            </div>
          ) : (
            <>
              <div className="fm-sheet-actions">
                <button
                  type="button"
                  className="fm-btn-primary"
                  onClick={() =>
                    copyText(buildDirectInstallPrompt(items, selectedApp), 'direct-prompt')
                  }
                >
                  {copiedKey === 'direct-prompt' ? 'Copied install prompt ✓' : 'Copy AI install prompt'}
                </button>
                <button
                  type="button"
                  className="fm-btn-glass"
                  aria-expanded={showClaudeMcp}
                  onClick={() => setShowClaudeMcp((v) => !v)}
                >
                  {showClaudeMcp ? 'Hide Skilltome MCP' : 'Connect via Skilltome MCP'}
                </button>
              </div>
              <div className="fm-install-bundle-list">
                {items.map((item) => (
                  <div key={item.id} className="fm-install-bundle-row">
                    <span className="fm-install-bundle-name">{item.storefront.displayName}</span>
                    <div className="fm-sheet-actions">
                      <a
                        href={`/bundles/${item.id}.skill`}
                        download
                        className="fm-btn-glass"
                        onClick={() => onDownload?.(item.id)}
                      >
                        .skill
                      </a>
                      <a
                        href={`/bundles/${item.id}.zip`}
                        download
                        className="fm-btn-glass"
                        onClick={() => onDownload?.(item.id)}
                      >
                        .zip
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          <ol className="fm-install-steps">
            <li>
              <span className="fm-step-num">1</span>
              <span>
                Open <strong>Claude → Settings → Capabilities → Skills</strong>.
              </span>
            </li>
            <li>
              <span className="fm-step-num">2</span>
              <span>
                Drop in the downloaded <strong>.skill</strong> file — ready immediately.
              </span>
            </li>
          </ol>

          {showClaudeMcp && (
            <div className="fm-install-subcard">
              <div className="fm-install-subcard-row">
                <span className="fm-sheet-by">
                  Connect once in <strong>Claude → Connectors</strong> to use verified Skilltome abilities live:
                </span>
                <button
                  type="button"
                  className="fm-btn-glass"
                  onClick={() => copyText(SKILLTOME_MCP_URL, 'claude-mcp')}
                >
                  {copiedKey === 'claude-mcp' ? 'Copied' : 'Copy URL'}
                </button>
              </div>
              <div className="fm-code-block">{SKILLTOME_MCP_URL}</div>
            </div>
          )}
        </div>
      )}

      {/* ChatGPT / Gemini: 1-click copyable setup instructions block + secondary actions */}
      {(selectedApp === 'ChatGPT' || selectedApp === 'Gemini') && (
        <div className="fm-install-body">
          <div className="fm-sheet-actions">
            <button
              type="button"
              className="fm-btn-primary"
              onClick={() => copyText(instructionsBlock, 'prompt-block')}
            >
              {copiedKey === 'prompt-block'
                ? 'Copied setup instructions ✓'
                : `Copy for ${selectedApp === 'ChatGPT' ? 'Custom GPT' : 'Gemini Gem'}`}
            </button>

            <button
              type="button"
              className="fm-btn-glass"
              onClick={() =>
                copyText(buildDirectInstallPrompt(items, selectedApp), 'direct-prompt')
              }
            >
              {copiedKey === 'direct-prompt' ? 'Copied install prompt ✓' : 'Copy AI install prompt'}
            </button>

            {isSingle && primaryItem && (
              <a
                href={`/bundles/${primaryItem.id}.zip`}
                download
                className="fm-btn-glass"
                onClick={() => onDownload?.(primaryItem.id)}
              >
                Download .zip
              </a>
            )}
          </div>

          <pre className="fm-code-block fm-install-pre">{instructionsBlock}</pre>

          <ol className="fm-install-steps">
            <li>
              <span className="fm-step-num">1</span>
              <span>
                {selectedApp === 'ChatGPT' ? (
                  <>
                    Open <strong>ChatGPT → Explore GPTs → Create → Configure</strong>.
                  </>
                ) : (
                  <>
                    Open <strong>Gemini → Gem manager → New Gem</strong>.
                  </>
                )}
              </span>
            </li>
            <li>
              <span className="fm-step-num">2</span>
              <span>
                Paste the copied block into <strong>Instructions</strong> and save.
              </span>
            </li>
          </ol>

          {!isSingle && (
            <div className="fm-install-bundle-list">
              {items.map((item) => (
                <div key={item.id} className="fm-install-bundle-row">
                  <span className="fm-install-bundle-name">{item.storefront.displayName}</span>
                  <a
                    href={`/bundles/${item.id}.zip`}
                    download
                    className="fm-btn-glass"
                    onClick={() => onDownload?.(item.id)}
                  >
                    Download .zip
                  </a>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Cursor / Codex / Grokbot: unified single row with one primary CTA */}
      {(selectedApp === 'Cursor' || selectedApp === 'Codex' || selectedApp === 'Grokbot') && (
        <div className="fm-install-body">
          <div className="fm-sheet-actions">
            <button
              type="button"
              className="fm-btn-primary"
              onClick={() =>
                copyText(buildDirectInstallPrompt(items, selectedApp), 'direct-prompt')
              }
            >
              {copiedKey === 'direct-prompt' ? 'Copied install prompt ✓' : 'Copy AI install prompt'}
            </button>

            <button
              type="button"
              className="fm-btn-glass"
              onClick={() => copyText(mcpSnippet, 'mcp-snippet')}
            >
              {copiedKey === 'mcp-snippet' ? 'Copied MCP snippet ✓' : 'Copy MCP snippet'}
            </button>

            {isSingle && primaryItem && (
              <a
                href={`/bundles/${primaryItem.id}.zip`}
                download
                className="fm-btn-glass"
                onClick={() => onDownload?.(primaryItem.id)}
              >
                Download .zip
              </a>
            )}
          </div>

          <ol className="fm-install-steps">
            <li>
              <span className="fm-step-num">1</span>
              <span>
                Extract the <strong>.zip</strong> into <code>{nativeMeta.skillsDir}</code> for local skill use.
              </span>
            </li>
            <li>
              <span className="fm-step-num">2</span>
              <span>
                Or merge the MCP snippet below into <code>{nativeMeta.configFile}</code>.
              </span>
            </li>
          </ol>

          <pre className="fm-code-block fm-install-pre">{mcpSnippet}</pre>

          {!isSingle && (
            <div className="fm-install-bundle-list">
              {items.map((item) => (
                <div key={item.id} className="fm-install-bundle-row">
                  <span className="fm-install-bundle-name">{item.storefront.displayName}</span>
                  <a
                    href={`/bundles/${item.id}.zip`}
                    download
                    className="fm-btn-glass"
                    onClick={() => onDownload?.(item.id)}
                  >
                    Download .zip
                  </a>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Quiet collapsed CLI disclosure with 1-click Copy */}
      <details className="fm-dev-disclosure">
        <summary>Install via CLI</summary>
        <div className="fm-cli-row">
          <div className="fm-code-block fm-cli-cmd">{cliCommand}</div>
          <button
            type="button"
            className="fm-btn-glass"
            onClick={() => copyText(cliCommand, 'cli-cmd')}
          >
            {copiedKey === 'cli-cmd' ? 'Copied' : 'Copy'}
          </button>
        </div>
      </details>
    </div>
  );
}

export default InstallPopover;
