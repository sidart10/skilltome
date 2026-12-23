import {
  ALLOWED_SPDX_LICENSES,
  isAllowedLicense,
  isBlockedProprietarySource,
  isParentOfBlockedProprietarySource,
} from './licenses.js';

export const COMPONENT_TYPES = Object.freeze([
  'skill',
  'plugin',
  'mcp',
  'agent',
  'team',
  'routine',
]);

export const COMPONENT_TYPE_SUBDIRS = Object.freeze({
  skill: 'skills',
  plugin: 'plugins',
  mcp: 'mcps',
  agent: 'agents',
  team: 'teams',
  routine: 'routines',
});

export const REGISTRY_SUBDIRS = Object.freeze(
  COMPONENT_TYPES.map((t) => COMPONENT_TYPE_SUBDIRS[t])
);

export const REGISTRY_MANIFEST_PATH_RE = new RegExp(
  `^registry/(${REGISTRY_SUBDIRS.join('|')})/[a-z0-9-]+\\.json$`
);

export function getRegistrySubdirForType(type) {
  return Object.hasOwn(COMPONENT_TYPE_SUBDIRS, type) ? COMPONENT_TYPE_SUBDIRS[type] : null;
}

export const STOREFRONT_CATEGORIES = Object.freeze([
  'product',
  'video-film',
  'audio-voice',
  'design',
  'engineering',
  'research',
  'writing',
  'cloud-data',
  'automation',
  'security',
  '3d-printing',
  'everyday',
  'agent-teams',
]);

export const ARTIFACT_SEEDS = Object.freeze([
  'layered-glass-planes',
  'frosted-orb-ring',
  'translucent-hex-prism',
  'concentric-halo-disc',
  'sculpted-wave-ribbon',
  'faceted-crystal-cube',
]);

export const SECURITY_VERDICTS = Object.freeze(['pass', 'reviewed', 'llm-reviewed', 'reject']);
export const QUALITY_TIERS = Object.freeze(['featured', 'listed']);

export const CORE_HARNESS_IDS = Object.freeze([
  'claude-code',
  'codex',
  'cursor',
  'opencode',
  'gemini-cli',
  'copilot-cli',
]);

export const HARNESS_IDS = Object.freeze([
  ...CORE_HARNESS_IDS,
  'chatgpt',
  'antigravity',
  'grok-bot',
  'grok-build',
]);

export const HARNESS_COMPAT_STATES = Object.freeze(['native', 'adapted', 'unsupported']);

export const SOURCE_KINDS = Object.freeze(['git', 'remote-mcp', 'marketplace-listing']);
export const REMOTE_MCP_AUTH_MODES = Object.freeze(['none', 'oauth2', 'bearer', 'header']);
export const MARKETPLACE_LISTING_HOSTS = Object.freeze(['x.ai', 'grok.com', 'chatgpt.com']);

export function isAllowlistedMarketplaceHost(hostname) {
  if (typeof hostname !== 'string' || !hostname.trim()) return false;
  const clean = hostname.toLowerCase().replace(/\.+$/, '');
  return MARKETPLACE_LISTING_HOSTS.some((base) => clean === base || clean.endsWith(`.${base}`));
}

export const LIFECYCLE_STATES = Object.freeze([
  'active',
  'drift-hold',
  'quarantined',
  'tombstoned',
  'removed',
]);

export const MIN_LISTED_CRAFT_SCORE = 70;
export const MIN_FEATURED_CRAFT_SCORE = 85;

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const CATEGORY_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const REVERSE_DNS_NAMESPACE_RE =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+\/[a-z0-9._-]+$/i;
const ISO_8601_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const SHA40_RE = /^[0-9a-f]{40}$/;
const PLACEHOLDER_SHA40 = '0'.repeat(40);
const SHA256_RE = /^[0-9a-f]{64}$/;
const SEMVER_SHORT_RE = /^\d+\.\d+(?:\.\d+)?$/;

/**
 * Rejects path traversal, leading slashes, backslashes, or null bytes.
 * Empty string "" is allowed (represents repository root).
 * @param {unknown} p
 */
