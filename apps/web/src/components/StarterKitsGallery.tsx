import React, { useEffect, useRef, useState } from 'react';
import { fetchMe, mergeCloudKit, type AuthUser } from '../lib/api';
import { ArtifactIcon, stageGlowVar, type ArtifactSeed } from './ArtifactIcon';
import { AI_APPS, InstallPopover, type AiApp } from './InstallPopover';
import { PlatformLogo } from './PlatformLogo';
import type { CatalogItem } from './SkilltomeGallery';

const STORAGE_KEY = 'skilltome-my-kit';

export interface StarterKitEntry {
  id: string;
  slug: string;
  name: string;
  badge: string;
  tagline: string;
  artifactSeed: ArtifactSeed;
  ownerName: string;
  shareUrl: string;
  abilityIds: string[];
  items: CatalogItem[];
}

function typeLabel(type: string): string {
  switch (type) {
    case 'mcp':
      return 'MCP';
    case 'plugin':
      return 'Plugin';
    case 'agent':
      return 'Agent';
    case 'team':
      return 'Team';
    case 'routine':
      return 'Routine';
    default:
      return 'Skill';
  }
}

export default function StarterKitsGallery({ kits }: { kits: StarterKitEntry[] }) {
  const [selectedApp, setSelectedApp] = useState<AiApp>('Claude');
  const [activeSlug, setActiveSlug] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authLoaded, setAuthLoaded] = useState(false);
  const [savedStates, setSavedStates] = useState<Record<string, string>>({});
  const [copiedSlug, setCopiedSlug] = useState<string | null>(null);
  const [copyFailedSlug, setCopyFailedSlug] = useState<string | null>(null);
  const modalRef = useRef<HTMLElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const saveTimersRef = useRef<Record<string, number>>({});
  const copyTimerRef = useRef<number | null>(null);

  const activeKit = kits.find((k) => k.slug === activeSlug) ?? null;

  useEffect(() => {
    let cancelled = false;
    fetchMe().then((me) => {
      if (cancelled) return;
      setUser(me.user);
      setAuthLoaded(true);
    });
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      setUser(detail?.user ?? null);
      setAuthLoaded(true);
    };
    window.addEventListener('skilltome-auth-changed', handler);
    return () => {
      cancelled = true;
      window.removeEventListener('skilltome-auth-changed', handler);
      for (const id of Object.values(saveTimersRef.current)) window.clearTimeout(id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!activeKit) return;
    lastFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    modalRef.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveSlug(null);
        return;
      }
      if (e.key === 'Tab' && modalRef.current) {
        const focusable = modalRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (
          e.shiftKey &&
          (document.activeElement === first || document.activeElement === modalRef.current)
        ) {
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
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
      lastFocusedRef.current?.focus();
    };
  }, [activeKit]);

  function setTimedSaveStatus(slug: string, label: string) {
    if (saveTimersRef.current[slug]) {
      window.clearTimeout(saveTimersRef.current[slug]);
    }
    setSavedStates((prev) => ({ ...prev, [slug]: label }));
    saveTimersRef.current[slug] = window.setTimeout(() => {
      setSavedStates((prev) => {
        const next = { ...prev };
        delete next[slug];
        return next;
      });
      delete saveTimersRef.current[slug];
    }, 2400);
  }

  async function handleSaveKit(kit: StarterKitEntry) {
    try {
      const authed = authLoaded ? Boolean(user) : Boolean((await fetchMe()).user);
      if (authed) {
        const { added, kit: updatedKit } = await mergeCloudKit(kit.abilityIds);
        window.dispatchEvent(
          new CustomEvent('skilltome-kit-updated', { detail: { count: updatedKit.abilityIds.length } })
        );
        setTimedSaveStatus(
          kit.slug,
          added > 0 ? 'Saved to Cloud Kit ✓' : 'Already in Cloud Kit ✓'
        );
      } else {
        let existing: string[] = [];
        try {
          const raw = localStorage.getItem(STORAGE_KEY);
          const parsed = raw ? JSON.parse(raw) : [];
          if (Array.isArray(parsed)) {
            existing = parsed.filter((x): x is string => typeof x === 'string');
          }
        } catch {
          existing = [];
        }
        const merged = Array.from(new Set([...existing, ...kit.abilityIds]));
        localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
        window.dispatchEvent(
          new CustomEvent('skilltome-kit-updated', { detail: { count: merged.length } })
        );
        setTimedSaveStatus(
          kit.slug,
          merged.length > existing.length ? 'Saved to My Kit ✓' : 'Already in My Kit ✓'
        );
      }
    } catch {
      setTimedSaveStatus(kit.slug, 'Could not save');
    }
  }

  async function handleCopyCli(slug: string) {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(`npx skilltome sync --kit ${slug}`);
      setCopyFailedSlug(null);
      setCopiedSlug(slug);
    } catch {
      setCopiedSlug(null);
      setCopyFailedSlug(slug);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedSlug((c) => (c === slug ? null : c));
      setCopyFailedSlug((c) => (c === slug ? null : c));
      copyTimerRef.current = null;
    }, 1800);
  }

  return (
    <div className="fm-kits-shell">
      <section className="fm-hero fm-kits-hero">
        <span className="fm-chip">Curated Starter Kits · Zero Login Required</span>
        <h1 className="fm-h1">Start with a ready-made Kit.</h1>
        <p className="fm-sub">
          Handpicked stacks of verified abilities, ready to install across your favorite AI app in
          one step.
        </p>

        <div className="fm-apps" role="group" aria-label="Choose your AI app">
          {AI_APPS.map((app) => (
            <button
              key={app}
              type="button"
              className={`fm-pill-tab${selectedApp === app ? ' is-active' : ''}`}
              aria-pressed={selectedApp === app}
              onClick={() => setSelectedApp(app)}
            >
              <PlatformLogo platform={app} size={14} />
              <span>{app}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="fm-kits-grid" aria-label="Curated Starter Kits">
        {kits.map((kit) => (
          <article key={kit.slug} className="fm-sheet fm-starter-card">
            <div className="fm-starter-head">
              <div
                className="fm-starter-stage"
                style={{ '--fm-stage-glow': stageGlowVar(kit.artifactSeed) } as React.CSSProperties}
              >
                <div className="fm-artifact">
                  <ArtifactIcon seed={kit.artifactSeed} idSuffix={`kit-${kit.slug}`} />
                </div>
              </div>
              <div className="fm-starter-title-stack">
                <div className="fm-starter-badges">
                  <span className="fm-chip">{kit.badge}</span>
                  <span className="fm-starter-count">
                    {kit.items.length} verified {kit.items.length === 1 ? 'ability' : 'abilities'}
                  </span>
                </div>
                <h2 className="fm-sheet-title">{kit.name}</h2>
              </div>
            </div>

            <p className="fm-sheet-desc">{kit.tagline}</p>

            <ul className="fm-starter-items" aria-label={`${kit.name} abilities`}>
              {kit.items.map((item) => (
                <li key={item.id} className="fm-starter-item">
                  <a href={`/ability/${item.id}`} className="fm-starter-item-link">
                    <span className="fm-starter-item-name">{item.storefront.displayName}</span>
                    <span className="fm-starter-item-type">{typeLabel(item.type)}</span>
                  </a>
                </li>
              ))}
            </ul>

            <div className="fm-starter-actions">
              <button
                type="button"
                className="fm-btn-primary"
                onClick={() => setActiveSlug(kit.slug)}
              >
                Install kit
              </button>
              <button
                type="button"
                className="fm-btn-glass"
                aria-live="polite"
                onClick={() => handleSaveKit(kit)}
              >
                {savedStates[kit.slug] ?? 'Save to My Kit'}
              </button>
              <div className="fm-starter-links">
                <a href={`/kit?id=${encodeURIComponent(kit.slug)}`} className="fm-link-subtle">
                  Share link →
                </a>
                <button
                  type="button"
                  className="fm-link-reset"
                  aria-live="polite"
                  onClick={() => handleCopyCli(kit.slug)}
                >
                  {copiedSlug === kit.slug
                    ? 'Copied sync CLI ✓'
                    : copyFailedSlug === kit.slug
                      ? 'Copy unavailable'
                      : 'Copy sync CLI'}
                </button>
              </div>
            </div>
          </article>
        ))}
      </section>

      {activeKit && (
        <div
          className="fm-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="fm-starter-modal-title"
          onClick={() => setActiveSlug(null)}
        >
          <section
            ref={modalRef}
            tabIndex={-1}
            className="fm-modal-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="fm-btn-icon fm-modal-close"
              aria-label="Close kit installer"
              onClick={() => setActiveSlug(null)}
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

            <div className="fm-sheet-header">
              <div
                className="fm-starter-stage"
                style={
                  { '--fm-stage-glow': stageGlowVar(activeKit.artifactSeed) } as React.CSSProperties
                }
              >
                <div className="fm-artifact">
                  <ArtifactIcon seed={activeKit.artifactSeed} idSuffix={`modal-${activeKit.slug}`} />
                </div>
              </div>
              <div className="fm-sheet-title-stack" style={{ paddingRight: '40px' }}>
                <span className="fm-chip" style={{ alignSelf: 'flex-start' }}>
                  {activeKit.badge}
                </span>
                <h2 id="fm-starter-modal-title" className="fm-sheet-title">
                  {activeKit.name}
                </h2>
                <p className="fm-sheet-by">
                  {activeKit.items.length} verified abilities · Free &amp; open source
                </p>
              </div>
            </div>

            <div className="fm-sheet-content">
              <p className="fm-sheet-desc">{activeKit.tagline}</p>

              <InstallPopover
                items={activeKit.items}
                selectedApp={selectedApp}
                onSelectApp={setSelectedApp}
                title={`Install ${activeKit.name} (${activeKit.items.length})`}
              />

              <details className="fm-disclosure">
                <summary>Sync this entire Kit via CLI</summary>
                <pre className="fm-code-block">{`npx skilltome sync --kit ${activeKit.slug}`}</pre>
              </details>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
