export const LEGAL_OPERATOR = 'Skilltome';
export const LEGAL_SERVICE_NAME = 'Skilltome';
export const LEGAL_CONTACT_EMAIL = 'hello@skilltome.xyz';
export const LEGAL_GOVERNING_LAW = 'State of California, United States';
export const LEGAL_LAST_UPDATED = 'December 24, 2026';
export const LEGAL_LAST_UPDATED_ISO = '2026-12-24';
export const LEGAL_ISSUES_URL = 'https://github.com/sidart10/skilltome/issues';

/**
 * Optional future voluntary support URL (e.g. Buy Me a Coffee or GitHub Sponsors).
 * Intentionally null while Skilltome operates strictly non-commercially with zero payouts.
 * Flip to a verified URL only when explicitly authorized.
 */
export const LEGAL_SUPPORT_URL: string | null = null;

export const COMMUNITY_LINKS = {
  site: 'https://skilltome.xyz',
  substack: 'https://skilltome.substack.com',
  youtube: 'https://www.youtube.com/@skilltome',
  linkedin: 'https://www.linkedin.com/company/skilltome',
  bluesky: 'https://bsky.app/profile/skilltome.bsky.social',
  github: 'https://github.com/sidart10/skilltome',
} as const;

/**
 * External service providers reached by Skilltome's browser pages or Worker API.
 * Pinned against apps/web/src/pages/privacy.astro by apps/web/test/storefront.test.js.
 */
export const LEGAL_PROVIDERS = [
  'Cloudflare',
  'Google Fonts',
  'GitHub',
  'Google',
  'AgentMail',
] as const;

/**
 * Browser storage keys and cookies set by Skilltome.
 * Pinned against apps/web/src/pages/privacy.astro by apps/web/test/storefront.test.js.
 */
export const LEGAL_BROWSER_STORAGE = [
  'skilltome-theme',
  'skilltome-my-kit',
  'skilltome-consent-pending',
  'session cookie',
] as const;

/**
 * D1 tables holding account, feature, or anonymous telemetry records.
 * Pinned against apps/mcp-worker/migrations/*.sql and privacy.astro.
 */
export const LEGAL_DATA_TABLES = [
  'user',
  'account',
  'session',
  'verification',
  'rate_limit',
  'kits',
  'kit_items',
  'mcp_tokens',
  'oauth_clients',
  'oauth_codes',
  'oauth_tokens',
  'mcp_call_logs',
  'submissions',
  'telemetry_events',
  'telemetry_daily',
] as const;
