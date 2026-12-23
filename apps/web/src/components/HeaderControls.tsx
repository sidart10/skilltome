import React, { useEffect, useState } from 'react';
import { fetchCloudKit, fetchMe, type AuthUser } from '../lib/api';
import AccountControl from './AccountControl';

const STORAGE_KEY = 'skilltome-my-kit';

function readLocalKitCount(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string').length : 0;
  } catch {
    return 0;
  }
}

export default function HeaderControls() {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [kitCount, setKitCount] = useState<number>(0);

  useEffect(() => {
    let cancelled = false;
    let syncGen = 0;

    const attrTheme = document.documentElement.getAttribute('data-theme');
    if (attrTheme === 'dark' || attrTheme === 'light') {
      setTheme(attrTheme);
    } else if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      setTheme('dark');
    }

    setKitCount(readLocalKitCount());

    function syncCountForUser(user: AuthUser | null) {
      const gen = ++syncGen;
      if (!user) {
        setKitCount(readLocalKitCount());
        return;
      }
      fetchCloudKit()
        .then((kit) => {
          if (!cancelled && gen === syncGen) {
            setKitCount(kit.abilityIds.length);
          }
        })
        .catch(() => {
          if (!cancelled && gen === syncGen) {
            setKitCount(readLocalKitCount());
          }
        });
    }

    fetchMe()
      .then((me) => {
        if (!cancelled && syncGen === 0) {
          syncCountForUser(me.user);
        }
      })
      .catch(() => {});

    const onAuthChanged = (e: Event) => {
      const nextUser = ((e as CustomEvent<{ user?: AuthUser | null }>).detail?.user) ?? null;
      syncCountForUser(nextUser);
    };

    const onKitUpdated = (e: Event) => {
      const detail = (e as CustomEvent<{ count?: number }>).detail;
      if (typeof detail?.count === 'number' && Number.isFinite(detail.count)) {
        syncGen += 1;
        setKitCount(Math.max(0, Math.floor(detail.count)));
      } else {
        setKitCount(readLocalKitCount());
      }
    };

    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        setKitCount(readLocalKitCount());
      }
      if (e.key === 'skilltome-theme' && (e.newValue === 'light' || e.newValue === 'dark')) {
        setTheme(e.newValue);
        document.documentElement.setAttribute('data-theme', e.newValue);
      }
    };

    const onAfterSwap = () => {
      const nextAttr = document.documentElement.getAttribute('data-theme');
      if (nextAttr === 'dark' || nextAttr === 'light') setTheme(nextAttr);
    };

    window.addEventListener('skilltome-auth-changed', onAuthChanged);
    window.addEventListener('skilltome-kit-updated', onKitUpdated);
    window.addEventListener('storage', onStorage);
    document.addEventListener('astro:after-swap', onAfterSwap);
    return () => {
      cancelled = true;
      window.removeEventListener('skilltome-auth-changed', onAuthChanged);
      window.removeEventListener('skilltome-kit-updated', onKitUpdated);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('astro:after-swap', onAfterSwap);
    };
  }, []);

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('skilltome-theme', next);
    } catch {}
  }

  function handleKitClick(e: React.MouseEvent<HTMLAnchorElement>) {
    if (window.location.pathname === '/' || window.location.pathname === '') {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('skilltome-toggle-kit-tray'));
    }
  }

  return (
    <div className="fm-header-controls">
      <button
        type="button"
        className="fm-btn-icon"
        onClick={toggleTheme}
        aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
      >
        {theme === 'dark' ? (
          <svg
            width="15"
            height="15"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="3" />
            <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" />
          </svg>
        ) : (
          <svg
            width="15"
            height="15"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M13.2 9.6A5.4 5.4 0 0 1 6.4 2.8a5.4 5.4 0 1 0 6.8 6.8Z" />
          </svg>
        )}
      </button>

      <AccountControl />

      <a href="/account" className="fm-btn-glass" onClick={handleKitClick}>
        <span>My Kit</span>
        <span className="fm-bag-count">{kitCount}</span>
      </a>
    </div>
  );
}
