export const LEGAL_OPERATOR = 'Sid Dani';
export const LEGAL_SERVICE_NAME = 'Skilltome';
export const LEGAL_CONTACT_EMAIL = 'hello@skilltome.xyz';
export const LEGAL_GOVERNING_LAW = 'State of California, United States';
export const LEGAL_LAST_UPDATED = 'December 21, 2026';
export const LEGAL_LAST_UPDATED_ISO = '2026-12-21';
export const LEGAL_ISSUES_URL = 'https://github.com/sidart10/skilltome/issues';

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
  'submissions',
  'telemetry_events',
  'telemetry_daily',
] as const;
