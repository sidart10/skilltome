import {
  ALLOWED_SPDX_LICENSES,
  isAllowedLicense,
  isBlockedProprietarySource,
  isParentOfBlockedProprietarySource,
} from './licenses.js';

export const COMPONENT_TYPES = Object.freeze(['skill', 'plugin', 'mcp', 'agent', 'team']);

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

export const SECURITY_VERDICTS = Object.freeze(['pass', 'reviewed', 'reject']);
export const QUALITY_TIERS = Object.freeze(['featured', 'listed']);

export const HARNESS_IDS = Object.freeze([
  'claude-code',
  'codex',
  'cursor',
  'opencode',
  'gemini-cli',
  'copilot-cli',
]);

export const HARNESS_COMPAT_STATES = Object.freeze(['native', 'adapted', 'unsupported']);

export const MIN_LISTED_CRAFT_SCORE = 70;
export const MIN_FEATURED_CRAFT_SCORE = 85;

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const CATEGORY_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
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

/**
 * Validates a single Skilltome pointer manifest.
 * Returns `{ valid: boolean, errors: string[] }`.
 * @param {unknown} manifest
 * @param {{ allowPlaceholderCommit?: boolean }} [options]
 */
export function validateManifest(manifest, options = {}) {
  const errors = [];

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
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
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    errors.push('source must be an object');
  } else {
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

  // Everyday storefront metadata block
  const sf = manifest.storefront;
  if (!sf || typeof sf !== 'object' || Array.isArray(sf)) {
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

  // Optional audit block (required once compiled into public catalog; optional for raw un-audited submissions)
  if (manifest.audit !== undefined) {
    validateAuditBlock(manifest.audit, errors);
  }

  return { valid: errors.length === 0, errors };
}

function validateAuditBlock(audit, errors) {
  if (!audit || typeof audit !== 'object' || Array.isArray(audit)) {
    errors.push('audit must be an object');
    return;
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
  if (!compat || typeof compat !== 'object' || Array.isArray(compat)) {
    errors.push('audit.harnessCompat must be an object mapping harness ids to compatibility states');
  } else {
    for (const h of HARNESS_IDS) {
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
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) {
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
