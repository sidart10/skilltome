import React, { useEffect, useMemo, useState } from 'react';
import { ArtifactIcon, stageGlowVar, type ArtifactSeed } from './ArtifactIcon';

export interface CatalogItem {
  id: string;
  type: 'skill' | 'plugin' | 'mcp' | 'agent';
  source: {
    repo: string;
    path: string;
    commit: string;
    license: string;
  };
  storefront: {
    displayName: string;
    category: 'design' | 'work' | 'everyday' | 'writing' | 'research';
    tagline: string;
    plainSummary?: string;
    highlights: string[];
    artifactSeed: ArtifactSeed;
  };
  audit: {
    tier: 'featured' | 'listed';
    craftScore: number;
    securityVerdict: 'pass' | 'reviewed';
  };
}

const CATEGORIES = [
  { id: 'all', label: 'Featured' },
  { id: 'design', label: 'Design' },
  { id: 'work', label: 'Work' },
  { id: 'everyday', label: 'Everyday' },
  { id: 'writing', label: 'Writing' },
  { id: 'research', label: 'Research' },
] as const;

const AI_APPS = ['Claude', 'ChatGPT', 'Cursor', 'Gemini', 'Codex'] as const;
type AiApp = (typeof AI_APPS)[number];

const STORAGE_KEY = 'forma-my-kit';

function appToCliTarget(app: AiApp): string {
  switch (app) {
    case 'Claude':
      return 'claude';
    case 'Cursor':
      return 'cursor';
    case 'Gemini':
      return 'gemini';
    case 'Codex':
      return 'codex';
    default:
      return 'auto';
  }
}

function creatorLabel(repo: string): string {
  const owner = repo.split('/')[0] || 'Community';
  const labels: Record<string, string> = {
    anthropics: 'Anthropic',
    openai: 'OpenAI',
    microsoft: 'Microsoft',
    cloudflare: 'Cloudflare',
    'vercel-labs': 'Vercel Labs',
    modelcontextprotocol: 'MCP Official',
    'google-labs-code': 'Google Labs',
    google: 'Google',
    github: 'GitHub',
    'supabase-community': 'Supabase',
    neondatabase: 'Neon',
    upstash: 'Upstash',
    firecrawl: 'Firecrawl',
    makenotion: 'Notion',
    obra: 'Obra',
    'heygen-com': 'HeyGen',
    'forma-community': 'Forma Curated',
  };
  return labels[owner] ?? owner;
}

