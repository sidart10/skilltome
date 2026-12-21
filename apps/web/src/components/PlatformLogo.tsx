import React from 'react';

interface PlatformLogoProps {
  platform: string;
  size?: number;
  className?: string;
}

/**
 * Clean monochrome platform marks using `currentColor` only.
 * Zero raw hex/rgb/hsl color literals so the storefront stays 100% token-driven.
 */
export function PlatformLogo({ platform, size = 16, className = '' }: PlatformLogoProps) {
  const key = String(platform || '').trim().toLowerCase();
  const baseClass = className ? `fm-platform-logo ${className}` : 'fm-platform-logo';

  // Claude / Anthropic radial starburst mark
  if (key === 'claude' || key === 'claude-code' || key === 'claude-desktop' || key === 'claude-web') {
    return (
      <svg
        className={baseClass}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <path d="M12 2.5v19" />
        <path d="M3.8 7.2l16.4 9.6" />
        <path d="M20.2 7.2L3.8 16.8" />
        <path d="M7.2 3.8l9.6 16.4" />
        <path d="M16.8 3.8L7.2 20.2" />
      </svg>
    );
  }

  // OpenAI / ChatGPT / Codex geometric hex-knot aperture mark
  if (key === 'chatgpt' || key === 'codex' || key === 'openai') {
    return (
      <svg
        className={baseClass}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 3l4.2 2.4v4.8L12 12.6 7.8 10.2V5.4L12 3z" />
        <path d="M16.2 5.4l4.2 2.4v4.8l-4.2 2.4-4.2-2.4" />
        <path d="M16.2 15l0 4.8L12 22.2l-4.2-2.4V15" />
        <path d="M7.8 15l-4.2-2.4V7.8l4.2-2.4" />
        <path d="M12 12.6v4.8" />
        <path d="M12 12.6l4.2 2.4" />
        <path d="M12 12.6l-4.2 2.4" />
      </svg>
    );
  }

  // Cursor isometric 3D cube mark
  if (key === 'cursor') {
    return (
      <svg
        className={baseClass}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 2.6l8 4.6v9.6l-8 4.6-8-4.6V7.2l8-4.6z" />
        <path d="M12 21.4V12l8-4.8" />
        <path d="M12 12L4 7.2" />
        <path d="M12 12l5.2-3.1" fill="currentColor" opacity="0.25" />
      </svg>
    );
  }

  // Google Gemini 4-point curved sparkle mark
  if (key === 'gemini' || key === 'gemini-cli' || key === 'gemini-web') {
    return (
      <svg
        className={baseClass}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
      >
        <path d="M12 2c.6 5.2 4.8 9.4 10 10-5.2.6-9.4 4.8-10 10-.6-5.2-4.8-9.4-10-10 5.2-.6 9.4-4.8 10-10z" />
      </svg>
    );
  }

  // OpenCode terminal window / chevron mark
  if (key === 'opencode') {
    return (
      <svg
        className={baseClass}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="4.5" width="18" height="15" rx="3.2" />
        <path d="M7.5 10l2.8 2.4-2.8 2.4" />
        <path d="M12.5 15h4" />
      </svg>
    );
  }

  // Copilot CLI visor / goggles mark
  if (key === 'copilot' || key === 'copilot-cli') {
    return (
      <svg
        className={baseClass}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M4.2 14.5C4.2 9.4 7.7 5.5 12 5.5s7.8 3.9 7.8 9" />
        <rect x="3" y="12.5" width="7.8" height="5.5" rx="2.7" />
        <rect x="13.2" y="12.5" width="7.8" height="5.5" rx="2.7" />
        <path d="M10.8 15.2h2.4" />
      </svg>
    );
  }

  // Grokbot diagonal orbit slash mark
  if (key === 'grokbot' || key === 'grok') {
    return (
      <svg
        className={baseClass}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="8.2" />
        <path d="M6.8 17.2L17.2 6.8" />
        <circle cx="16.4" cy="7.6" r="1.4" fill="currentColor" stroke="none" />
      </svg>
    );
  }

  // Fallback node glyph
  return (
    <svg
      className={baseClass}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="7.5" />
      <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

export default PlatformLogo;
