export const CLI_VERSION = '0.2.0';

export {
  HARNESSES,
  HARNESS_NAMES,
  detectInstalledHarnesses,
  getHarnessMcpConfigRelPath,
  resolveScopeRoot,
  resolveTargetHarnesses,
} from './harnesses.js';

export {
  SecurityError,
  assertSafeAbilityId,
  assertSafeTargetPath,
  preflightAbilityBundle,
  verifyBundlePreflight,
} from './security.js';

export {
  LOCKFILE_NAME,
  LOCKFILE_VERSION,
  getLockfilePath,
  normalizeLockfile,
  readLockfile,
  writeLockfile,
} from './lockfile.js';

export {
  extractMcpServerSpec,
  mergeHarnessMcpConfig,
  removeHarnessMcpConfig,
} from './mcp-config.js';

export {
  fetchLifecycleOverrides,
  fetchUpstreamAbilityFiles,
  findCatalogItem,
  formatInspectReport,
  loadCatalog,
  searchCatalog,
} from './catalog.js';

export {
  addAbilities,
  normalizeAbilityLifecycle,
  removeAbility,
  runDoctor,
  syncAbilities,
  updateAbilities,
} from './installer.js';
