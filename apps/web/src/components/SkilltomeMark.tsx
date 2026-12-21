export interface SkilltomeMarkProps {
  size?: number;
  className?: string;
  decorative?: boolean;
}

/**
 * Canonical Open Codex brand mark (Direction 01 — Alabaster Glass).
 * Token-only fills so light/dark themes swap cleanly with zero raw color literals.
 */
export function SkilltomeMark({
  size = 18,
  className = 'fm-brand-mark',
  decorative = true,
}: SkilltomeMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 128 128"
      fill="none"
      className={className}
      role={decorative ? undefined : 'img'}
      aria-hidden={decorative ? 'true' : undefined}
      aria-label={decorative ? undefined : 'Skilltome'}
    >
      <path
        d="M18 39 C18 34.582 21.582 31 26 31 L55.5 42.2 C58.2 43.2 60 45.8 60 48.7 L60 100.5 C60 104.1 56.4 106.6 53 105.3 L23.5 94.1 C20.2 92.8 18 89.6 18 86.1 Z"
        fill="currentColor"
      />
      <path
        d="M110 39 C110 34.582 106.418 31 102 31 L72.5 42.2 C69.8 43.2 68 45.8 68 48.7 L68 100.5 C68 104.1 71.6 106.6 75 105.3 L104.5 94.1 C107.8 92.8 110 89.6 110 86.1 Z"
        fill="currentColor"
      />
      <path d="M64 17 L71.5 24.5 L64 32 L56.5 24.5 Z" fill="var(--fm-safe)" />
    </svg>
  );
}
