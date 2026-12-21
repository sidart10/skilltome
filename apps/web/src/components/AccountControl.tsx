import React, { useEffect, useRef, useState } from 'react';
import { LEGAL_LAST_UPDATED_ISO } from '../lib/legal';
import {
  fetchMe,
  fetchProviders,
  notifyAuthChanged,
  recordLegalConsent,
  signInEmail,
  signOut,
  signUpEmail,
  startSocialSignIn,
  type AuthProviders,
  type AuthUser,
} from '../lib/api';

function initials(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || '')
      .join('') || 'U'
  );
}

export function AuthModal({
  open,
  onClose,
  onSuccess,
}: {
  open: boolean;
  onClose: () => void;
  onSuccess: (user: AuthUser) => void;
}) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [providers, setProviders] = useState<AuthProviders>({
    emailPassword: false,
    github: false,
    google: false,
  });
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [acceptedLegal, setAcceptedLegal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sheetRef = useRef<HTMLElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) {
      setPassword('');
      setAcceptedLegal(false);
      setError('');
      setBusy(false);
      return;
    }

    lastFocusedRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    sheetRef.current?.focus();

    let cancelled = false;
    fetchProviders().then((p) => {
      if (!cancelled) setProviders(p);
    });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key === 'Tab' && sheetRef.current) {
        const focusable = sheetRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === sheetRef.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelled = true;
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
      lastFocusedRef.current?.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  async function handleSocial(provider: 'github' | 'google') {
    setError('');
    if (!acceptedLegal) {
      setError('Please confirm you are at least 13 years old and agree to the Terms of Service and Privacy Policy to continue.');
      return;
    }
    setBusy(true);
    try {
      try {
        sessionStorage.setItem('skilltome-consent-pending', LEGAL_LAST_UPDATED_ISO);
      } catch {}
      await startSocialSignIn(provider);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start social sign-in');
      setBusy(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (mode === 'signup') {
        if (!acceptedLegal) {
          throw new Error('Please agree to the Terms of Service and Privacy Policy to create an account.');
        }
        await signUpEmail(name.trim() || 'Skilltome user', email.trim(), password);
      } else {
        await signInEmail(email.trim(), password);
      }
      const me = await fetchMe();
      if (!me.user) {
        throw new Error('Signed in, but could not verify your session on this host. Please try again on https://skilltome.xyz.');
      }
      notifyAuthChanged(me.user);
      onSuccess(me.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fm-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="fm-auth-title" onClick={onClose}>
      <section
        ref={sheetRef}
        tabIndex={-1}
        className="fm-modal-sheet fm-auth-sheet"
        onClick={(e) => e.stopPropagation()}
      >
        <button type="button" className="fm-btn-icon fm-modal-close" aria-label="Close sign in" onClick={onClose}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>

        <div className="fm-sheet-title-stack" style={{ paddingRight: '40px' }}>
          <h2 id="fm-auth-title" className="fm-sheet-title">
            {providers.emailPassword
              ? mode === 'signin'
                ? 'Sign in to Skilltome'
                : 'Create your Skilltome account'
              : 'Sign in to Skilltome'}
          </h2>
          <p className="fm-sheet-by">
            Browsing &amp; downloads never require an account. Sign in to sync My Kit across devices and unlock personal MCP tools.
          </p>
        </div>

        {(providers.github || providers.google) && (
          <>
            <label className="fm-consent-check" htmlFor="fm-auth-legal-oauth">
              <input
                id="fm-auth-legal-oauth"
                type="checkbox"
                checked={acceptedLegal}
                onChange={(e) => setAcceptedLegal(e.target.checked)}
              />
              <span>
                I confirm I am at least 13 years old (or the minimum digital consent age in my country) and agree to the{' '}
                <a href="/terms" target="_blank" rel="noreferrer" className="fm-link-subtle">
                  Terms of Service
                </a>{' '}
                and{' '}
                <a href="/privacy" target="_blank" rel="noreferrer" className="fm-link-subtle">
                  Privacy Policy
                </a>
                .
              </span>
            </label>

            <div className="fm-auth-social">
              {providers.github && (
                <button
                  type="button"
                  className="fm-btn-glass"
                  disabled={busy}
                  onClick={() => handleSocial('github')}
                >
                  Continue with GitHub
                </button>
              )}
              {providers.google && (
                <button
                  type="button"
                  className="fm-btn-glass"
                  disabled={busy}
                  onClick={() => handleSocial('google')}
                >
                  Continue with Google
                </button>
              )}
            </div>
          </>
        )}

        {providers.emailPassword ? (
          <form className="fm-submit-form" onSubmit={handleSubmit}>
          {mode === 'signup' && (
            <div className="fm-field">
              <label className="fm-label" htmlFor="fm-auth-name">Name</label>
              <input
                id="fm-auth-name"
                className="fm-submit-input"
                type="text"
                autoComplete="name"
                placeholder="Your name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>
          )}
          <div className="fm-field">
            <label className="fm-label" htmlFor="fm-auth-email">Email</label>
            <input
              id="fm-auth-email"
              className="fm-submit-input"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>
          <div className="fm-field">
            <label className="fm-label" htmlFor="fm-auth-password">Password</label>
            <input
              id="fm-auth-password"
              className="fm-submit-input"
              type="password"
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              minLength={8}
              placeholder={mode === 'signup' ? 'At least 8 characters' : 'Your password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          {mode === 'signup' && (
            <label className="fm-consent-check" htmlFor="fm-auth-legal">
              <input
                id="fm-auth-legal"
                type="checkbox"
                checked={acceptedLegal}
                onChange={(e) => setAcceptedLegal(e.target.checked)}
                required
              />
              <span>
                I agree to the{' '}
                <a href="/terms" target="_blank" rel="noreferrer" className="fm-link-subtle">
                  Terms of Service
                </a>{' '}
                and{' '}
                <a href="/privacy" target="_blank" rel="noreferrer" className="fm-link-subtle">
                  Privacy Policy
                </a>
                .
              </span>
            </label>
          )}

          {error && <div className="fm-auth-error" role="alert">{error}</div>}

          <div className="fm-submit-actions">
            <button type="submit" className="fm-btn-primary" disabled={busy}>
              {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : 'Create account'}
            </button>
            <button
              type="button"
              className="fm-link-reset"
              onClick={() => {
                setMode((m) => (m === 'signin' ? 'signup' : 'signin'));
                setAcceptedLegal(false);
                setError('');
              }}
            >
              {mode === 'signin' ? 'Need an account? Sign up' : 'Already have an account? Sign in'}
            </button>
          </div>

          <p className="fm-auth-legal-note">
            By continuing, you acknowledge our{' '}
            <a href="/terms" target="_blank" rel="noreferrer" className="fm-link-subtle">
              Terms
            </a>{' '}
            and{' '}
            <a href="/privacy" target="_blank" rel="noreferrer" className="fm-link-subtle">
              Privacy Policy
            </a>
            .
          </p>
        </form>
        ) : (
          error && <div className="fm-auth-error" role="alert">{error}</div>
        )}
      </section>
    </div>
  );
}

export default function AccountControl() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const authEventSeenRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    fetchMe().then(async (me) => {
      if (cancelled || authEventSeenRef.current) return;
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
      if (cancelled || authEventSeenRef.current) return;
      setUser(me.user);
      setLoaded(true);
    });
    const handler = (e: Event) => {
      authEventSeenRef.current = true;
      const detail = (e as CustomEvent).detail;
      setUser(detail?.user ?? null);
      setLoaded(true);
    };
    window.addEventListener('skilltome-auth-changed', handler);
    return () => {
      cancelled = true;
      window.removeEventListener('skilltome-auth-changed', handler);
    };
  }, []);

  async function handleSignOut() {
    await signOut();
    authEventSeenRef.current = true;
    setUser(null);
    notifyAuthChanged(null);
  }

  if (!loaded) {
    return (
      <a href="/account" className="fm-btn-glass" aria-label="Account">
        Account
      </a>
    );
  }

  if (user) {
    return (
      <div className="fm-auth-nav">
        <a href="/account" className="fm-btn-glass fm-account-pill" title={user.email}>
          <span className="fm-avatar-chip" aria-hidden="true">{initials(user.name)}</span>
          <span>Account</span>
        </a>
        <button type="button" className="fm-link-reset fm-signout-btn" onClick={handleSignOut}>
          Sign out
        </button>
      </div>
    );
  }

  return (
    <>
      <button type="button" className="fm-btn-glass" onClick={() => setOpen(true)}>
        Sign in
      </button>
      <AuthModal
        open={open}
        onClose={() => setOpen(false)}
        onSuccess={(u) => {
          authEventSeenRef.current = true;
          setUser(u);
        }}
      />
    </>
  );
}
