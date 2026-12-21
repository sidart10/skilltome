import React, { useEffect, useRef, useState } from 'react';
import {
  createToken,
  fetchCloudKit,
  fetchMe,
  listMySubmissions,
  listTokens,
  notifyAuthChanged,
  removeCloudKitItem,
  revokeToken,
  safeIssueUrl,
  signOut,
  updateCloudKit,
  type AuthUser,
  type CloudKit,
  type McpTokenInfo,
  type SubmissionRecord,
} from '../lib/api';
import { AuthModal } from './AccountControl';

const MCP_URL = 'https://mcp.skilltome.xyz/mcp';

export default function AccountDashboard() {
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [kit, setKit] = useState<CloudKit | null>(null);
  const [tokens, setTokens] = useState<McpTokenInfo[]>([]);
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [tokenName, setTokenName] = useState('Claude / Antigravity MCP');
  const [newToken, setNewToken] = useState<McpTokenInfo | null>(null);
  const [copiedKey, setCopiedKey] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const hydrateGenRef = useRef(0);

  async function hydrate() {
    const gen = ++hydrateGenRef.current;
    setLoading(true);
    try {
      const me = await fetchMe();
      if (gen !== hydrateGenRef.current) return;
      setUser(me.user);
      if (me.user) {
        const [k, t, s] = await Promise.all([
          fetchCloudKit(),
          listTokens(),
          listMySubmissions(),
        ]);
        if (gen !== hydrateGenRef.current) return;
        setKit(k);
        setTokens(t);
        setSubmissions(s);
      } else {
        setKit(null);
        setTokens([]);
        setSubmissions([]);
        setNewToken(null);
      }
    } catch (err) {
      if (gen !== hydrateGenRef.current) return;
      setStatusMsg(err instanceof Error ? err.message : 'Unable to load account data');
    } finally {
      if (gen === hydrateGenRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    hydrate();
    const handler = () => hydrate();
    window.addEventListener('skilltome-auth-changed', handler);
    return () => window.removeEventListener('skilltome-auth-changed', handler);
  }, []);

  async function copy(text: string, key: string) {
    try {
      if (!navigator.clipboard?.writeText) return;
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((c) => (c === key ? '' : c)), 1800);
    } catch {}
  }

  async function handleTogglePublic() {
    if (!kit) return;
    setStatusMsg('');
    try {
      const updated = await updateCloudKit({ isPublic: !kit.isPublic });
      setKit(updated);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not update Kit visibility');
    }
  }

  async function handleRemoveItem(id: string) {
    setStatusMsg('');
    try {
      const updated = await removeCloudKitItem(id);
      setKit(updated);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not remove ability from Kit');
    }
  }

  async function handleCreateToken(e: React.FormEvent) {
    e.preventDefault();
    setStatusMsg('');
    try {
      const created = await createToken(tokenName.trim() || 'Personal MCP');
      setNewToken(created);
      setTokens(await listTokens());
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not create token');
    }
  }

  async function handleRevoke(id: string) {
    setStatusMsg('');
    try {
      await revokeToken(id);
      setTokens((prev) => prev.filter((t) => t.id !== id));
      if (newToken?.id === id) setNewToken(null);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not revoke token');
    }
  }

  async function handleSignOut() {
    hydrateGenRef.current += 1;
    setUser(null);
    setKit(null);
    setTokens([]);
    setSubmissions([]);
    setNewToken(null);
    await signOut();
    notifyAuthChanged(null);
  }

  const mcpSnippet = newToken?.token
    ? JSON.stringify(
        {
          mcpServers: {
            skilltome: {
              url: MCP_URL,
              headers: {
                Authorization: `Bearer ${newToken.token}`,
              },
            },
          },
        },
        null,
        2
      )
    : '';

  if (loading) {
    return (
      <section className="fm-sheet fm-setup-card">
        <div className="fm-sheet-by">Loading account…</div>
      </section>
    );
  }

  if (!user) {
    return (
      <section className="fm-sheet fm-setup-card">
        <h2 className="fm-sheet-title">Sync your Kit &amp; Personal MCP</h2>
        <p className="fm-sheet-desc">
          Browsing, inspecting SkillSpector reports, and downloading bundles are always free without an account. Sign in with Better Auth to sync My Kit across devices, mint revocable MCP tokens (<code>get_my_kit</code>, <code>save_to_kit</code>), and track your repo submissions.
        </p>
        <div className="fm-sheet-actions">
          <button type="button" className="fm-btn-primary" onClick={() => setAuthModalOpen(true)}>
            Sign in / Create account
          </button>
          <a href="/" className="fm-btn-glass">← Back to gallery</a>
        </div>
        <AuthModal open={authModalOpen} onClose={() => setAuthModalOpen(false)} onSuccess={() => hydrate()} />
      </section>
    );
  }

  return (
    <div className="fm-stack-lg">
      <section className="fm-sheet fm-setup-card">
        <div className="fm-sheet-top">
          <div>
            <h2 className="fm-sheet-title">{user.name}</h2>
            <div className="fm-sheet-by">{user.email} · Powered by Better Auth on Cloudflare D1</div>
          </div>
          <button type="button" className="fm-btn-glass" onClick={handleSignOut}>
            Sign out
          </button>
        </div>
        {statusMsg && <div className="fm-auth-error">{statusMsg}</div>}
      </section>

      {/* 1. Cloud My Kit */}
      <section className="fm-sheet fm-setup-card">
        <div className="fm-sheet-top">
          <div>
            <h2 className="fm-sheet-title">Cloud My Kit ({kit?.abilityIds.length ?? 0})</h2>
            <div className="fm-sheet-by">
              {kit?.isPublic ? 'Public shareable link active' : 'Private — only visible to you & your MCP token'}
            </div>
          </div>
          {kit && (
            <div className="fm-sheet-actions">
              <button type="button" className="fm-btn-glass" onClick={handleTogglePublic}>
                {kit.isPublic ? 'Make private' : 'Make public'}
              </button>
              <button
                type="button"
                className="fm-btn-glass"
                onClick={() => copy(kit.shareUrl, 'kit-url')}
              >
                {copiedKey === 'kit-url' ? 'Copied link ✓' : 'Copy share link'}
              </button>
            </div>
          )}
        </div>

        {kit && (
          <div className="fm-cli-row">
            <div className="fm-code-block fm-cli-cmd">
              {kit.isPublic
                ? `npx skilltome sync --kit ${kit.slug}`
                : 'SKILLTOME_TOKEN=st_live_... npx skilltome sync --kit me'}
            </div>
            <button
              type="button"
              className="fm-btn-glass"
              onClick={() =>
                copy(
                  kit.isPublic
                    ? `npx skilltome sync --kit ${kit.slug}`
                    : 'npx skilltome sync --kit me',
                  'kit-cli'
                )
              }
            >
              {copiedKey === 'kit-cli' ? 'Copied' : 'Copy'}
            </button>
          </div>
        )}

        {kit && kit.items.length > 0 ? (
          <div className="fm-install-bundle-list">
            {kit.items.map((item) => (
              <div key={item.id} className="fm-install-bundle-row">
                <div>
                  <a href={`/ability/${item.id}`} className="fm-install-bundle-name fm-link-subtle">
                    {item.storefront.displayName}
                  </a>
                  <div className="fm-sheet-by">{item.storefront.tagline}</div>
                </div>
                <button
                  type="button"
                  className="fm-btn-glass"
                  onClick={() => handleRemoveItem(item.id)}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="fm-sheet-by">
            Your cloud Kit is empty. Save any ability from the <a href="/" className="fm-link-subtle">gallery</a> or ask your connected AI to call <code>save_to_kit</code>.
          </p>
        )}
      </section>

      {/* 2. Personal MCP Tokens */}
      <section className="fm-sheet fm-setup-card">
        <div>
          <h2 className="fm-sheet-title">Personal MCP Server Tokens</h2>
          <p className="fm-sheet-desc" style={{ marginTop: 'var(--fm-space-1)' }}>
            Connect Claude, Antigravity, Codex, or Grokbot to your cloud Kit so agents can call <code>get_my_kit</code>, <code>save_to_kit</code>, and <code>remove_from_kit</code>. Only SHA-256 hashes are stored in D1.
          </p>
        </div>

        <form className="fm-token-form" onSubmit={handleCreateToken}>
          <input
            className="fm-submit-input"
            type="text"
            value={tokenName}
            onChange={(e) => setTokenName(e.target.value)}
            placeholder="Token name (e.g. Antigravity laptop)"
            aria-label="MCP token name"
          />
          <button type="submit" className="fm-btn-primary">
            Generate token
          </button>
        </form>

        {newToken?.token && (
          <div className="fm-install-subcard">
            <div className="fm-install-subcard-row">
              <span className="fm-item-title">Copy your new token now (shown once)</span>
              <button
                type="button"
                className="fm-btn-glass"
                onClick={() => copy(mcpSnippet, 'mcp-snippet')}
              >
                {copiedKey === 'mcp-snippet' ? 'Copied config ✓' : 'Copy MCP config'}
              </button>
            </div>
            <pre className="fm-code-block fm-install-pre">{mcpSnippet}</pre>
          </div>
        )}

        {tokens.length > 0 ? (
          <div className="fm-install-bundle-list">
            {tokens.map((tok) => (
              <div key={tok.id} className="fm-install-bundle-row">
                <div>
                  <div className="fm-install-bundle-name">{tok.name}</div>
                  <div className="fm-sheet-by">
                    <code>{tok.prefix}…</code> ·{' '}
                    {tok.lastUsedAt
                      ? `Last used ${new Date(tok.lastUsedAt).toLocaleDateString()}`
                      : 'Never used yet'}
                  </div>
                </div>
                <button type="button" className="fm-btn-glass" onClick={() => handleRevoke(tok.id)}>
                  Revoke
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="fm-sheet-by">No active tokens yet.</p>
        )}
      </section>

      {/* 3. My Submissions */}
      <section className="fm-sheet fm-setup-card">
        <div className="fm-sheet-top">
          <h2 className="fm-sheet-title">My Submissions ({submissions.length})</h2>
          <a href="/submit" className="fm-btn-glass">Submit another repo</a>
        </div>

        {submissions.length > 0 ? (
          <div className="fm-install-bundle-list">
            {submissions.map((sub) => (
              <div key={sub.id} className="fm-install-bundle-row">
                <div>
                  <div className="fm-install-bundle-name">
                    {sub.displayName} <span className="fm-sheet-by">({sub.repo})</span>
                  </div>
                  <div className="fm-sheet-by">
                    {sub.license} · {sub.type} · {sub.notes || sub.status}
                  </div>
                </div>
                <div className="fm-sheet-actions">
                  <span className="fm-chip">{sub.status.replace('_', ' ')}</span>
                  {safeIssueUrl(sub.githubIssueUrl) && (
                    <a
                      href={safeIssueUrl(sub.githubIssueUrl)!}
                      target="_blank"
                      rel="noreferrer"
                      className="fm-link-subtle"
                    >
                      Issue ↗
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="fm-sheet-by">No submissions yet.</p>
        )}
      </section>
    </div>
  );
}
