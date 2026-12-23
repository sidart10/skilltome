export {
  ALLOWED_SPDX_LICENSES,
  BLOCKED_PROPRIETARY_SOURCES,
  PROPRIETARY_CONTENT_FINGERPRINTS,
  RESTRICTED_LICENSE_PATTERNS,
  hasBlockedProprietaryPaths,
  isAllowedLicense,
  isBlockedProprietaryFingerprint,
  isBlockedProprietarySource,
  isParentOfBlockedProprietarySource,
  isRestrictedLicenseText,
  normalizeTextForFingerprint,
} from './licenses.js';

export {
  DANGEROUS_ENV_KEYS,
  EXEC_FILE_RE,
  QUERY_SECRET_RE,
  SERVER_JSON_REGISTRY_TYPES,
  extractMcpServerSpec,
  isStrictPinnedVersion,
  validateServerJson,
} from './mcp-server.js';

export {
  HARNESS_CAPABILITY_RULES,
  evaluateHarnessCompat,
  getHarnessCompatState,
  isAbilityCompatibleWithHarness,
} from './harnesses.js';

export { searchAbilities } from './search.js';

export {
  STARTER_KITS,
  getStarterKitBySlug,
  resolveStarterKit,
} from './starter-kits.js';

export {
  ARTIFACT_SEEDS,
  COMPONENT_TYPES,
  COMPONENT_TYPE_SUBDIRS,
  CORE_HARNESS_IDS,
  HARNESS_COMPAT_STATES,
  HARNESS_IDS,
  LIFECYCLE_STATES,
  MARKETPLACE_LISTING_HOSTS,
  MIN_FEATURED_CRAFT_SCORE,
  MIN_LISTED_CRAFT_SCORE,
  QUALITY_TIERS,
  REGISTRY_MANIFEST_PATH_RE,
  REGISTRY_SUBDIRS,
  REMOTE_MCP_AUTH_MODES,
  SECURITY_VERDICTS,
  SOURCE_KINDS,
  STOREFRONT_CATEGORIES,
  canonicalKey,
  extractReachableManifests,
  getRegistrySubdirForType,
  isAllowlistedMarketplaceHost,
  isSafeRelativePath,
  namespaceMatchesHostname,
  normalizeGitHubRepo,
  parseSafeHttpsUrl,
  validateCatalogIndex,
  validateManifest,
  validateRequiresGraph,
} from './validator.js';
