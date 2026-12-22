import React, { useEffect, useState } from 'react';
import {
  approveOAuthRequest,
  fetchMe,
  fetchOAuthContext,
  fetchProviders,
  recordLegalConsent,
  startSocialSignIn,
  type AuthProviders,
  type AuthUser,
  type OAuthConsentContext,
} from '../lib/api';
import { LEGAL_LAST_UPDATED_ISO } from '../lib/legal';

const SCOPE_LABELS: Record<string, { title: string; detail: string }> = {
  'kit:read': {
    title: 'Read your personal Skilltome Kit',
    detail: 'View saved ability ids, Kit name, share URL, and CLI sync command via get_my_kit.',
  },
  'kit:write': {
    title: 'Add and remove items in your Kit',
    detail: 'Save verified abilities (save_to_kit) and remove abilities (remove_from_kit) when you ask.',
  },
};

const OAUTH_QUERY_KEYS = [
  'response_type',
  'client_id',
  'redirect_uri',
  'scope',
  'resource',
  'code_challenge',
  'code_challenge_method',
  'state',
];

function hasDuplicateParams(sp: URLSearchParams): boolean {
  return OAUTH_QUERY_KEYS.some((k) => sp.getAll(k).length > 1);
}

function isSafeRedirectTarget(rawUrl: string, expectedHost: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password || parsed.hash) return false;
    if (parsed.protocol === 'https:') {
      return parsed.host === expectedHost;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
    ) {
      return parsed.host === expectedHost;
    }
    return (
      (parsed.protocol === 'cursor:' ||
        parsed.protocol === 'vscode:' ||
        parsed.protocol === 'vscode-insiders:') &&
      (parsed.host || parsed.protocol) === expectedHost
    );
  } catch {
    return false;
  }
}

