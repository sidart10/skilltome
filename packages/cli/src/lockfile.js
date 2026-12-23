import fs from 'node:fs';
import path from 'node:path';
import { assertNoSymlinkEscape, assertSafeAbilityId } from './security.js';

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
      abilities: Object.create(null),
    };
  }
  assertNoSymlinkEscape(scopeRoot, LOCKFILE_NAME);
  const raw = fs.readFileSync(lockPath, 'utf8');
  const parsed = JSON.parse(raw);
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    !parsed.abilities ||
    typeof parsed.abilities !== 'object' ||
    Array.isArray(parsed.abilities)
  ) {
    throw new Error(`Invalid lockfile format at ${lockPath}`);
  }
  return normalizeLockfile(parsed);
}

/**
 * Produces a deterministic, sorted-key lockfile structure.
 * @param {{ version?: string, abilities?: Record<string, any> }} lock
 */
export function normalizeLockfile(lock) {
  const sortedAbilities = Object.create(null);
  const abilitiesInput = lock?.abilities && typeof lock.abilities === 'object' && !Array.isArray(lock.abilities)
    ? lock.abilities
    : {};
  const ids = Object.keys(abilitiesInput).sort();

  for (const id of ids) {
    assertSafeAbilityId(id);
    const entry = abilitiesInput[id];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Invalid lockfile entry for "${id}".`);
    }
    const sortedBlobs = Object.create(null);
    const blobsInput = entry.blobs && typeof entry.blobs === 'object' && !Array.isArray(entry.blobs)
      ? entry.blobs
      : {};
    for (const relPath of Object.keys(blobsInput).sort()) {
      sortedBlobs[relPath] = blobsInput[relPath];
    }

    const normalized = {
      id: entry.id || id,
      type: entry.type,
      scope: entry.scope || 'project',
      ...(entry.sourceKind ? { sourceKind: entry.sourceKind } : {}),
      ...(entry.remoteUrl ? { remoteUrl: entry.remoteUrl } : {}),
      ...(entry.repo !== undefined ? { repo: entry.repo } : {}),
      path: entry.path ?? '',
      ...(entry.commit !== undefined ? { commit: entry.commit } : {}),
      ...(entry.license !== undefined ? { license: entry.license } : {}),
      blobs: sortedBlobs,
      targets: Array.from(new Set(Array.isArray(entry.targets) ? entry.targets : [])).sort(),
    };

    if (Array.isArray(entry.include) && entry.include.length > 0) {
      normalized.include = Array.from(new Set(entry.include.filter((x) => typeof x === 'string'))).sort();
    }
    if (entry.canonicalPath) normalized.canonicalPath = entry.canonicalPath;
    if (Array.isArray(entry.bridges) && entry.bridges.length > 0) {
      normalized.bridges = Array.from(new Set(entry.bridges)).sort();
    }
    if (Array.isArray(entry.nativePaths) && entry.nativePaths.length > 0) {
      normalized.nativePaths = Array.from(new Set(entry.nativePaths)).sort();
    }
    if (Array.isArray(entry.mcpConfigs) && entry.mcpConfigs.length > 0) {
      normalized.mcpConfigs = Array.from(new Set(entry.mcpConfigs)).sort();
    }
    if (entry.mcpServerKey) normalized.mcpServerKey = entry.mcpServerKey;
    if (Array.isArray(entry.requiredEnv) && entry.requiredEnv.length > 0) {
      normalized.requiredEnv = Array.from(new Set(entry.requiredEnv)).sort();
    }
    if (Array.isArray(entry.skippedHooks) && entry.skippedHooks.length > 0) {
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
 * Writes `skilltome.lock.json` deterministically and atomically to disk.
 * @param {string} scopeRoot
 * @param {{ version?: string, abilities: Record<string, any> }} lock
 */
export function writeLockfile(scopeRoot, lock) {
  const lockPath = getLockfilePath(scopeRoot);
  const normalized = normalizeLockfile(lock);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  assertNoSymlinkEscape(scopeRoot, LOCKFILE_NAME);
  const tmpPath = `${lockPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, lockPath);
  return lockPath;
}
