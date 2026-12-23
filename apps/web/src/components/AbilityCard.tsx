import React from 'react';
import {
  getPrimaryAction,
  isMarketplaceListing,
  isRemoteMcp,
  isSafeActionHref,
  marketplaceHostBadgeLabel,
  remoteHostBadgeLabel,
  typeShortLabel,
  type AiApp,
  type CatalogItem,
  type CompatState,
} from '../lib/install-actions';
import { prefetchAbilityDetail } from '../lib/ability-cache';
import { ArtifactIcon, stageGlowVar } from './ArtifactIcon';

export interface AbilityCardProps {
  item: CatalogItem;
  selectedApp: AiApp;
  isOpen: boolean;
  compatState: CompatState;
  onOpen: (item: CatalogItem) => void;
}

export function AbilityCard({ item, selectedApp, isOpen, compatState, onOpen }: AbilityCardProps) {
  const remote = isRemoteMcp(item);
  const remoteBadge = remoteHostBadgeLabel(item);
  const hostedListing = isMarketplaceListing(item);
  const listingBadge = marketplaceHostBadgeLabel(item);
  const hostedBadge = remoteBadge ?? listingBadge;
  const primaryAction = getPrimaryAction(item, selectedApp);
  const hasDirectLaunch = Boolean(
    (primaryAction.kind === 'external-link' ||
      primaryAction.kind === 'deeplink' ||
      primaryAction.kind === 'download') &&
      primaryAction.href &&
      isSafeActionHref(primaryAction.href)
  );

  return (
    <article
      className={`fm-plinth fm-plinth-interactive fm-clean-card${isOpen ? ' is-open' : ''}`}
      onClick={() => onOpen(item)}
      onMouseEnter={() => prefetchAbilityDetail(item.id)}
      onFocus={() => prefetchAbilityDetail(item.id)}
    >
      <div className="fm-clean-card-top">
        <div className="fm-clean-card-copy">
          <div className="fm-card-eyebrow-row">
            <span className="fm-card-eyebrow">{typeShortLabel(item.type)}</span>
            {compatState === 'adapted' && (
              <span className="fm-card-compat-tag">Adapted</span>
            )}
          </div>
          <h2 className="fm-item-title">
            <button
              type="button"
              className="fm-card-title-btn"
              onClick={(e) => {
                e.stopPropagation();
                onOpen(item);
              }}
            >
              {item.storefront.displayName}
            </button>
          </h2>
          <p className="fm-item-tagline fm-clamp-1">{item.storefront.tagline}</p>
        </div>
        <div
          className="fm-card-medallion"
          style={
            { '--fm-stage-glow': stageGlowVar(item.storefront.artifactSeed) } as React.CSSProperties
          }
          aria-hidden="true"
        >
          <ArtifactIcon seed={item.storefront.artifactSeed} idSuffix={`c-${item.id}`} />
        </div>
      </div>

      <div className="fm-plinth-foot">
        <div className="fm-card-meta">
          {hasDirectLaunch && primaryAction.href ? (
            <a
              href={primaryAction.href}
              download={primaryAction.kind === 'download' ? true : undefined}
              target={primaryAction.kind === 'external-link' ? '_blank' : undefined}
              rel={primaryAction.kind === 'external-link' ? 'noopener noreferrer' : undefined}
              className="fm-btn-action"
              onClick={(e) => e.stopPropagation()}
            >
              {primaryAction.label}
            </a>
          ) : (
            <button
              type="button"
              className="fm-btn-action"
              onClick={(e) => {
                e.stopPropagation();
                onOpen(item);
              }}
            >
              {primaryAction.kind === 'open-sheet' && primaryAction.label === 'Connect'
                ? 'Connect'
                : 'Open'}
            </button>
          )}
          {(remote || hostedListing) && hostedBadge ? (
            <span className="fm-remote-badge">{hostedBadge}</span>
          ) : (
            <span
              className="fm-trust-glyph"
              title="Verified by NVIDIA SkillSpector"
              aria-label="Verified by NVIDIA SkillSpector"
            >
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
            </span>
          )}
        </div>

        <button
          type="button"
          className="fm-btn-more"
          aria-label={`More options for ${item.storefront.displayName}`}
          onClick={(e) => {
            e.stopPropagation();
            onOpen(item);
          }}
        >
          ···
        </button>
      </div>
    </article>
  );
}

export default AbilityCard;
