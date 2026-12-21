import fs from 'node:fs';
import path from 'node:path';

export const LOCKFILE_NAME = 'skilltome.lock.json';
export const LOCKFILE_VERSION = '1.0';

/**
 * Returns the absolute path to `skilltome.lock.json` for the given scope root.
 * @param {string} scopeRoot
 */
export function getLockfilePath(scopeRoot) {
  return path.join(path.resolve(scopeRoot), LOCKFILE_NAME);
}

/**
 * Reads `skilltome.lock.json` if it exists, or returns an empty normalized lockfile object.
 * @param {string} scopeRoot
 */
export function readLockfile(scopeRoot) {
  const lockPath = getLockfilePath(scopeRoot);
  if (!fs.existsSync(lockPath)) {
    return {
      version: LOCKFILE_VERSION,
      abilities: {},
    };
  }
  const raw = fs.readFileSync(lockPath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || typeof parsed.abilities !== 'object') {
    throw new Error(`Invalid lockfile format at ${lockPath}`);
  }
  return normalizeLockfile(parsed);
}

/**
 * Produces a deterministic, sorted-key lockfile structure.
 * @param {{ version?: string, abilities?: Record<string, any> }} lock
 */
export function normalizeLockfile(lock) {
  const sortedAbilities = {};
  const ids = Object.keys(lock.abilities || {}).sort();

  for (const id of ids) {
    const entry = lock.abilities[id];
    const sortedBlobs = {};
    for (const relPath of Object.keys(entry.blobs || {}).sort()) {
      sortedBlobs[relPath] = entry.blobs[relPath];
    }

    const normalized = {
      id: entry.id || id,
      type: entry.type,
      scope: entry.scope || 'project',
      repo: entry.repo,
      path: entry.path ?? '',
      commit: entry.commit,
      license: entry.license,
      blobs: sortedBlobs,
      targets: Array.from(new Set(entry.targets || [])).sort(),
    };

    if (entry.canonicalPath) normalized.canonicalPath = entry.canonicalPath;
    if (entry.bridges && entry.bridges.length > 0) {
      normalized.bridges = Array.from(new Set(entry.bridges)).sort();
    }
    if (entry.nativePaths && entry.nativePaths.length > 0) {
      normalized.nativePaths = Array.from(new Set(entry.nativePaths)).sort();
    }
    if (entry.mcpConfigs && entry.mcpConfigs.length > 0) {
      normalized.mcpConfigs = Array.from(new Set(entry.mcpConfigs)).sort();
    }
    if (entry.mcpServerKey) normalized.mcpServerKey = entry.mcpServerKey;
    if (entry.requiredEnv && entry.requiredEnv.length > 0) {
      normalized.requiredEnv = Array.from(new Set(entry.requiredEnv)).sort();
    }
    if (entry.skippedHooks && entry.skippedHooks.length > 0) {
      normalized.skippedHooks = Array.from(new Set(entry.skippedHooks)).sort();
    }

    sortedAbilities[id] = normalized;
  }

  return {
    version: LOCKFILE_VERSION,
    abilities: sortedAbilities,
  };
}

/**
 * Writes `skilltome.lock.json` deterministically to disk.
 * @param {string} scopeRoot
 * @param {{ version?: string, abilities: Record<string, any> }} lock
 */
export function writeLockfile(scopeRoot, lock) {
  const lockPath = getLockfilePath(scopeRoot);
  const normalized = normalizeLockfile(lock);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  fs.writeFileSync(lockPath, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
  return lockPath;
}