export default function OAuthConsent() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [providers, setProviders] = useState<AuthProviders>({
    emailPassword: false,
    github: false,
    google: false,
  });
  const [ctx, setCtx] = useState<OAuthConsentContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [acceptedLegal, setAcceptedLegal] = useState(false);
  const [error, setError] = useState('');
  const [authTransientError, setAuthTransientError] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError('');
      setAuthTransientError(false);
      try {
        const search = typeof window !== 'undefined' ? window.location.search : '';
        const sp = new URLSearchParams(search);
        if (hasDuplicateParams(sp)) {
          if (!cancelled) setError('Duplicate OAuth parameters are not allowed.');
          return;
        }
        const me = await fetchMe(reloadTick > 0);
        if (cancelled) return;
        if (me.transientError) {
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
        if (!me.user) {
          const p = await fetchProviders();
          if (!cancelled) setProviders(p);
          return;
        }
        const info = await fetchOAuthContext(search);
        if (!cancelled) setCtx(info);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unable to load authorization request');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [reloadTick]);

  async function handleSocial(provider: 'github' | 'google') {
    if (!acceptedLegal) {
      setError('Please confirm you are at least 13 and agree to the Terms and Privacy Policy first.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      try {
        sessionStorage.setItem('skilltome-consent-pending', LEGAL_LAST_UPDATED_ISO);
      } catch {}
      await startSocialSignIn(provider);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start sign-in');
      setBusy(false);
    }
  }

  async function handleDecision(decision: 'approve' | 'deny') {
    if (typeof window === 'undefined' || !ctx) return;
    setBusy(true);
    setError('');
    try {
      const sp = new URLSearchParams(window.location.search);
      if (hasDuplicateParams(sp)) {
        throw new Error('Duplicate OAuth parameters are not allowed.');
      }
      const params: Record<string, string> = {};
      for (const key of OAUTH_QUERY_KEYS) {
        const val = sp.get(key);
        if (val !== null) params[key] = val;
      }
      // Lock approved fields to the exact context displayed to the user
      params.client_id = ctx.clientId;
      params.scope = ctx.scope;
      params.resource = ctx.resource;

      const res = await approveOAuthRequest(params, decision);
      if (!res.redirectUrl || !isSafeRedirectTarget(res.redirectUrl, ctx.redirectHost)) {
        throw new Error('Server returned an unsafe redirect target.');
      }
      window.location.assign(res.redirectUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not complete authorization');
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <section className="fm-sheet fm-setup-card" aria-live="polite">
        <p className="fm-sheet-by">Checking connection request…</p>
      </section>
    );
  }

  if (authTransientError) {
    return (
      <section className="fm-sheet fm-setup-card" role="alert">
        <h2 className="fm-sheet-title">Auth temporarily unreachable</h2>
        <p className="fm-sheet-desc">
          Temporarily unable to reach Skilltome auth — your session is still safe. Click Retry to continue connecting.
        </p>
        <div className="fm-sheet-actions">
          <button
            type="button"
            className="fm-btn-primary"
            onClick={() => setReloadTick((t) => t + 1)}
          >
            Retry
          </button>
        </div>
      </section>
    );
  }

  if (!user) {
    const noProviders = !providers.github && !providers.google;
    return (
      <section className="fm-sheet fm-setup-card" aria-label="Sign in to connect MCP app">
        <div>
          <h2 className="fm-sheet-title">Sign in to connect your Skilltome Kit</h2>
          <p className="fm-sheet-desc" style={{ marginTop: 'var(--fm-space-2)' }}>
            Choose GitHub or Google below. You will review exact permissions before connecting.
          </p>
        </div>

        <label className="fm-consent-check">
          <input
            type="checkbox"
            checked={acceptedLegal}
            onChange={(e) => {
              setAcceptedLegal(e.target.checked);
              if (e.target.checked) setError('');
            }}
          />
          <span>
            I am at least 13 and agree to the{' '}
            <a href="/terms" target="_blank" rel="noreferrer" className="fm-link-subtle">Terms</a> and{' '}
            <a href="/privacy" target="_blank" rel="noreferrer" className="fm-link-subtle">Privacy Policy</a>.
          </span>
        </label>

        {error && <p className="fm-sheet-by" role="alert">{error}</p>}

        {noProviders ? (
          <p className="fm-sheet-by" role="alert">
            Sign-in providers are temporarily unavailable. Please refresh and try again.
          </p>
        ) : (
          <div className="fm-sheet-actions">
            {providers.github && (
              <button
                type="button"
                className="fm-btn-primary"
                disabled={busy || !acceptedLegal}
                onClick={() => handleSocial('github')}
              >
                Continue with GitHub
              </button>
            )}
            {providers.google && (
              <button
                type="button"
                className="fm-btn-glass"
                disabled={busy || !acceptedLegal}
                onClick={() => handleSocial('google')}
              >
                Continue with Google
              </button>
            )}
          </div>
        )}
      </section>
    );
  }

  if (!ctx) {
    return (
      <section className="fm-sheet fm-setup-card" role="alert">
        <h2 className="fm-sheet-title">Invalid connection request</h2>
        <p className="fm-sheet-desc">{error || 'This OAuth authorization link is missing required parameters or has expired.'}</p>
        <div className="fm-sheet-actions">
          <a href="/setup" className="fm-btn-glass">View MCP setup guide</a>
          <a href="/account" className="fm-btn-glass">Open Account</a>
        </div>
      </section>
    );
  }

  return (
    <section className="fm-sheet fm-setup-card" aria-label="Authorize MCP client">
      <div>
        <h2 className="fm-sheet-title">Connect {ctx.clientName}</h2>
        <p className="fm-sheet-desc" style={{ marginTop: 'var(--fm-space-2)' }}>
          Signed in as <strong>{user.name}</strong> ({user.email}). Approving sends you back to{' '}
          <code>{ctx.redirectHost}</code> and grants access to <code>{ctx.resource}</code>.
        </p>
      </div>

      <div className="fm-install-bundle-list">
        {ctx.scopes.map((scope) => {
          const copy = SCOPE_LABELS[scope] ?? { title: scope, detail: 'Requested MCP scope.' };
          return (
            <div key={scope} className="fm-sub-card">
              <div className="fm-item-title">{copy.title}</div>
              <p className="fm-item-tagline">{copy.detail}</p>
            </div>
          );
        })}
      </div>

      <div className="fm-sub-card">
        <div className="fm-item-title">What {ctx.clientName} cannot do</div>
        <p className="fm-item-tagline">
          Cannot read your email address, delete your account, manage tokens or other connected apps, submit repositories, or run code on your device. You can revoke access anytime on <a href="/account" className="fm-link-subtle">/account</a>.
        </p>
      </div>

      {error && <p className="fm-sheet-by" role="alert">{error}</p>}

      <div className="fm-sheet-actions">
        <button
          type="button"
          className="fm-btn-primary"
          disabled={busy}
          onClick={() => handleDecision('approve')}
        >
          {busy ? 'Authorizing…' : `Allow ${ctx.clientName}`}
        </button>
        <button
          type="button"
          className="fm-btn-glass"
          disabled={busy}
          onClick={() => handleDecision('deny')}
        >
          Cancel
        </button>
      </div>
    </section>
  );
}