export default function FormaGallery({ items }: { items: CatalogItem[] }) {
  const [category, setCategory] = useState<string>('all');
  const [selectedApp, setSelectedApp] = useState<AiApp>('Claude');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>(items[0]?.id ?? '');
  const [kitIds, setKitIds] = useState<string[]>([]);
  const [kitOpen, setKitOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [copiedNotice, setCopiedNotice] = useState<string>('');

  // Hydrate theme + My Kit from URL hash (#kit=...) or localStorage
  useEffect(() => {
    const attrTheme = document.documentElement.getAttribute('data-theme');
    if (attrTheme === 'dark' || attrTheme === 'light') {
      setTheme(attrTheme);
    } else if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      setTheme('dark');
    }

    const validIds = new Set(items.map((i) => i.id));
    const hashMatch = window.location.hash.match(/kit=([a-z0-9,-]+)/i);
    if (hashMatch) {
      const fromUrl = hashMatch[1]
        .split(',')
        .map((s) => s.trim())
        .filter((s) => validIds.has(s));
      if (fromUrl.length > 0) {
        setKitIds(Array.from(new Set(fromUrl)));
        setKitOpen(true);
        return;
      }
    }

    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setKitIds(parsed.filter((id) => typeof id === 'string' && validIds.has(id)));
        }
      }
    } catch {}
  }, [items]);

  // Persist My Kit to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(kitIds));
    } catch {}
  }, [kitIds]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (category !== 'all' && item.storefront.category !== category) return false;
      if (!q) return true;
      const haystack = [
        item.storefront.displayName,
        item.storefront.tagline,
        item.storefront.plainSummary ?? '',
        ...item.storefront.highlights,
        item.storefront.category,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [items, category, query]);

  const activeItem = useMemo(
    () => items.find((i) => i.id === selectedId) ?? filteredItems[0] ?? items[0],
    [items, filteredItems, selectedId]
  );

  const kitItems = useMemo(
    () => kitIds.map((id) => items.find((i) => i.id === id)).filter(Boolean) as CatalogItem[],
    [kitIds, items]
  );

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('forma-theme', next);
    } catch {}
  }

  function toggleInKit(id: string) {
    setKitIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function flashCopy(text: string, label: string) {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopiedNotice(label);
    window.setTimeout(() => setCopiedNotice(''), 2000);
  }

  function copyShareableKitLink() {
    const url = new URL(window.location.href);
    url.hash = kitIds.length ? `kit=${kitIds.join(',')}` : '';
    flashCopy(url.toString(), 'Kit link copied');
  }

  const cliTarget = appToCliTarget(selectedApp);
  const activeCliCmd = activeItem
    ? `npx forma add ${activeItem.id}${cliTarget === 'auto' ? '' : ` --agent ${cliTarget}`}`
    : '';

  return (
    <>
      {/* Minimal Floating Top Bar */}
      <header className="fm-nav">
        <a href="/" className="fm-brand">
          <span className="fm-brand-orb" aria-hidden="true" />
          <span>forma</span>
        </a>

        <nav className="fm-pill-bar fm-nav-desktop-cats" role="tablist" aria-label="Categories">
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              className="fm-pill-tab"
              aria-selected={category === c.id}
              onClick={() => setCategory(c.id)}
            >
              {c.label}
            </button>
          ))}
        </nav>

        <div className="fm-nav-right">
          <button
            type="button"
            className="fm-btn-icon"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {theme === 'dark' ? (
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                <circle cx="8" cy="8" r="3" />
                <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                <path d="M13.2 9.6A5.4 5.4 0 0 1 6.4 2.8a5.4 5.4 0 1 0 6.8 6.8Z" />
              </svg>
            )}
          </button>

          <button
            type="button"
            className="fm-btn-glass"
            onClick={() => setKitOpen((v) => !v)}
            aria-expanded={kitOpen}
          >
            <span>My Kit</span>
            <span className="fm-bag-count">{kitIds.length}</span>
          </button>
        </div>
      </header>

      {/* Quiet Gallery Hero */}
      <section className="fm-hero">
        <h1 className="fm-h1">Give your AI new abilities.</h1>
        <p className="fm-sub">
          Curated, safety-checked add-ons built for everyday work. Pick what you need and add it in one click.
        </p>

        <div className="fm-search-wrap">
          <svg
            className="fm-search-icon"
            width="15"
            height="15"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="7" cy="7" r="4.8" />
            <path d="M10.8 10.8L14 14" />
          </svg>
          <input
            type="search"
            className="fm-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="What do you want your AI to help with?"
            aria-label="Search abilities"
          />
        </div>

        <div className="fm-apps" role="group" aria-label="Choose your AI app">
          {AI_APPS.map((app) => (
            <button
              key={app}
              type="button"
              className="fm-pill-tab"
              aria-pressed={selectedApp === app}
              onClick={() => setSelectedApp(app)}
            >
              {app}
            </button>
          ))}
        </div>
      </section>

      {/* Mobile category row */}
      <div className="fm-mobile-cats" role="tablist" aria-label="Categories">
        {CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            role="tab"
            className="fm-pill-tab"
            aria-selected={category === c.id}
            onClick={() => setCategory(c.id)}
          >
            {c.label}
          </button>
        ))}
      </div>

      {/* Zero-Login My Kit Tray (expandable when user opens My Kit) */}
      {kitOpen && (
        <section className="fm-sheet fm-kit-tray" aria-label="My Kit collection">
          <div>
            <div className="fm-item-title">My Kit ({kitItems.length})</div>
            <div className="fm-sheet-by">
              Saved on this device · shareable with one link, no account needed
            </div>
            {kitItems.length > 0 && (
              <div className="fm-kit-items" style={{ marginTop: 'var(--fm-space-2)' }}>
                {kitItems.map((it) => (
                  <button
                    key={it.id}
                    type="button"
                    className="fm-chip"
                    onClick={() => toggleInKit(it.id)}
                    title={`Remove ${it.storefront.displayName}`}
                  >
                    {it.storefront.displayName} ×
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="fm-sheet-actions">
            {copiedNotice && <span className="fm-trust">{copiedNotice}</span>}
            {kitItems.length > 0 && (
              <>
                <button type="button" className="fm-btn-glass" onClick={copyShareableKitLink}>
                  Share kit link
                </button>
                <button
                  type="button"
                  className="fm-btn-primary"
                  onClick={() =>
                    flashCopy(
                      `npx forma add ${kitIds.join(' ')}${cliTarget === 'auto' ? '' : ` --agent ${cliTarget}`}`,
                      `Ready for ${selectedApp}`
                    )
                  }
                >
                  Add {kitItems.length} to {selectedApp}
                </button>
              </>
            )}
          </div>
        </section>
      )}

      {/* Open-Stage Liquid Glass Gallery */}
      <main className="fm-gallery" aria-label="Verified abilities gallery">
        {filteredItems.length === 0 ? (
          <div className="fm-empty">
            <p className="fm-item-title">No abilities match &ldquo;{query}&rdquo; yet.</p>
            <p className="fm-item-tagline" style={{ marginTop: 'var(--fm-space-2)' }}>
              Try searching for slides, websites, writing, or browsing — or switch back to Featured.
            </p>
          </div>
        ) : (
          filteredItems.map((item) => {
            const added = kitIds.includes(item.id);
            const open = activeItem?.id === item.id;
            return (
              <article
                key={item.id}
                className={`fm-plinth fm-plinth-interactive${open ? ' is-open' : ''}`}
                onClick={() => setSelectedId(item.id)}
              >
                <div
                  className="fm-stage"
                  style={{ '--fm-stage-glow': stageGlowVar(item.storefront.artifactSeed) } as React.CSSProperties}
                >
                  <div className="fm-artifact">
                    <ArtifactIcon seed={item.storefront.artifactSeed} idSuffix={item.id} />
                  </div>
                </div>

                <div className="fm-caption">
                  <h2 className="fm-item-title">{item.storefront.displayName}</h2>
                  <p className="fm-item-tagline">{item.storefront.tagline}</p>
                </div>

                <div className="fm-plinth-foot">
                  <span className="fm-trust">
                    <svg
                      className="fm-trust-icon"
                      width="13"
                      height="13"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M5.2 8.2l2 2 3.8-4.2" />
                      <circle cx="8" cy="8" r="6" />
                    </svg>
                    Verified
                  </span>
                  <button
                    type="button"
                    className={`fm-btn-glass${added ? ' is-added' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleInKit(item.id);
                      setSelectedId(item.id);
                    }}
                  >
                    {added ? 'Added' : 'Get'}
                  </button>
                </div>
              </article>
            );
          })
        )}
      </main>

      {/* Serene Frosted Detail Sheet */}
      {activeItem && (
        <section className="fm-sheet fm-detail-sheet" aria-label="Selected ability details">
          <div
            className="fm-sheet-stage"
            style={{ '--fm-stage-glow': stageGlowVar(activeItem.storefront.artifactSeed) } as React.CSSProperties}
          >
            <div className="fm-artifact">
              <ArtifactIcon seed={activeItem.storefront.artifactSeed} idSuffix={`sheet-${activeItem.id}`} />
            </div>
          </div>

          <div className="fm-sheet-content">
            <div className="fm-sheet-top">
              <div>
                <h2 className="fm-sheet-title">{activeItem.storefront.displayName}</h2>
                <div className="fm-sheet-by">
                  By {creatorLabel(activeItem.source.repo)} · Free &amp; Open ({activeItem.source.license})
                </div>
              </div>
              <span className="fm-trust">
                <svg
                  className="fm-trust-icon"
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M8 2L13 4v4c0 3.2-2.2 5.5-5 6.5C5.2 13.5 3 11.2 3 8V4l5-2Z" />
                  <path d="M5.8 8.2l1.5 1.5 3.1-3.2" />
                </svg>
                Safety &amp; quality verified
              </span>
            </div>

            <p className="fm-sheet-desc">
              {activeItem.storefront.plainSummary ?? activeItem.storefront.tagline}
            </p>

            <div className="fm-chips">
              {activeItem.storefront.highlights.map((chip) => (
                <span key={chip} className="fm-chip">
                  {chip}
                </span>
              ))}
            </div>

            <div className="fm-sheet-foot">
              <div className="fm-sheet-actions">
                <button
                  type="button"
                  className="fm-btn-primary"
                  onClick={() => toggleInKit(activeItem.id)}
                >
                  {kitIds.includes(activeItem.id)
                    ? `Added to ${selectedApp}`
                    : `Add to ${selectedApp}`}
                </button>
                <a href={`/ability/${activeItem.id}`} className="fm-link-subtle">
                  Open full page →
                </a>
              </div>
              <span className="fm-trust">Works instantly · Remove anytime</span>
            </div>

            {/* Quiet collapsed developer option — invisible to everyday browsing */}
            <details className="fm-dev-disclosure">
              <summary>Install via CLI</summary>
              <div className="fm-code-block">{activeCliCmd}</div>
            </details>
          </div>
        </section>
      )}
    </>
  );
}
