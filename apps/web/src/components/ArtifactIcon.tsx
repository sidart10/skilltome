import React from 'react';

export type ArtifactSeed =
  | 'layered-glass-planes'
  | 'frosted-orb-ring'
  | 'translucent-hex-prism'
  | 'concentric-halo-disc'
  | 'sculpted-wave-ribbon'
  | 'faceted-crystal-cube';

export function stageGlowVar(seed: ArtifactSeed): string {
  switch (seed) {
    case 'frosted-orb-ring':
      return 'var(--fm-stage-glow-warm)';
    case 'translucent-hex-prism':
      return 'var(--fm-stage-glow-mint)';
    case 'concentric-halo-disc':
    case 'sculpted-wave-ribbon':
      return 'var(--fm-stage-glow-mist)';
    default:
      return 'var(--fm-stage-glow-default)';
  }
}

export function ArtifactIcon({ seed, idSuffix = 'a' }: { seed: ArtifactSeed; idSuffix?: string }) {
  const uid = `${seed}-${idSuffix}`;

  switch (seed) {
    case 'frosted-orb-ring':
      return (
        <svg width="78" height="78" viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <defs>
            <radialGradient id={`g-${uid}`} cx="35%" cy="28%" r="70%">
              <stop offset="0%" stopColor="oklch(1 0 0)" stopOpacity="0.96" />
              <stop offset="52%" stopColor="oklch(0.92 0.035 65)" stopOpacity="0.80" />
              <stop offset="100%" stopColor="oklch(0.76 0.065 55)" stopOpacity="0.62" />
            </radialGradient>
          </defs>
          <circle cx="32" cy="32" r="22" fill={`url(#g-${uid})`} stroke="oklch(1 0 0 / 0.9)" strokeWidth="1.2" />
          <ellipse cx="32" cy="32" rx="22" ry="9" stroke="oklch(1 0 0 / 0.85)" strokeWidth="1.1" fill="oklch(1 0 0 / 0.22)" />
          <circle cx="25" cy="24" r="4.5" fill="oklch(1 0 0 / 0.85)" />
        </svg>
      );

    case 'translucent-hex-prism':
      return (
        <svg width="78" height="78" viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id={`g-${uid}`} x1="14" y1="10" x2="52" y2="54" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="oklch(1 0 0)" stopOpacity="0.95" />
              <stop offset="55%" stopColor="oklch(0.92 0.015 255)" stopOpacity="0.76" />
              <stop offset="100%" stopColor="oklch(0.75 0.03 255)" stopOpacity="0.58" />
            </linearGradient>
          </defs>
          <path d="M32 10L52 22V42L32 54L12 42V22L32 10Z" fill={`url(#g-${uid})`} stroke="oklch(1 0 0 / 0.9)" strokeWidth="1.2" />
          <path d="M32 10V32M32 32L52 22M32 32L12 22" stroke="oklch(1 0 0 / 0.85)" strokeWidth="1.1" />
          <circle cx="32" cy="32" r="5" fill="oklch(1 0 0 / 0.88)" />
        </svg>
      );

    case 'concentric-halo-disc':
      return (
        <svg width="78" height="78" viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id={`g-${uid}`} x1="16" y1="12" x2="50" y2="52" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="oklch(1 0 0)" stopOpacity="0.95" />
              <stop offset="55%" stopColor="oklch(0.90 0.035 290)" stopOpacity="0.76" />
              <stop offset="100%" stopColor="oklch(0.74 0.065 290)" stopOpacity="0.58" />
            </linearGradient>
          </defs>
          <rect x="14" y="14" width="36" height="36" rx="18" fill={`url(#g-${uid})`} stroke="oklch(1 0 0 / 0.9)" strokeWidth="1.2" />
          <rect x="23" y="23" width="18" height="18" rx="9" fill="oklch(1 0 0 / 0.56)" stroke="oklch(1 0 0 / 0.9)" strokeWidth="1.1" />
          <circle cx="32" cy="32" r="3.5" fill="oklch(1 0 0 / 0.95)" />
        </svg>
      );

    case 'sculpted-wave-ribbon':
      return (
        <svg width="78" height="78" viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id={`g-${uid}`} x1="10" y1="14" x2="54" y2="50" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="oklch(1 0 0)" stopOpacity="0.95" />
              <stop offset="55%" stopColor="oklch(0.91 0.04 320)" stopOpacity="0.75" />
              <stop offset="100%" stopColor="oklch(0.75 0.07 315)" stopOpacity="0.58" />
            </linearGradient>
          </defs>
          <path d="M12 36C12 24 22 18 32 24C42 30 52 24 52 16V30C52 42 42 48 32 42C22 36 12 42 12 50V36Z" fill={`url(#g-${uid})`} stroke="oklch(1 0 0 / 0.9)" strokeWidth="1.2" />
          <circle cx="32" cy="33" r="5" fill="oklch(1 0 0 / 0.84)" />
        </svg>
      );

    case 'faceted-crystal-cube':
      return (
        <svg width="78" height="78" viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id={`g-${uid}`} x1="12" y1="10" x2="52" y2="54" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="oklch(1 0 0)" stopOpacity="0.96" />
              <stop offset="55%" stopColor="oklch(0.90 0.04 215)" stopOpacity="0.76" />
              <stop offset="100%" stopColor="oklch(0.73 0.07 220)" stopOpacity="0.60" />
            </linearGradient>
          </defs>
          <rect x="14" y="14" width="36" height="36" rx="10" fill={`url(#g-${uid})`} stroke="oklch(1 0 0 / 0.9)" strokeWidth="1.2" />
          <path d="M22 32L32 22L42 32L32 42L22 32Z" fill="oklch(1 0 0 / 0.62)" stroke="oklch(1 0 0 / 0.9)" strokeWidth="1.1" />
        </svg>
      );

    case 'layered-glass-planes':
    default:
      return (
        <svg width="78" height="78" viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id={`g-${uid}-a`} x1="12" y1="8" x2="54" y2="56" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="oklch(1 0 0)" stopOpacity="0.95" />
              <stop offset="55%" stopColor="oklch(0.91 0.035 245)" stopOpacity="0.74" />
              <stop offset="100%" stopColor="oklch(0.75 0.065 245)" stopOpacity="0.58" />
            </linearGradient>
            <linearGradient id={`g-${uid}-b`} x1="20" y1="18" x2="48" y2="52" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="oklch(1 0 0)" stopOpacity="0.90" />
              <stop offset="100%" stopColor="oklch(0.71 0.08 245)" stopOpacity="0.46" />
            </linearGradient>
          </defs>
          <rect x="10" y="14" width="32" height="36" rx="11" fill={`url(#g-${uid}-a)`} stroke="oklch(1 0 0 / 0.85)" strokeWidth="1.2" />
          <rect x="24" y="20" width="30" height="32" rx="11" fill={`url(#g-${uid}-b)`} stroke="oklch(1 0 0 / 0.9)" strokeWidth="1.2" />
          <circle cx="39" cy="36" r="7" fill="oklch(1 0 0 / 0.82)" />
        </svg>
      );
  }
}