export function isSafeRelativePath(p) {
  if (typeof p !== 'string') return false;
  if (p === '') return true;
  if (
    /[\x00-\x1f\x7f`?#]/.test(p) ||
    /^[a-zA-Z]:/.test(p) ||
    p.includes('\\') ||
    p.startsWith('/') ||
    p.endsWith('/')
  ) {
    return false;
  }
  const segments = p.split('/');
  return segments.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isPrivateOrReservedIpv4(host) {
  // Reject non-dotted integer / hex / octal IPv4 forms (e.g. 2130706434, 0x7f000001)
  if (/^(?:\d+|0x[0-9a-f]+)$/i.test(host)) return true;
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^(?:0|[1-9]\d{0,2}|0[0-7]+|0x[0-9a-f]+)$/i.test(p))) {
    return false;
  }
  const octets = parts.map((p) => {
    if (/^0x/i.test(p)) return Number.parseInt(p, 16);
    if (p.length > 1 && p.startsWith('0')) return Number.parseInt(p, 8);
    return Number.parseInt(p, 10);
  });
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isPrivateOrReservedIpv6(rawHost) {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host.includes(':')) return false;
  if (host === '::' || host === '::1' || host === '0:0:0:0:0:0:0:1' || host === '0:0:0:0:0:0:0:0') return true;
  if (host.startsWith('::ffff:')) return true;
  if (/^f[cd][0-9a-f]{2}:/.test(host)) return true; // fc00::/7 ULA
  if (/^fe[89ab][0-9a-f]:/.test(host)) return true; // fe80::/10 link-local
  return false;
}

export function parseSafeHttpsUrl(raw, { allowLoopback = false } = {}) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const trimmed = raw.trim();
  // Reject empty or non-empty userinfo (e.g. https://@host/path)
  if (/^https:\/\/[^/?#]*@/i.test(trimmed)) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (!allowLoopback) {
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      isPrivateOrReservedIpv4(host) ||
      isPrivateOrReservedIpv6(host)
    ) {
      return null;
    }
  }
  return parsed;
}

function normalizeRelativeSegment(raw) {
  let clean = String(raw ?? '').trim().replace(/\\/g, '/');
  while (clean.startsWith('./')) clean = clean.slice(2);
  clean = clean.replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
  if (clean === '.') return '';
  return clean;
}

/**
 * Normalizes a GitHub repo string or HTTPS URL into lowercase `owner/repo`.
 * Returns `null` if input cannot be parsed cleanly.
 * @param {unknown} raw
 */
export function normalizeGitHubRepo(raw) {
  if (typeof raw !== 'string') return null;
  let input = raw.trim();
  if (!input) return null;
  if (/^https?:\/\//i.test(input)) {
    let url;
    try {
      url = new URL(input);
    } catch {
      return null;
    }
    const host = url.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') return null;
    const parts = url.pathname.replace(/^\/+|\/+$/g, '').split('/');
    if (parts.length < 2) return null;
    input = `${parts[0]}/${parts[1]}`;
  }
  input = input.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  if (!GITHUB_REPO_RE.test(input)) return null;
  return input.toLowerCase();
}

/**
 * Computes the canonical deduplication key for a manifest `source` block:
 * - `git`: `git:<owner>/<repo>:<normPath>[?include=<sorted,csv>]`
 * - `remote-mcp`: `remote:<origin><normPath>`
 * @param {unknown} source
 */
export function canonicalKey(source) {
  if (!isPlainObject(source)) {
    throw new Error('canonicalKey requires a source object');
  }
  const kind = source.kind ?? 'git';
  if (kind === 'remote-mcp') {
    const url = parseSafeHttpsUrl(source.remoteUrl);
    if (!url) {
      throw new Error('canonicalKey requires a valid HTTPS source.remoteUrl for remote-mcp');
    }
    const normHost = url.hostname.toLowerCase().replace(/\.+$/, '');
    const portSuffix = url.port && url.port !== '443' ? `:${url.port}` : '';
    const normPath = url.pathname.replace(/\/+/g, '/').replace(/\/+$/, '');
    return `remote:https://${normHost}${portSuffix}${normPath}`;
  }
  if (kind === 'marketplace-listing') {
    const url = parseSafeHttpsUrl(source.listingUrl);
    if (!url || !isAllowlistedMarketplaceHost(url.hostname)) {
      throw new Error('canonicalKey requires an allowlisted HTTPS source.listingUrl for marketplace-listing');
    }
    const normHost = url.hostname.toLowerCase().replace(/\.+$/, '');
    const portSuffix = url.port && url.port !== '443' ? `:${url.port}` : '';
    const normPath = url.pathname.replace(/\/+/g, '/').replace(/\/+$/, '');
    return `marketplace:https://${normHost}${portSuffix}${normPath}`;
  }
  if (kind !== 'git') {
    throw new Error(`Unsupported source.kind "${String(kind)}"`);
  }
  const repo = normalizeGitHubRepo(source.repo);
  if (!repo) {
    throw new Error(`canonicalKey requires a valid GitHub repo (got "${String(source.repo)}")`);
  }
  const normPath = normalizeRelativeSegment(source.path ?? '');
  let includeSuffix = '';
  if (Array.isArray(source.include) && source.include.length > 0) {
    const normalizedIncludes = Array.from(
      new Set(
        source.include
          .map((inc) => normalizeRelativeSegment(inc))
          .filter(Boolean)
      )
    ).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (normalizedIncludes.length > 0) {
      includeSuffix = `?include=${normalizedIncludes.join(',')}`;
    }
  }
  return `git:${repo}:${normPath}${includeSuffix}`;
}

export function namespaceMatchesHostname(namespace, hostname) {
  if (typeof namespace !== 'string' || !REVERSE_DNS_NAMESPACE_RE.test(namespace)) {
    return false;
  }
  const [prefix] = namespace.toLowerCase().split('/');
  const expectedHost = prefix.split('.').reverse().join('.');
  const cleanHost = hostname.toLowerCase().replace(/\.+$/, '');
  return cleanHost === expectedHost || cleanHost.endsWith(`.${expectedHost}`);
}

/**
 * Validates a single Skilltome pointer manifest.
 * Returns `{ valid: boolean, errors: string[] }`.
 * @param {unknown} manifest
 * @param {{ allowPlaceholderCommit?: boolean }} [options]
 */
export function validateManifest(manifest, options = {}) {
  const errors = [];

  if (!isPlainObject(manifest)) {
    return { valid: false, errors: ['Manifest must be a JSON object'] };
  }

  // Top-level id & type
  if (typeof manifest.id !== 'string' || !SLUG_RE.test(manifest.id)) {
    errors.push('id must be a lowercase kebab-case slug (3-64 chars)');
  }
  if (!COMPONENT_TYPES.includes(manifest.type)) {
    errors.push(`type must be one of: ${COMPONENT_TYPES.join(', ')}`);
  }

  // Upstream source block
  const src = manifest.source;
  const sourceKind = isPlainObject(src) ? (src.kind ?? 'git') : 'git';
  if (!isPlainObject(src)) {
    errors.push('source must be an object');
  } else if (!SOURCE_KINDS.includes(sourceKind)) {
    errors.push(`source.kind must be one of: ${SOURCE_KINDS.join(', ')}`);
  } else if (sourceKind === 'remote-mcp') {
    validateRemoteMcpSource(manifest, src, options, errors);
  } else if (sourceKind === 'marketplace-listing') {
    validateMarketplaceListingSource(manifest, src, errors);
  } else {
    validateGitSource(src, options, errors);
  }

  // Everyday storefront metadata block
  const sf = manifest.storefront;
  if (!isPlainObject(sf)) {
    errors.push('storefront must be an object');
  } else {
    if (typeof sf.displayName !== 'string' || sf.displayName.trim().length < 2 || sf.displayName.trim().length > 48) {
      errors.push('storefront.displayName must be 2-48 characters');
    }
    if (typeof sf.category !== 'string' || !CATEGORY_SLUG_RE.test(sf.category)) {
      errors.push('storefront.category must be a lowercase kebab-case slug (3-32 chars, e.g. "design", "video", "3d-printing")');
    }
    if (sf.tags !== undefined) {
      if (
        !Array.isArray(sf.tags) ||
        sf.tags.length > 8 ||
        !sf.tags.every((t) => typeof t === 'string' && CATEGORY_SLUG_RE.test(t))
      ) {
        errors.push('storefront.tags, when provided, must be up to 8 lowercase kebab-case slugs');
      }
    }
    if (sf.experimental !== undefined && typeof sf.experimental !== 'boolean') {
      errors.push('storefront.experimental, when provided, must be a boolean');
    }
    if (typeof sf.tagline !== 'string' || sf.tagline.trim().length < 10 || sf.tagline.trim().length > 120) {
      errors.push('storefront.tagline must be a concise plain-English sentence (10-120 chars)');
    }
    if (sf.plainSummary !== undefined) {
      if (typeof sf.plainSummary !== 'string' || sf.plainSummary.trim().length < 20 || sf.plainSummary.trim().length > 360) {
        errors.push('storefront.plainSummary, when provided, must be 20-360 characters');
      }
    }
    if (!Array.isArray(sf.highlights) || sf.highlights.length < 2 || sf.highlights.length > 4) {
      errors.push('storefront.highlights must contain 2-4 short plain-English chips');
    } else if (!sf.highlights.every((h) => typeof h === 'string' && h.trim().length >= 2 && h.trim().length <= 32)) {
      errors.push('each storefront.highlights entry must be 2-32 characters');
    }
    if (!ARTIFACT_SEEDS.includes(sf.artifactSeed)) {
      errors.push(`storefront.artifactSeed must be one of: ${ARTIFACT_SEEDS.join(', ')}`);
    }
  }

  // Optional verified install metadata
  if (manifest.install !== undefined) {
    validateInstallMetadata(manifest.install, errors);
  }

  // Optional 5-state lifecycle enum or metadata object
  if (manifest.lifecycle !== undefined) {
    validateLifecycle(manifest.lifecycle, errors, manifest.id);
  }

  // Optional audit block (required once compiled into public catalog; optional for raw un-audited submissions)
  if (manifest.audit !== undefined) {
    validateAuditBlock(manifest.audit, errors, { sourceKind });
  }

  return { valid: errors.length === 0, errors };
}

function validateGitSource(src, options, errors) {
  if (typeof src.repo !== 'string' || !GITHUB_REPO_RE.test(src.repo)) {
    errors.push('source.repo must be a valid GitHub "owner/name" identifier');
  }
  if (!isSafeRelativePath(src.path ?? '')) {
    errors.push('source.path must be a safe relative path without leading/trailing slashes or ".."');
  }
  if (typeof src.commit !== 'string' || !SHA40_RE.test(src.commit)) {
    errors.push('source.commit must be a pinned 40-character lowercase hex git SHA (never a branch or tag)');
  } else if (src.commit === PLACEHOLDER_SHA40 && options.allowPlaceholderCommit !== true) {
    errors.push('source.commit cannot be the all-zero pending placeholder SHA');
  }
  if (!isAllowedLicense(src.license)) {
    errors.push(`source.license must be an allowed permissive SPDX id (${ALLOWED_SPDX_LICENSES.join(', ')})`);
  }
  if (typeof src.repo === 'string' && isBlockedProprietarySource(src.repo, src.path ?? '')) {
    errors.push('source points to a blocked proprietary no-redistribution skill path');
  }
  if (src.include !== undefined) {
    if (!Array.isArray(src.include) || src.include.length === 0) {
      errors.push('source.include, when provided, must be a non-empty array of safe relative paths');
    } else if (!src.include.every((item) => typeof item === 'string' && item.length > 0 && isSafeRelativePath(item))) {
      errors.push('source.include entries must be non-empty safe relative paths');
    } else if (typeof src.repo === 'string') {
      const basePath = typeof src.path === 'string' ? src.path : '';
      for (const inc of src.include) {
        const joined = basePath ? `${basePath}/${inc}` : inc;
        if (isBlockedProprietarySource(src.repo, joined)) {
          errors.push(`source.include entry "${inc}" points to a blocked proprietary skill path`);
        } else if (isParentOfBlockedProprietarySource(src.repo, joined)) {
          errors.push(`source.include entry "${inc}" encompasses blocked proprietary skill directories`);
        }
      }
    }
  } else if (typeof src.repo === 'string' && isParentOfBlockedProprietarySource(src.repo, src.path ?? '')) {
    errors.push('source.path encompasses blocked proprietary skill directories without an explicit safe source.include list');
  }
  if (src.requires !== undefined) {
    if (!Array.isArray(src.requires) || !src.requires.every((r) => typeof r === 'string' && SLUG_RE.test(r))) {
      errors.push('source.requires, when provided, must be an array of valid manifest id slugs');
    }
  }
}

function validateRemoteMcpSource(manifest, src, options, errors) {
  if (manifest.type !== 'mcp') {
    errors.push('source.kind "remote-mcp" is only allowed for type "mcp"');
  }
  const remoteUrl = parseSafeHttpsUrl(src.remoteUrl);
  if (!remoteUrl) {
    errors.push('source.remoteUrl must be a public HTTPS URL without embedded credentials');
  }
  if (typeof src.vendor !== 'string' || src.vendor.trim().length < 2 || src.vendor.trim().length > 64) {
    errors.push('source.vendor must be a non-empty string (2-64 chars) for remote-mcp');
  }
  if (typeof src.namespace !== 'string' || !REVERSE_DNS_NAMESPACE_RE.test(src.namespace)) {
    errors.push('source.namespace must be a reverse-DNS identifier (e.g. "com.example/server") for remote-mcp');
  } else if (remoteUrl && !namespaceMatchesHostname(src.namespace, remoteUrl.hostname)) {
    errors.push('source.namespace reverse-DNS prefix must match source.remoteUrl hostname');
  }
  if (src.authMode !== undefined && !REMOTE_MCP_AUTH_MODES.includes(src.authMode)) {
    errors.push(`source.authMode must be one of: ${REMOTE_MCP_AUTH_MODES.join(', ')}`);
  }
  if (src.repo !== undefined && (typeof src.repo !== 'string' || !GITHUB_REPO_RE.test(src.repo))) {
    errors.push('source.repo, when provided on remote-mcp, must be a valid GitHub "owner/name" identifier');
  }
  if (src.commit !== undefined) {
    if (typeof src.commit !== 'string' || !SHA40_RE.test(src.commit)) {
      errors.push('source.commit, when provided on remote-mcp, must be a 40-character lowercase hex git SHA');
    } else if (src.commit === PLACEHOLDER_SHA40 && options.allowPlaceholderCommit !== true) {
      errors.push('source.commit cannot be the all-zero pending placeholder SHA');
    }
  }
  if (src.license !== undefined && !isAllowedLicense(src.license)) {
    errors.push(`source.license, when provided on remote-mcp, must be an allowed permissive SPDX id (${ALLOWED_SPDX_LICENSES.join(', ')})`);
  }
}

const MARKETPLACE_LISTING_TYPES = Object.freeze(['agent', 'plugin', 'team']);

function validateMarketplaceListingSource(manifest, src, errors) {
  if (!MARKETPLACE_LISTING_TYPES.includes(manifest.type)) {
    errors.push(`source.kind "marketplace-listing" is only allowed for types: ${MARKETPLACE_LISTING_TYPES.join(', ')}`);
  }
  const listingUrl = parseSafeHttpsUrl(src.listingUrl);
  if (!listingUrl || !isAllowlistedMarketplaceHost(listingUrl.hostname)) {
    errors.push(
      `source.listingUrl must be an HTTPS URL on an allowlisted marketplace host (${MARKETPLACE_LISTING_HOSTS.join(', ')})`
    );
  }
  if (typeof src.vendor !== 'string' || src.vendor.trim().length < 2 || src.vendor.trim().length > 64) {
    errors.push('source.vendor must be a non-empty string (2-64 chars) for marketplace-listing');
  }
  if (src.marketplace !== undefined && (typeof src.marketplace !== 'string' || !CATEGORY_SLUG_RE.test(src.marketplace))) {
    errors.push('source.marketplace, when provided, must be a lowercase kebab-case slug (3-32 chars)');
  }
  if (src.license !== undefined && !isAllowedLicense(src.license)) {
    errors.push(`source.license, when provided on marketplace-listing, must be an allowed permissive SPDX id (${ALLOWED_SPDX_LICENSES.join(', ')})`);
  }
}

const MARKETPLACE_ID_PATTERNS = Object.freeze({
  'grok-bot': /^[0-9]{1,16}$/,
  'grok-bot-template': /^[A-Za-z0-9_-]{6,64}$/,
  'grok-marketplace': /^[a-z0-9._-]+\/[a-z0-9._-]+$/i,
  chatgpt: /^[A-Za-z0-9_-]{4,96}$/,
  codex: /^[a-z0-9][a-z0-9._-]{0,95}$/i,
  'codex-marketplace': /^[a-z0-9][a-z0-9._-]{0,95}$/i,
  antigravity: /^[a-z0-9][a-z0-9._-]{0,95}$/i,
  'antigravity-marketplace': /^[a-z0-9][a-z0-9._-]{0,95}$/i,
  'claude-official': /^[a-z0-9][a-z0-9._-]{0,95}$/i,
  'mcp-registry': REVERSE_DNS_NAMESPACE_RE,
});

function validateInstallMetadata(install, errors) {
  if (!isPlainObject(install)) {
    errors.push('install, when provided, must be an object');
    return;
  }
  if (install.marketplaceIds !== undefined) {
    if (!isPlainObject(install.marketplaceIds)) {
      errors.push('install.marketplaceIds, when provided, must be an object mapping slug keys to string ids');
    } else {
      for (const [k, v] of Object.entries(install.marketplaceIds)) {
        if (!CATEGORY_SLUG_RE.test(k)) {
          errors.push(`install.marketplaceIds key "${k}" must be a lowercase kebab-case slug`);
        }
        if (typeof v !== 'string' || v.trim().length < 1 || v.trim().length > 128) {
          errors.push(`install.marketplaceIds["${k}"] must be a non-empty string (1-128 chars)`);
        } else if (Object.hasOwn(MARKETPLACE_ID_PATTERNS, k) && !MARKETPLACE_ID_PATTERNS[k].test(v)) {
          errors.push(`install.marketplaceIds["${k}"] has invalid format "${v}"`);
        }
      }
    }
  }
  if (install.mcpbUrl !== undefined && !parseSafeHttpsUrl(install.mcpbUrl)) {
    errors.push('install.mcpbUrl, when provided, must be a public HTTPS URL without credentials');
  }
  if (install.remoteUrl !== undefined && !parseSafeHttpsUrl(install.remoteUrl)) {
    errors.push('install.remoteUrl, when provided, must be a public HTTPS URL without credentials');
  }
  if (install.hasSkillMd !== undefined && typeof install.hasSkillMd !== 'boolean') {
    errors.push('install.hasSkillMd, when provided, must be a boolean');
  }
}

function validateLifecycle(lifecycle, errors, abilityId = null) {
  if (typeof lifecycle === 'string') {
    if (!LIFECYCLE_STATES.includes(lifecycle)) {
      errors.push(`lifecycle must be one of: ${LIFECYCLE_STATES.join(', ')}`);
    }
    return;
  }
  if (!isPlainObject(lifecycle)) {
    errors.push(`lifecycle must be one of: ${LIFECYCLE_STATES.join(', ')} or an object with state`);
    return;
  }
  if (!LIFECYCLE_STATES.includes(lifecycle.state)) {
    errors.push(`lifecycle.state must be one of: ${LIFECYCLE_STATES.join(', ')}`);
  }
  if (lifecycle.reason !== undefined && (typeof lifecycle.reason !== 'string' || lifecycle.reason.length > 240)) {
    errors.push('lifecycle.reason, when provided, must be a string (max 240 chars)');
  }
  if (
    lifecycle.updatedAt !== undefined &&
    (typeof lifecycle.updatedAt !== 'string' ||
      !ISO_8601_RE.test(lifecycle.updatedAt) ||
      Number.isNaN(Date.parse(lifecycle.updatedAt)))
  ) {
    errors.push('lifecycle.updatedAt, when provided, must be a valid ISO-8601 timestamp');
  }
  if (lifecycle.supersededBy !== undefined) {
    if (typeof lifecycle.supersededBy !== 'string' || !SLUG_RE.test(lifecycle.supersededBy)) {
      errors.push('lifecycle.supersededBy, when provided, must be a valid manifest id slug');
    } else if (abilityId && lifecycle.supersededBy === abilityId) {
      errors.push('lifecycle.supersededBy cannot reference the same manifest id');
    }
  }
}

function validateAuditBlock(audit, errors, { sourceKind = 'git' } = {}) {
  if (!isPlainObject(audit)) {
    errors.push('audit must be an object');
    return;
  }
  if (sourceKind === 'remote-mcp' && audit.sourceScanned === true) {
    errors.push('remote-mcp manifests cannot claim sourceScanned: true');
  }
  if (sourceKind === 'marketplace-listing' && audit.sourceScanned === true) {
    errors.push('marketplace-listing manifests cannot claim sourceScanned: true');
  }

  if (typeof audit.contentHash !== 'string' || !SHA256_RE.test(audit.contentHash)) {
    errors.push('audit.contentHash must be a 64-character lowercase hex SHA-256 digest');
  }
  if (typeof audit.rubricVersion !== 'string' || !SEMVER_SHORT_RE.test(audit.rubricVersion)) {
    errors.push('audit.rubricVersion must be a version string like "1.0"');
  }
  if (typeof audit.skillspectorRisk !== 'number' || !Number.isFinite(audit.skillspectorRisk) || audit.skillspectorRisk < 0 || audit.skillspectorRisk > 100) {
    errors.push('audit.skillspectorRisk must be a number between 0 and 100');
  }
  if (!SECURITY_VERDICTS.includes(audit.securityVerdict)) {
    errors.push(`audit.securityVerdict must be one of: ${SECURITY_VERDICTS.join(', ')}`);
  } else if (audit.securityVerdict === 'reject') {
    errors.push('audit.securityVerdict "reject" cannot be published in the catalog');
  }

  if (typeof audit.craftScore !== 'number' || !Number.isFinite(audit.craftScore) || audit.craftScore < 0 || audit.craftScore > 100) {
    errors.push('audit.craftScore must be a number between 0 and 100');
  } else if (audit.craftScore < MIN_LISTED_CRAFT_SCORE) {
    errors.push(`audit.craftScore (${audit.craftScore}) is below the ${MIN_LISTED_CRAFT_SCORE}-point anti-slop catalog bar`);
  }

  if (!QUALITY_TIERS.includes(audit.tier)) {
    errors.push(`audit.tier must be one of: ${QUALITY_TIERS.join(', ')}`);
  } else if (audit.tier === 'featured' && typeof audit.craftScore === 'number' && audit.craftScore < MIN_FEATURED_CRAFT_SCORE) {
    errors.push(`audit.tier "featured" requires audit.craftScore >= ${MIN_FEATURED_CRAFT_SCORE}`);
  }

  const compat = audit.harnessCompat;
  if (!isPlainObject(compat)) {
    errors.push('audit.harnessCompat must be an object mapping harness ids to compatibility states');
  } else {
    for (const h of CORE_HARNESS_IDS) {
      if (!HARNESS_COMPAT_STATES.includes(compat[h])) {
        errors.push(`audit.harnessCompat["${h}"] must be one of: ${HARNESS_COMPAT_STATES.join(', ')}`);
      }
    }
    for (const [k, v] of Object.entries(compat)) {
      if (!CATEGORY_SLUG_RE.test(k)) {
        errors.push(`audit.harnessCompat key "${k}" must be a valid lowercase kebab-case platform slug`);
      } else if (!HARNESS_COMPAT_STATES.includes(v)) {
        errors.push(`audit.harnessCompat["${k}"] must be one of: ${HARNESS_COMPAT_STATES.join(', ')}`);
      }
    }
  }
}

/**
 * Validates a compiled Catalog API v1 index document.
 * Every entry in a compiled catalog MUST carry a valid `audit` block and unique `id`.
 * @param {unknown} catalog
 */
export function validateCatalogIndex(catalog) {
  const errors = [];
  if (!isPlainObject(catalog)) {
    return { valid: false, errors: ['Catalog index must be an object'] };
  }
  if (catalog.version !== '1.0') {
    errors.push('catalog.version must equal "1.0"');
  }
  if (typeof catalog.generatedAt !== 'string' || Number.isNaN(Date.parse(catalog.generatedAt))) {
    errors.push('catalog.generatedAt must be a valid ISO-8601 timestamp');
  }
  if (!Array.isArray(catalog.items)) {
    errors.push('catalog.items must be an array');
    return { valid: false, errors };
  }

  const seenIds = new Set();
  catalog.items.forEach((item, idx) => {
    const res = validateManifest(item);
    if (!item?.audit) {
      errors.push(`items[${idx}]: compiled catalog entries must include an audit block`);
    }
    for (const err of res.errors) {
      errors.push(`items[${idx}] (${item?.id ?? 'unknown'}): ${err}`);
    }
    if (typeof item?.id === 'string') {
      if (seenIds.has(item.id)) {
        errors.push(`items[${idx}]: duplicate manifest id "${item.id}"`);
      }
      seenIds.add(item.id);
    }
  });

  return { valid: errors.length === 0, errors };
}

/**
 * Validates `source.requires` references across a collection of manifests:
 * detects dangling references (missing IDs) and dependency cycles (self or multi-hop).
 * @param {Array<any> | { items: Array<any> } | Map<string, any> | Record<string, any>} input
 */
export function validateRequiresGraph(input) {
  let manifests = [];
  if (Array.isArray(input)) {
    manifests = input;
  } else if (input instanceof Map) {
    manifests = Array.from(input.values());
  } else if (isPlainObject(input) && Array.isArray(input.items)) {
    manifests = input.items;
  } else if (isPlainObject(input)) {
    manifests = Object.values(input);
  }

  const byId = new Map();
  for (const m of manifests) {
    if (m && typeof m === 'object' && typeof m.id === 'string' && m.id.trim()) {
      byId.set(m.id, m);
    }
  }

  const dangling = [];
  const cycles = [];
  const errors = [];
  const sortedIds = Array.from(byId.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  for (const id of sortedIds) {
    const reqs = byId.get(id)?.source?.requires;
    if (!Array.isArray(reqs)) continue;
    for (const depId of reqs) {
      if (typeof depId !== 'string' || !byId.has(depId)) {
        dangling.push({ id, missing: depId });
        errors.push(`Dangling source.requires reference: "${id}" requires missing ability "${String(depId)}"`);
      }
    }
  }

  // 3-color DFS: 0 = unvisited, 1 = visiting, 2 = visited
  const color = new Map();
  const stack = [];
  const seenCycleKeys = new Set();

  function dfs(id) {
    color.set(id, 1);
    stack.push(id);
    const reqs = byId.get(id)?.source?.requires;
    if (Array.isArray(reqs)) {
      const sortedReqs = [...reqs]
        .filter((r) => typeof r === 'string' && byId.has(r))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      for (const depId of sortedReqs) {
        const state = color.get(depId) || 0;
        if (state === 1) {
          const idx = stack.indexOf(depId);
          const cyclePath = [...stack.slice(idx), depId];
          const key = cyclePath.join(' -> ');
          if (!seenCycleKeys.has(key)) {
            seenCycleKeys.add(key);
            cycles.push(cyclePath);
            errors.push(`Cyclic source.requires dependency: ${key}`);
          }
        } else if (state === 0) {
          dfs(depId);
        }
      }
    }
    stack.pop();
    color.set(id, 2);
  }

  for (const id of sortedIds) {
    if ((color.get(id) || 0) === 0) {
      dfs(id);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    dangling,
    cycles,
  };
}

/**
 * Returns the subset of manifests reachable via `source.requires` from `rootIds`
 * so per-ability checks ignore unrelated broken entries elsewhere in a registry.
 * @param {string[]} rootIds
 * @param {Array<any>} allManifests
 */
export function extractReachableManifests(rootIds, allManifests) {
  const byId = new Map();
  for (const m of Array.isArray(allManifests) ? allManifests : []) {
    if (m && typeof m === 'object' && typeof m.id === 'string' && m.id.trim()) {
      byId.set(m.id, m);
    }
  }
  const visited = new Set();
  const queue = Array.isArray(rootIds) ? [...rootIds] : [];
  const out = [];
  while (queue.length > 0) {
    const id = queue.shift();
    if (visited.has(id)) continue;
    visited.add(id);
    const m = byId.get(id);
    if (!m) continue;
    out.push(m);
    if (Array.isArray(m.source?.requires)) {
      for (const dep of m.source.requires) {
        if (typeof dep === 'string' && !visited.has(dep) && byId.has(dep)) {
          queue.push(dep);
        }
      }
    }
  }
  return out;
}
