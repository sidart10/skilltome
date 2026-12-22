import React, { useEffect, useState } from 'react';
import { fetchPublicKit, type CloudKit, type KitItemStatus } from '../lib/api';
import { InstallPopover, type AiApp } from './InstallPopover';
import { KitLifecycleBadge } from './KitLifecycleBadge';

export default function SharedKitView() {
  const [slug, setSlug] = useState('');
  const [kit, setKit] = useState<CloudKit | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedApp, setSelectedApp] = useState<AiApp>('Claude');
  const [copied, setCopied] = useState(false);
  const copyTimerRef = React.useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const id = (params.get('id') || '').trim();
    setSlug(id);
    if (!id) {
      setLoading(false);
      return;
    }
    fetchPublicKit(id).then((res) => {
      if (cancelled) return;
      setKit(res);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  async function copyCli() {
    if (!kit) return;
    try {
      await navigator.clipboard.writeText(`npx skilltome sync --kit ${kit.slug}`);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {}
  }

  if (loading) {
    return (
      <section className="fm-sheet fm-setup-card">
        <div className="fm-sheet-by">Loading shared Kit…</div>
      </section>
    );
  }

  if (!slug || !kit) {
    return (
      <section className="fm-sheet fm-setup-card">
        <h2 className="fm-sheet-title">Kit not found</h2>
        <p className="fm-sheet-desc">
          This Skilltome Kit may be private or the link may be incorrect.
        </p>
        <div className="fm-sheet-actions">
          <a href="/kits" className="fm-btn-primary">
            Browse Starter Kits
          </a>
          <a href="/" className="fm-btn-glass">
            Explore all abilities
          </a>
        </div>
      </section>
    );
  }

  const statusMap = new Map<string, KitItemStatus>(
    (kit.itemStatuses ?? []).map((s) => [s.id, s])
  );
  const installableItems = kit.items.filter((i) => !i.unavailable);

  return (
    <div className="fm-stack-lg">
      <div>
        <a href={kit.isCurated ? '/kits' : '/'} className="fm-link-subtle">
          {kit.isCurated ? '← All Starter Kits' : '← Explore abilities'}
        </a>
      </div>

      <section className="fm-sheet fm-setup-card">
        <div className="fm-sheet-top">
          <div>
            {kit.badge && <span className="fm-chip">{kit.badge}</span>}
            <h1 className="fm-sheet-title" style={{ marginTop: kit.badge ? 'var(--fm-space-2)' : 0 }}>
              {kit.name}
            </h1>
            <div className="fm-sheet-by">
              Curated by {kit.ownerName || 'Skilltome user'} · {kit.items.length} verified{' '}
              {kit.items.length === 1 ? 'ability' : 'abilities'}
            </div>
            {kit.tagline && (
              <p className="fm-sheet-desc" style={{ marginTop: 'var(--fm-space-2)' }}>
                {kit.tagline}
              </p>
            )}
          </div>
          <button type="button" className="fm-btn-glass" onClick={copyCli}>
            {copied ? 'Ready to paste ✓' : 'Sync CLI'}
          </button>
        </div>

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
                  <KitLifecycleBadge itemStatus={itemStatus} />
                </div>
                {!isUnavailable && (
                  <a href={`/ability/${encodeURIComponent(item.id)}`} className="fm-btn-glass">
                    View
                  </a>
                )}
              </div>
            );
          })}
        </div>

        {installableItems.length > 0 && (
          <InstallPopover
            items={installableItems}
            selectedApp={selectedApp}
            onSelectApp={setSelectedApp}
            title={`Install ${kit.name} (${installableItems.length})`}
          />
        )}
      </section>
    </div>
  );
}
