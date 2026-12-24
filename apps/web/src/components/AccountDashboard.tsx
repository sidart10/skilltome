import React, { useEffect, useRef, useState } from 'react';
import {
  createToken,
  deleteAccount,
  fetchCloudKit,
  fetchMe,
  listMySubmissions,
  listOAuthGrants,
  listTokens,
  notifyAuthChanged,
  recordLegalConsent,
  removeCloudKitItem,
  revokeOAuthGrant,
  revokeToken,
  safeIssueUrl,
  signOut,
  swapCloudKitItem,
  updateCloudKit,
  type AuthUser,
  type CloudKit,
  type KitItemStatus,
  type McpTokenInfo,
  type OAuthGrantInfo,
  type SubmissionRecord,
} from '../lib/api';
import { LEGAL_LAST_UPDATED_ISO } from '../lib/legal';
import { shareLink } from '../lib/share';
import { AuthModal } from './AccountControl';
import { ShareGlyph } from './ActionGlyphs';
import { KitLifecycleBadge } from './KitLifecycleBadge';

const MCP_URL = 'https://mcp.skilltome.xyz/mcp';
const LOCAL_KIT_KEY = 'skilltome-my-kit';

function readLocalKitIds(): string[] {
  try {
    const raw = localStorage.getItem(LOCAL_KIT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export default function AccountDashboard() {
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [kit, setKit] = useState<CloudKit | null>(null);
  const [tokens, setTokens] = useState<McpTokenInfo[]>([]);
  const [grants, setGrants] = useState<OAuthGrantInfo[]>([]);
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [tokenName, setTokenName] = useState('Claude / Antigravity MCP');
  const [creatingToken, setCreatingToken] = useState(false);
  const [newToken, setNewToken] = useState<McpTokenInfo | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [consentChecked, setConsentChecked] = useState(false);
  const [swappingId, setSwappingId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [authTransientError, setAuthTransientError] = useState(false);
  const [localKitIds, setLocalKitIds] = useState<string[]>([]);
  const [localCatalogMap, setLocalCatalogMap] = useState<
    Record<string, { displayName: string; tagline: string }>
  >({});
  const [localShareState, setLocalShareState] = useState<'' | 'shared' | 'copied'>('');
  const [cloudShareState, setCloudShareState] = useState<'' | 'shared' | 'copied'>('');
  const hydrateGenRef = useRef(0);
  const shareTimersRef = useRef<{ local: number | null; cloud: number | null }>({
    local: null,
    cloud: null,
  });

  async function hydrate() {
    const gen = ++hydrateGenRef.current;
    setLoading(true);
    setAuthTransientError(false);
    try {
      const me = await fetchMe();
      if (gen !== hydrateGenRef.current) return;
      if (me.transientError && !me.user) {
        setAuthTransientError(true);
        return;
      }
      if (me.user && !me.user.termsAcceptedAt) {
        try {
          const pending = sessionStorage.getItem('skilltome-consent-pending');
          if (pending) {
            const saved = await recordLegalConsent(pending);
            sessionStorage.removeItem('skilltome-consent-pending');
            me.user.termsAcceptedAt = saved.termsAcceptedAt;
            me.user.legalVersion = saved.legalVersion;
          }
        } catch {}
      }
      setUser(me.user);
      if (me.user) {
        const [k, t, g, s] = await Promise.all([
          fetchCloudKit(),
          listTokens(),
          listOAuthGrants(),
          listMySubmissions(),
        ]);
        if (gen !== hydrateGenRef.current) return;
        setKit(k);
        setTokens(t);
        setGrants(g);
        setSubmissions(s);
      } else {
        setKit(null);
        setTokens([]);
        setGrants([]);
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
    if (kit) {
      window.dispatchEvent(
        new CustomEvent('skilltome-kit-updated', { detail: { count: kit.abilityIds.length } })
      );
    }
  }, [kit]);

  useEffect(() => {
    hydrate();
    setLocalKitIds(readLocalKitIds());
    const handler = () => {
      setLocalKitIds(readLocalKitIds());
      hydrate();
    };
    const onKitUpdated = () => setLocalKitIds(readLocalKitIds());
    const onStorage = (e: StorageEvent) => {
      if (e.key === LOCAL_KIT_KEY) setLocalKitIds(readLocalKitIds());
    };
    window.addEventListener('skilltome-auth-changed', handler);
    window.addEventListener('skilltome-kit-updated', onKitUpdated);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('skilltome-auth-changed', handler);
      window.removeEventListener('skilltome-kit-updated', onKitUpdated);
      window.removeEventListener('storage', onStorage);
      if (shareTimersRef.current.local !== null) window.clearTimeout(shareTimersRef.current.local);
      if (shareTimersRef.current.cloud !== null) window.clearTimeout(shareTimersRef.current.cloud);
    };
  }, []);

  useEffect(() => {
    if (user || localKitIds.length === 0 || Object.keys(localCatalogMap).length > 0) return;
    let cancelled = false;
    fetch('/api/v1/catalog-index.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data || !Array.isArray(data.items)) return;
        const map: Record<string, { displayName: string; tagline: string }> = {};
        for (const item of data.items) {
          if (item && typeof item.id === 'string') {
            map[item.id] = {
              displayName: String(item.storefront?.displayName ?? item.id),
              tagline: String(item.storefront?.tagline ?? ''),
            };
          }
        }
        setLocalCatalogMap(map);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user, localKitIds.length, localCatalogMap]);

  function handleRemoveLocalItem(id: string) {
    const next = readLocalKitIds().filter((x) => x !== id);
    try {
      if (next.length === 0) localStorage.removeItem(LOCAL_KIT_KEY);
      else localStorage.setItem(LOCAL_KIT_KEY, JSON.stringify(next));
    } catch {}
    setLocalKitIds(next);
    window.dispatchEvent(new CustomEvent('skilltome-kit-updated', { detail: { count: next.length } }));
  }

  async function handleShareLocalKit() {
    if (localKitIds.length === 0) return;
    const url = `${window.location.origin}/#kit=${localKitIds.join(',')}`;
    const result = await shareLink({
      title: 'My Skilltome Kit',
      text: `A curated stack of ${localKitIds.length} verified AI ${localKitIds.length === 1 ? 'ability' : 'abilities'} on Skilltome.`,
      url,
    });
    if (result === 'shared' || result === 'copied') {
      setLocalShareState(result);
      if (shareTimersRef.current.local !== null) window.clearTimeout(shareTimersRef.current.local);
      shareTimersRef.current.local = window.setTimeout(() => setLocalShareState(''), 1800);
    }
  }

  async function handleShareCloudKit() {
    if (!kit || kit.abilityIds.length === 0) return;
    const url =
      kit.isPublic && kit.shareUrl
        ? kit.shareUrl
        : `${window.location.origin}/#kit=${kit.abilityIds.join(',')}`;
    const result = await shareLink({
      title: kit.name || 'My Skilltome Kit',
      text: `A curated stack of ${kit.abilityIds.length} verified AI ${kit.abilityIds.length === 1 ? 'ability' : 'abilities'} on Skilltome.`,
      url,
    });
    if (result === 'shared' || result === 'copied') {
      setCloudShareState(result);
      if (shareTimersRef.current.cloud !== null) window.clearTimeout(shareTimersRef.current.cloud);
      shareTimersRef.current.cloud = window.setTimeout(() => setCloudShareState(''), 1800);
    }
  }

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

  async function handleSwapItem(oldId: string, newId: string) {
    const gen = hydrateGenRef.current;
    setSwappingId(oldId);
    setStatusMsg('');
    try {
      const updated = await swapCloudKitItem(oldId, newId);
      if (gen !== hydrateGenRef.current) return;
      setKit(updated);
    } catch (err) {
      if (gen === hydrateGenRef.current) {
        fetchCloudKit()
          .then((remote) => {
            if (gen === hydrateGenRef.current) setKit(remote);
          })
          .catch(() => {});
        setStatusMsg(err instanceof Error ? err.message : 'Could not swap ability in Kit');
      }
    } finally {
      setSwappingId(null);
    }
  }

  async function handleCreateToken(e: React.FormEvent) {
    e.preventDefault();
    if (creatingToken) return;
    setCreatingToken(true);
    setStatusMsg('');
    try {
      const created = await createToken(tokenName.trim() || 'Personal MCP');
      setNewToken(created);
      setTokens(await listTokens());
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not create token');
    } finally {
      setCreatingToken(false);
    }
  }

  async function handleAcceptConsent() {
    if (!consentChecked) return;
    setStatusMsg('');
    try {
      const saved = await recordLegalConsent(LEGAL_LAST_UPDATED_ISO);
      setUser((prev) =>
        prev ? { ...prev, termsAcceptedAt: saved.termsAcceptedAt, legalVersion: saved.legalVersion } : prev
      );
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not record consent');
    }
  }

  async function handleRevokeGrant(id: string) {
    setStatusMsg('');
    try {
      await revokeOAuthGrant(id);
      setGrants((prev) => prev.filter((g) => g.id !== id));
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not revoke connected app');
    }
  }

  async function handleDeleteAccount(e: React.FormEvent) {
    e.preventDefault();
    if (deleteConfirm !== 'DELETE' || deleting) return;
    setDeleting(true);
    setStatusMsg('');
    try {
      await deleteAccount();
      hydrateGenRef.current += 1;
      setUser(null);
      setKit(null);
      setTokens([]);
      setGrants([]);
      setSubmissions([]);
      setNewToken(null);
      setDeleteConfirm('');
      notifyAuthChanged(null);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not delete account');
    } finally {
      setDeleting(false);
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
    setGrants([]);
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

  const localKitCard = localKitIds.length > 0 && (
    <section className="fm-sheet fm-setup-card" aria-label="Saved on this device">
      <div className="fm-sheet-top">
        <div>
          <h2 className="fm-sheet-title">Saved on this device ({localKitIds.length})</h2>
          <div className="fm-sheet-by">
            Stored locally in this browser. Sign in below to sync across devices and Skilltome MCP apps.
          </div>
        </div>
        <div className="fm-sheet-actions">
          <button type="button" className="fm-btn-glass" onClick={handleShareLocalKit}>
            <ShareGlyph />
            <span>
              {localShareState === 'shared'
                ? 'Shared ✓'
                : localShareState === 'copied'
                  ? 'Link ready ✓'
                  : 'Share Kit'}
            </span>
          </button>
        </div>
      </div>

      <div className="fm-install-bundle-list">
        {localKitIds.map((id) => {
          const meta = localCatalogMap[id];
          return (
            <div key={id} className="fm-install-bundle-row">
              <div>
                <a href={`/ability/${encodeURIComponent(id)}`} className="fm-install-bundle-name fm-link-subtle">
                  {meta?.displayName ?? id}
                </a>
                {meta?.tagline && <div className="fm-sheet-by">{meta.tagline}</div>}
              </div>
              <div className="fm-kit-row-actions">
                <button
                  type="button"
                  className="fm-btn-glass"
                  onClick={() => handleRemoveLocalItem(id)}
                >
                  Remove
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );

  if (authTransientError && !user) {
    return (
      <div className="fm-stack-lg">
        {localKitCard}
        <section className="fm-sheet fm-setup-card" role="alert">
          <h2 className="fm-sheet-title">Auth temporarily unreachable</h2>
          <p className="fm-sheet-desc">
            Temporarily unable to reach Skilltome auth — your session is still safe. Click Retry in a moment.
          </p>
          <div className="fm-sheet-actions">
            <button type="button" className="fm-btn-primary" onClick={() => hydrate()}>
              Retry
            </button>
            <a href="/" className="fm-btn-glass">← Back to gallery</a>
          </div>
        </section>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="fm-stack-lg">
        {localKitCard}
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
          <AuthModal open={authModalOpen} onClose={() => setAuthModalOpen(false)} onSuccess={() => {}} />
        </section>
      </div>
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

      {!user.termsAcceptedAt && (
        <section className="fm-sheet fm-setup-card" aria-label="Confirm terms and privacy">
          <h2 className="fm-sheet-title">Confirm Terms &amp; Privacy Policy</h2>
          <p className="fm-sheet-desc">
            Please confirm you are at least 13 years old (or the minimum digital consent age in your country) and agree to our updated{' '}
            <a href="/terms" className="fm-link-subtle">Terms of Service</a> and{' '}
            <a href="/privacy" className="fm-link-subtle">Privacy Policy</a>.
          </p>
          <label className="fm-consent-check" htmlFor="fm-dash-consent">
            <input
              id="fm-dash-consent"
              type="checkbox"
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
            />
            <span>I confirm and agree to the Terms of Service and Privacy Policy.</span>
          </label>
          <div className="fm-sheet-actions">
            <button
              type="button"
              className="fm-btn-primary"
              disabled={!consentChecked}
              onClick={handleAcceptConsent}
            >
              Save acceptance
            </button>
          </div>
        </section>
      )}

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
                disabled={kit.abilityIds.length === 0}
                onClick={handleShareCloudKit}
              >
                <ShareGlyph />
                <span>
                  {cloudShareState === 'shared'
                    ? 'Shared ✓'
                    : cloudShareState === 'copied'
                      ? 'Link ready ✓'
                      : 'Share'}
                </span>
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
          (() => {
            const statusMap = new Map<string, KitItemStatus>(
              (kit.itemStatuses ?? []).map((s) => [s.id, s])
            );
            return (
              <div className="fm-install-bundle-list">
                {kit.items.map((item) => {
                  const itemStatus =
                    statusMap.get(item.id) ??
                    (item.lifecycleStatus && item.lifecycleStatus !== 'active'
                      ? {
                          id: item.id,
                          status: item.lifecycleStatus,
                          supersededBy: item.lifecycle?.supersededBy ?? null,
                          advice: item.lifecycle?.advice ?? null,
                        }
                      : null);
                  const isUnavailable = Boolean(item.unavailable || itemStatus?.status === 'removed');
                  return (
                    <div key={item.id} className="fm-install-bundle-row">
                      <div>
                        {isUnavailable ? (
                          <span className="fm-install-bundle-name">{item.storefront.displayName}</span>
                        ) : (
                          <a href={`/ability/${encodeURIComponent(item.id)}`} className="fm-install-bundle-name fm-link-subtle">
                            {item.storefront.displayName}
                          </a>
                        )}
                        <div className="fm-sheet-by">{item.storefront.tagline}</div>
                        <KitLifecycleBadge
                          itemStatus={itemStatus}
                          swapping={swappingId === item.id}
                          onSwap={handleSwapItem}
                        />
                      </div>
                      <div className="fm-kit-row-actions">
                        <button
                          type="button"
                          className="fm-btn-glass"
                          onClick={() => handleRemoveItem(item.id)}
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()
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
            Connect Claude, Antigravity, Codex, or Grokbot to your cloud Kit so agents can call <code>get_my_kit</code>, <code>save_to_kit</code>, and <code>remove_from_kit</code>. Only SHA-256 hashes are stored in D1. Signing in to Antigravity through your browser? You don’t need a token — <a href="/setup/">see the steps</a>.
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
          <button type="submit" className="fm-btn-primary" disabled={creatingToken}>
            {creatingToken ? 'Generating…' : 'Generate token'}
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

      {/* 2b. Connected MCP Apps (OAuth 2.1) */}
      <section className="fm-sheet fm-setup-card">
        <div>
          <h2 className="fm-sheet-title">Connected MCP Apps ({grants.length})</h2>
          <p className="fm-sheet-desc" style={{ marginTop: 'var(--fm-space-1)' }}>
            Apps signed in with OAuth 2.1 at <code>https://mcp.skilltome.xyz/mcp/personal</code>. Revoke any connection immediately.
          </p>
        </div>

        {grants.length > 0 ? (
          <div className="fm-install-bundle-list">
            {grants.map((grant) => (
              <div key={grant.id} className="fm-install-bundle-row">
                <div>
                  <div className="fm-install-bundle-name">{grant.clientName}</div>
                  <div className="fm-sheet-by">
                    Scopes: <code>{grant.scope}</code> · Auto-renews while active (90-day idle window) ·{' '}
                    {grant.lastUsedAt
                      ? `Last used ${new Date(grant.lastUsedAt).toLocaleDateString()}`
                      : `Connected ${new Date(grant.createdAt).toLocaleDateString()}`}
                  </div>
                </div>
                <button type="button" className="fm-btn-glass" onClick={() => handleRevokeGrant(grant.id)}>
                  Revoke
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="fm-sheet-by">No connected OAuth apps yet. Point Claude.ai, ChatGPT, or Claude Code at <code>https://mcp.skilltome.xyz/mcp/personal</code> to connect.</p>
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

      {/* 4. Delete Account (GDPR Art. 17 self-serve erasure) */}
      <section className="fm-sheet fm-setup-card" aria-label="Delete account">
        <div>
          <h2 className="fm-sheet-title">Delete account &amp; data</h2>
          <p className="fm-sheet-desc" style={{ marginTop: 'var(--fm-space-1)' }}>
            Permanently deletes your account, sessions, Cloud Kit, active MCP tokens, connected OAuth apps, and submission records from Cloudflare D1.
          </p>
        </div>
        <form className="fm-token-form" onSubmit={handleDeleteAccount}>
          <input
            className="fm-submit-input"
            type="text"
            value={deleteConfirm}
            onChange={(e) => setDeleteConfirm(e.target.value)}
            placeholder="Type DELETE to confirm"
            aria-label="Type DELETE to confirm account deletion"
          />
          <button
            type="submit"
            className="fm-btn-glass"
            disabled={deleteConfirm !== 'DELETE' || deleting}
          >
            {deleting ? 'Deleting…' : 'Delete account'}
          </button>
        </form>
      </section>
    </div>
  );
}
