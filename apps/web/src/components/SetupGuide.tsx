import React, { useEffect, useState } from 'react';
import { PlatformLogo } from './PlatformLogo';

const MCP_URL = 'https://mcp.skilltome.xyz/mcp';
const PERSONAL_MCP_URL = 'https://mcp.skilltome.xyz/mcp/personal';
const HEALTH_URL = 'https://mcp.skilltome.xyz/health';

const CLIENTS = [
  {
    id: 'claude',
    label: 'Claude Desktop / Claude.ai',
    path: 'Settings → Connectors (or claude_desktop_config.json via mcp-remote)',
    snippet: JSON.stringify(
      {
        mcpServers: {
          skilltome: {
            command: 'npx',
            args: ['-y', 'mcp-remote', MCP_URL],
          },
          'skilltome-personal': {
            command: 'npx',
            args: ['-y', 'mcp-remote', PERSONAL_MCP_URL],
          },
        },
      },
      null,
      2
    ),
  },
  {
    id: 'claude-code',
    label: 'Claude Code',
    path: '.mcp.json (or: claude mcp add --transport http skilltome https://mcp.skilltome.xyz/mcp)',
    snippet: JSON.stringify(
      {
        mcpServers: {
          skilltome: {
            type: 'http',
            url: MCP_URL,
          },
          'skilltome-personal': {
            type: 'http',
            url: PERSONAL_MCP_URL,
          },
        },
      },
      null,
      2
    ),
  },
  {
    id: 'antigravity',
    label: 'Antigravity',
    path: '~/.gemini/config/mcp_config.json',
    snippet: JSON.stringify(
      {
        mcpServers: {
          skilltome: {
            serverUrl: MCP_URL,
          },
          'skilltome-personal': {
            serverUrl: PERSONAL_MCP_URL,
          },
        },
      },
      null,
      2
    ),
    signInSteps: [
      'Add this config, then open the MCP servers list in Antigravity and choose Authenticate next to skilltome-personal.',
      'Press Allow on the Skilltome page that opens in your browser.',
      'Google then shows a one-time code. Paste it back into Antigravity to finish.',
    ],
    signInNote: 'You don’t need to generate a token.',
  },
  {
    id: 'codex',
    label: 'Codex',
    path: '.codex/config.toml',
    snippet: `[mcp_servers.skilltome]\nurl = "${MCP_URL}"\n\n[mcp_servers.skilltome_personal]\nurl = "${PERSONAL_MCP_URL}"`,
  },
  {
    id: 'grok-build',
    label: 'Grok Build (Cursor)',
    path: '.grok/config.toml (legacy Cursor: .cursor/mcp.json)',
    snippet: `[mcp_servers.skilltome]\nurl = "${MCP_URL}"\n\n[mcp_servers.skilltome_personal]\nurl = "${PERSONAL_MCP_URL}"`,
  },
  {
    id: 'vscode',
    label: 'VS Code / Copilot',
    path: '.vscode/mcp.json (local skills: .github/skills/)',
    snippet: JSON.stringify(
      {
        servers: {
          skilltome: {
            type: 'http',
            url: MCP_URL,
          },
          'skilltome-personal': {
            type: 'http',
            url: PERSONAL_MCP_URL,
          },
        },
      },
      null,
      2
    ),
  },
] as const;

const MCP_TOOLS = [
  {
    name: 'search_abilities',
    desc: 'Public · Search verified abilities by keyword, category, type, or platform.',
  },
  {
    name: 'inspect_ability',
    desc: 'Public · Read plain-English summary, license, pinned GitHub SHA, security score, and compatibility.',
  },
  {
    name: 'list_categories',
    desc: 'Public · List all live categories and ability counts published in the Skilltome catalog.',
  },
  {
    name: 'get_install_guide',
    desc: 'Public · Get tailored download, MCP snippet, and CLI commands per platform.',
  },
  {
    name: 'load_ability',
    desc: 'Public · Load clean raw Markdown instructions (/s/<id>) directly into chat context.',
  },
  {
    name: 'get_my_kit',
    desc: 'OAuth (kit:read) or token · Read your cloud-synced Kit, share URL, and 1-line CLI sync command.',
  },
  {
    name: 'save_to_kit',
    desc: 'OAuth (kit:write) or token · Save a verified ability id to your personal cloud Kit.',
  },
  {
    name: 'remove_from_kit',
    desc: 'OAuth (kit:write) or token · Remove an ability id from your personal cloud Kit.',
  },
];

const CLI_COMMANDS = [
  { cmd: 'npx skilltome search "video"', desc: 'Search verified abilities from your terminal' },
  { cmd: 'npx skilltome inspect studio-designer', desc: 'Inspect license, pinned SHA, and harness compatibility' },
  { cmd: 'npx skilltome add studio-designer --agent antigravity', desc: 'Install canonically into .agents/skills/ + bridge into your harness' },
  { cmd: 'npx skilltome sync', desc: 'Reproduce exact pinned versions from skilltome.lock.json' },
  { cmd: 'npx skilltome doctor', desc: 'Verify symlinks, lockfile SHAs, and MCP config health' },
];

export default function SetupGuide() {
  const [activeClient, setActiveClient] = useState<(typeof CLIENTS)[number]['id']>('claude');
  const [copiedKey, setCopiedKey] = useState<string>('');
  const copyTimerRef = React.useRef<number | null>(null);
  const [mcpStatus, setMcpStatus] = useState<'checking' | 'online' | 'offline'>('checking');
  const [testState, setTestState] = useState<{
    running: boolean;
    error: string | null;
    result: { toolCount: number; categoryCount: number; abilityCount: number; latencyMs: number; tools: string[] } | null;
  }>({ running: false, error: null, result: null });

  async function runLiveMcpTest() {
    setTestState({ running: true, error: null, result: null });
    const started = performance.now();
    try {
      const [listRes, catRes] = await Promise.all([
        fetch(MCP_URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        }),
        fetch(MCP_URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'list_categories', arguments: {} },
          }),
        }),
      ]);
      if (!listRes.ok || !catRes.ok) {
        throw new Error(`HTTP ${listRes.status} / ${catRes.status}`);
      }
      const listJson = await listRes.json();
      const catJson = await catRes.json();
      const tools = (listJson.result?.tools ?? []).map((t: { name: string }) => t.name);
      const catPayload = catJson.result?.structuredContent ?? {};
      const latencyMs = Math.max(1, Math.round(performance.now() - started));
      setMcpStatus('online');
      setTestState({
        running: false,
        error: null,
        result: {
          toolCount: tools.length,
          categoryCount: Array.isArray(catPayload.categories) ? catPayload.categories.length : 0,
          abilityCount: Number(catPayload.totalAbilities ?? 0),
          latencyMs,
          tools,
        },
      });
    } catch (err) {
      setTestState({
        running: false,
        error: err instanceof Error ? err.message : 'Unable to reach MCP server',
        result: null,
      });
    }
  }

  useEffect(() => {
    fetch(HEALTH_URL)
      .then((r) => (r.ok ? setMcpStatus('online') : setMcpStatus('offline')))
      .catch(() => setMcpStatus('offline'));
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const current = CLIENTS.find((c) => c.id === activeClient) ?? CLIENTS[0];

  async function copy(text: string, key: string) {
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? '' : current));
      }, 1800);
    } catch {
      // Clipboard blocked or unavailable
    }
  }

  return (
    <div className="fm-stack-lg">
      {/* 1. Hosted MCP Server */}
      <section className="fm-sheet fm-setup-card">
        <div className="fm-sheet-top">
          <div>
            <h2 className="fm-sheet-title">1. Connect the Hosted MCP Server (Recommended)</h2>
            <p className="fm-sheet-desc" style={{ marginTop: 'var(--fm-space-2)' }}>
              Connect Skilltome once to your AI app. Then ask your AI in plain English — &ldquo;find me a video motion skill&rdquo; or &ldquo;inspect Studio Designer&rdquo;.
            </p>
          </div>
          <span className="fm-trust">
            {mcpStatus === 'online'
              ? 'MCP Server Online'
              : mcpStatus === 'checking'
                ? 'Checking MCP…'
                : 'MCP Unreachable'}
          </span>
        </div>

        <div className="fm-mcp-endpoint-row">
          <code className="fm-code-inline">{MCP_URL}</code>
          <button
            type="button"
            className="fm-btn-glass"
            onClick={() => copy(MCP_URL, 'mcp-url')}
          >
            {copiedKey === 'mcp-url' ? 'Copied URL' : 'Copy public URL'}
          </button>
        </div>

        <div className="fm-mcp-endpoint-row">
          <code className="fm-code-inline">{PERSONAL_MCP_URL}</code>
          <button
            type="button"
            className="fm-btn-glass"
            onClick={() => copy(PERSONAL_MCP_URL, 'mcp-personal-url')}
          >
            {copiedKey === 'mcp-personal-url' ? 'Copied URL' : 'Copy OAuth URL'}
          </button>
        </div>
        <p className="fm-sheet-by">
          Use <code>/mcp</code> for login-free catalog discovery, or <code>/mcp/personal</code> for 1-click OAuth 2.1 in Claude.ai, ChatGPT Connectors, Claude Code (<code>/mcp</code>), and MCP Inspector.
        </p>

        <div className="fm-apps" role="group" aria-label="Choose MCP client" style={{ justifyContent: 'flex-start' }}>
          {CLIENTS.map((c) => (
            <button
              key={c.id}
              type="button"
              className="fm-pill-tab"
              aria-pressed={activeClient === c.id}
              onClick={() => setActiveClient(c.id)}
            >
              <PlatformLogo platform={c.id === 'claude-code' ? 'claude' : c.id} size={15} />
              <span>{c.label}</span>
            </button>
          ))}
        </div>

        <div className="fm-sheet-by">Config file: {current.path}</div>
        <div className="fm-code-block">{current.snippet}</div>
        <div className="fm-sheet-actions">
          <button
            type="button"
            className="fm-btn-primary"
            onClick={() => copy(current.snippet, 'mcp-json')}
          >
            {copiedKey === 'mcp-json' ? 'Copied config' : `Copy ${current.label} config`}
          </button>
          <button
            type="button"
            className="fm-btn-glass"
            disabled={testState.running}
            onClick={runLiveMcpTest}
          >
            {testState.running ? 'Testing MCP…' : 'Test live MCP server'}
          </button>
        </div>

        {'signInSteps' in current && (
          <div className="fm-sheet-by">
            <strong>Sign in to use your Kit</strong>
            <ol className="fm-signin-steps">
              {current.signInSteps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            {current.signInNote}
          </div>
        )}

        {(testState.result || testState.error) && (
          <div className="fm-mcp-tester" role="status">
            {testState.error ? (
              <div className="fm-sheet-by">Test failed: {testState.error}</div>
            ) : (
              testState.result && (
                <>
                  <div className="fm-item-title">
                    Live MCP verified in {testState.result.latencyMs}ms
                  </div>
                  <div className="fm-sheet-by">
                    {testState.result.toolCount} tools · {testState.result.categoryCount} categories ·{' '}
                    {testState.result.abilityCount} abilities ({testState.result.tools.join(', ')})
                  </div>
                </>
              )
            )}
          </div>
        )}

        <div className="fm-tool-grid">
          {MCP_TOOLS.map((t) => (
            <div key={t.name} className="fm-sub-card">
              <div className="fm-item-title">{t.name}</div>
              <p className="fm-item-tagline">{t.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 2. Everyday 1-Click Bundles */}
      <section className="fm-sheet fm-setup-card">
        <h2 className="fm-sheet-title">2. Everyday 1-Click Bundles (No Terminal Needed)</h2>
        <p className="fm-sheet-desc">
          Skills ship as downloadable <code>.skill</code> archives, other file-backed abilities ship as <code>.zip</code>, and supported MCP servers ship as <code>.mcpb</code> bundles with upstream licenses preserved.
        </p>
        <div className="fm-tool-grid">
          <div className="fm-sub-card">
            <div className="fm-item-title">Claude Desktop, Cowork &amp; Claude.ai</div>
            <p className="fm-item-tagline">Click <strong>Open</strong> to save to My Kit for Skilltome MCP, or download <code>.skill</code> / <code>.mcpb</code> bundles directly.</p>
          </div>
          <div className="fm-sub-card">
            <div className="fm-item-title">ChatGPT</div>
            <p className="fm-item-tagline">Switch the app bar to ChatGPT → click <strong>Connect</strong> for remote MCPs, <strong>Open</strong> for plugins, or <strong>Save</strong> to load from your personal Kit MCP.</p>
          </div>
        </div>
      </section>

      {/* 3. Multi-Agent CLI */}
      <section className="fm-sheet fm-setup-card">
        <h2 className="fm-sheet-title">3. Multi-Agent CLI &amp; Lockfile (For Developers)</h2>
        <p className="fm-sheet-desc">
          Install once into <code>.agents/skills/</code> and bridge into Claude Code, Antigravity, Codex, Grok Build (Cursor), VS Code / Copilot, OpenCode, and Gemini CLI with SHA-1 blob verification and <code>skilltome.lock.json</code>.
        </p>
        <div className="fm-cli-list">
          {CLI_COMMANDS.map((row) => (
            <div key={row.cmd} className="fm-setup-cli-row">
              <div>
                <code className="fm-code-inline">{row.cmd}</code>
                <div className="fm-sheet-by">{row.desc}</div>
              </div>
              <button
                type="button"
                className="fm-btn-glass"
                onClick={() => copy(row.cmd, row.cmd)}
              >
                {copiedKey === row.cmd ? 'Copied' : 'Copy'}
              </button>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
