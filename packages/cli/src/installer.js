import fs from 'node:fs';
import path from 'node:path';
import { computeGitBlobSha } from '@skilltome/inspector';
import { HARNESSES, detectInstalledHarnesses, resolveScopeRoot, resolveTargetHarnesses } from './harnesses.js';
import { SecurityError, assertSafeAbilityId, assertSafeTargetPath, verifyBundlePreflight } from './security.js';
import { getLockfilePath, readLockfile, writeLockfile } from './lockfile.js';
import { extractMcpServerSpec, mergeHarnessMcpConfig, removeHarnessMcpConfig } from './mcp-config.js';
import { fetchUpstreamAbilityFiles, findCatalogItem, loadCatalog } from './catalog.js';

const CLAUDE_HOOK_FILE_RE = /(^|\/)(hooks\/|hooks\.json$|\.claude-plugin\/hooks\.json$|\.claude\/settings\.json$)/i;

/**
 * Validates untrusted `scope` and `targets[]` read from `skilltome.lock.json`.
 * @param {any} entry
 * @param {'project' | 'user'} fallbackScope
 */
function validateLockEntryScopeAndTargets(entry, fallbackScope) {
  const scope = entry?.scope ?? fallbackScope;
  if (scope !== 'project' && scope !== 'user') {
    throw new SecurityError(
      'INVALID_LOCKFILE',
      `Invalid scope "${String(scope)}" in skilltome.lock.json for "${entry?.id || 'unknown'}".`
    );
  }
  const targets = entry?.targets;
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new SecurityError(
      'INVALID_LOCKFILE',
      `Invalid targets list in skilltome.lock.json for "${entry?.id || 'unknown'}".`
    );
  }
  for (const target of targets) {
    if (typeof target !== 'string' || !Object.prototype.hasOwnProperty.call(HARNESSES, target)) {
      throw new SecurityError(
        'INVALID_LOCKFILE',
        `Unknown target harness "${String(target)}" in skilltome.lock.json for "${entry?.id || 'unknown'}".`
      );
    }
  }
  return { scope, targets };
}

/**
 * Checks whether a relative file path is a Claude-specific hook/settings artifact
 * that cannot be natively executed by non-Claude harnesses.
 * @param {string} relPath
 */
function isClaudeOnlyHookFile(relPath) {
  return CLAUDE_HOOK_FILE_RE.test(relPath);
}

/**
 * Atomically writes pre-verified files into `targetDir`.
 * @param {string} targetDir
 * @param {Array<{ path: string, buffer: Buffer }>} verifiedFiles
 */
function writeVerifiedFiles(targetDir, verifiedFiles) {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const file of verifiedFiles) {
    const dest = path.join(targetDir, file.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, file.buffer);
  }
}

/**
 * Creates or replaces a relative symlink at `linkPath` pointing to `targetAbsPath`.
 * @param {string} linkPath
 * @param {string} targetAbsPath
 */
function ensureRelativeSymlink(linkPath, targetAbsPath) {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  try {
    const stat = fs.lstatSync(linkPath);
    if (stat.isSymbolicLink() || stat.isFile()) {
      fs.unlinkSync(linkPath);
    } else if (stat.isDirectory()) {
      fs.rmSync(linkPath, { recursive: true, force: true });
    }
  } catch {
    // Path does not exist yet
  }
  const relTarget = path.relative(path.dirname(linkPath), targetAbsPath);
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(relTarget, linkPath, linkType);
}

/**
 * Installs a single catalog ability into the resolved scope root for the chosen harnesses.
 */
async function installSingleAbility({
  item,
  scopeRoot,
  scope,
  targets,
  dryRun,
  fetchFiles,
  expectedShasOverride = null,
}) {
  assertSafeAbilityId(item.id);

  const fetched = await fetchFiles(item);
  const rawFiles = Array.isArray(fetched) ? fetched : fetched.files;
  const expectedShas = expectedShasOverride || (Array.isArray(fetched) ? null : fetched.expectedShas || null);

  // Determine canonical storage root before writing anything
  const canonicalRel =
    item.type === 'mcp' ? `.agents/mcp/${item.id}` : `.agents/skills/${item.id}`;
  const canonicalAbs = path.join(scopeRoot, canonicalRel);

  // Pre-flight security check: validates ALL paths & blob SHAs BEFORE touching disk
  const { verifiedFiles, blobs } = verifyBundlePreflight({
    targetRoot: canonicalAbs,
    files: rawFiles,
    expectedShas,
  });

  const bridges = [];
  const nativePaths = [];
  const mcpConfigs = [];
  const mcpPreviews = [];
  let mcpServerKey = null;
  let requiredEnv = [];
  const skippedHooks = [];
  const warnings = [];
  let usedCanonical = false;

  if (item.type === 'skill') {
    usedCanonical = true;
    if (!dryRun) {
      writeVerifiedFiles(canonicalAbs, verifiedFiles);
    }
    for (const harnessId of targets) {
      const h = HARNESSES[harnessId];
      const bridgeRel = `${h.skillsDir}/${item.id}`;
      const bridgeAbs = path.join(scopeRoot, bridgeRel);
      if (!dryRun) {
        ensureRelativeSymlink(bridgeAbs, canonicalAbs);
      }
      bridges.push(bridgeRel);
    }
  } else if (item.type === 'mcp') {
    usedCanonical = true;
    const spec = extractMcpServerSpec(item, verifiedFiles);

    if (!dryRun) {
      writeVerifiedFiles(canonicalAbs, verifiedFiles);
    }

    if (spec) {
      mcpServerKey = spec.serverKey;
      requiredEnv = spec.requiredEnv;
      for (const harnessId of targets) {
        const mergeResult = mergeHarnessMcpConfig({
          scopeRoot,
          scope,
          harnessId,
          serverKey: spec.serverKey,
          serverConfig: spec.serverConfig,
          dryRun,
        });
        mcpConfigs.push(mergeResult.relConfigPath);
        mcpPreviews.push(mergeResult);
      }
    } else {
      warnings.push(
        'No machine-readable mcp.json/server.json launch spec in upstream repo; see installed files for server startup instructions.'
      );
    }
  } else {
    // plugin, agent, team
    const hasClaude = targets.includes('claude');
    const nonClaudeTargets = targets.filter((t) => t !== 'claude');

    if (hasClaude) {
      const nativeBase = item.type === 'plugin' ? HARNESSES.claude.pluginsDir : HARNESSES.claude.agentsDir;
      const nativeRel = `${nativeBase}/${item.id}`;
      const nativeAbs = path.join(scopeRoot, nativeRel);
      if (!dryRun) {
        writeVerifiedFiles(nativeAbs, verifiedFiles);
      }
      nativePaths.push(nativeRel);
    }

    if (nonClaudeTargets.length > 0) {
      const portableFiles = [];
      for (const f of verifiedFiles) {
        if (isClaudeOnlyHookFile(f.path)) {
          skippedHooks.push(f.path);
        } else {
          portableFiles.push(f);
        }
      }

      if (portableFiles.length > 0) {
        usedCanonical = true;
        if (!dryRun) {
          writeVerifiedFiles(canonicalAbs, portableFiles);
        }
        for (const harnessId of nonClaudeTargets) {
          const h = HARNESSES[harnessId];
          const bridgeRel = `${h.skillsDir}/${item.id}`;
          const bridgeAbs = path.join(scopeRoot, bridgeRel);
          if (!dryRun) {
            ensureRelativeSymlink(bridgeAbs, canonicalAbs);
          }
          bridges.push(bridgeRel);
        }
      }
    }
  }

  const lockEntry = {
    id: item.id,
    type: item.type,
    scope,
    repo: item.source.repo,
    path: item.source.path ?? '',
    commit: item.source.commit,
    license: item.source.license,
    blobs,
    targets: [...targets].sort(),
    ...(usedCanonical ? { canonicalPath: canonicalRel } : {}),
    ...(bridges.length > 0 ? { bridges: [...bridges].sort() } : {}),
    ...(nativePaths.length > 0 ? { nativePaths: [...nativePaths].sort() } : {}),
    ...(mcpConfigs.length > 0 ? { mcpConfigs: [...mcpConfigs].sort() } : {}),
    ...(mcpServerKey ? { mcpServerKey } : {}),
    ...(requiredEnv.length > 0 ? { requiredEnv } : {}),
    ...(skippedHooks.length > 0 ? { skippedHooks: [...skippedHooks].sort() } : {}),
  };

  return {
    id: item.id,
    type: item.type,
    dryRun,
    targets,
    canonicalPath: usedCanonical ? canonicalRel : null,
    bridges,
    nativePaths,
    mcpConfigs,
    mcpPreviews,
    mcpServerKey,
    requiredEnv,
    skippedHooks,
    warnings,
    lockEntry,
  };
}

/**
 * Adds one or more abilities from the catalog into the workspace/user scope.
 */
export async function addAbilities({
  ids,
  agent,
  scope = 'project',
  cwd = process.cwd(),
  homeDir = process.env.HOME || '',
  dryRun = false,
  catalog,
  catalogPath,
  fetchFiles = fetchUpstreamAbilityFiles,
}) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new Error('Specify at least one ability id to add.');
  }

  for (const id of ids) {
    assertSafeAbilityId(id);
  }

  const loadedCatalog = await loadCatalog({ catalog, catalogPath });
  const scopeRoot = resolveScopeRoot({ scope, cwd, homeDir });
  const targets = resolveTargetHarnesses(agent, { cwd, homeDir });
  const lock = readLockfile(scopeRoot);

  const results = [];
  for (const id of ids) {
    const item = findCatalogItem(loadedCatalog, id);
    if (!item) {
      throw new Error(`Ability "${id}" not found in Skilltome catalog.`);
    }
    const res = await installSingleAbility({
      item,
      scopeRoot,
      scope,
      targets,
      dryRun,
      fetchFiles,
    });
    results.push(res);
    lock.abilities[item.id] = res.lockEntry;
  }

  let lockfilePath = null;
  if (!dryRun) {
    lockfilePath = writeLockfile(scopeRoot, lock);
  }

  return {
    scope,
    scopeRoot,
    targets,
    dryRun,
    lockfilePath,
    results,
  };
}

/**
 * Reproduces exact locked abilities from `skilltome.lock.json`, verifying every blob SHA
 * against the lockfile before writing anything to disk.
 */
export async function syncAbilities({
  scope = 'project',
  cwd = process.cwd(),
  homeDir = process.env.HOME || '',
  dryRun = false,
  fetchFiles = fetchUpstreamAbilityFiles,
}) {
  const scopeRoot = resolveScopeRoot({ scope, cwd, homeDir });
  const lockPath = getLockfilePath(scopeRoot);
  if (!fs.existsSync(lockPath)) {
    throw new Error(`No ${path.basename(lockPath)} found in ${scopeRoot}. Run "skilltome add <id>" first.`);
  }

  const lock = readLockfile(scopeRoot);
  const entries = Object.values(lock.abilities);
  const results = [];

  for (const entry of entries) {
    assertSafeAbilityId(entry.id);
    const { scope: entryScope, targets: entryTargets } = validateLockEntryScopeAndTargets(entry, scope);
    const syntheticItem = {
      id: entry.id,
      type: entry.type,
      source: {
        repo: entry.repo,
        path: entry.path,
        commit: entry.commit,
        license: entry.license,
      },
    };
    const res = await installSingleAbility({
      item: syntheticItem,
      scopeRoot,
      scope: entryScope,
      targets: entryTargets,
      dryRun,
      fetchFiles,
      expectedShasOverride: entry.blobs,
    });
    results.push(res);
  }

  return {
    scope,
    scopeRoot,
    dryRun,
    syncedCount: results.length,
    results,
  };
}

/**
 * Re-verifies pinned SHAs against the catalog and updates installed files + `skilltome.lock.json`.
 */
export async function updateAbilities({
  id = null,
  scope = 'project',
  cwd = process.cwd(),
  homeDir = process.env.HOME || '',
  dryRun = false,
  catalog,
  catalogPath,
  fetchFiles = fetchUpstreamAbilityFiles,
}) {
  const scopeRoot = resolveScopeRoot({ scope, cwd, homeDir });
  const lockPath = getLockfilePath(scopeRoot);
  if (!fs.existsSync(lockPath)) {
    throw new Error(`No ${path.basename(lockPath)} found in ${scopeRoot}.`);
  }

  const loadedCatalog = await loadCatalog({ catalog, catalogPath });
  const lock = readLockfile(scopeRoot);

  const targetIds = id ? [id] : Object.keys(lock.abilities);
  if (targetIds.length === 0) {
    return { scope, scopeRoot, dryRun, updated: [] };
  }

  const updated = [];
  for (const targetId of targetIds) {
    assertSafeAbilityId(targetId);
    const existing = lock.abilities[targetId];
    if (!existing) {
      throw new Error(`Ability "${targetId}" is not installed in ${path.basename(lockPath)}.`);
    }
    const { scope: entryScope, targets: entryTargets } = validateLockEntryScopeAndTargets(existing, scope);
    const item = findCatalogItem(loadedCatalog, targetId);
    if (!item) {
      throw new Error(`Ability "${targetId}" is no longer present in the Skilltome catalog.`);
    }

    const res = await installSingleAbility({
      item,
      scopeRoot,
      scope: entryScope,
      targets: entryTargets,
      dryRun,
      fetchFiles,
    });

    const changed =
      existing.commit !== res.lockEntry.commit ||
      JSON.stringify(existing.blobs) !== JSON.stringify(res.lockEntry.blobs);

    lock.abilities[targetId] = res.lockEntry;
    updated.push({
      id: targetId,
      previousCommit: existing.commit,
      currentCommit: res.lockEntry.commit,
      changed,
      dryRun,
    });
  }

  if (!dryRun) {
    writeLockfile(scopeRoot, lock);
  }

  return {
    scope,
    scopeRoot,
    dryRun,
    updated,
  };
}

/**
 * Cleanly removes an ability: canonical directory, harness symlinks/bridges,
 * native plugin/agent directories, managed MCP config entries, and lockfile entry.
 */
export async function removeAbility({
  id,
  scope = 'project',
  cwd = process.cwd(),
  homeDir = process.env.HOME || '',
}) {
  assertSafeAbilityId(id);
  const scopeRoot = resolveScopeRoot({ scope, cwd, homeDir });
  const lock = readLockfile(scopeRoot);
  const entry = lock.abilities[id];
  if (!entry) {
    throw new Error(`Ability "${id}" is not installed in skilltome.lock.json.`);
  }

  const removedPaths = [];
  const cleanedMcpConfigs = [];

  for (const bridgeRel of entry.bridges || []) {
    const abs = assertSafeTargetPath(scopeRoot, bridgeRel);
    try {
      fs.lstatSync(abs);
      fs.rmSync(abs, { recursive: true, force: true });
      removedPaths.push(bridgeRel);
    } catch {
      // Already gone
    }
  }

  for (const nativeRel of entry.nativePaths || []) {
    const abs = assertSafeTargetPath(scopeRoot, nativeRel);
    if (fs.existsSync(abs)) {
      fs.rmSync(abs, { recursive: true, force: true });
      removedPaths.push(nativeRel);
    }
  }

  if (entry.canonicalPath) {
    const canonicalAbs = assertSafeTargetPath(scopeRoot, entry.canonicalPath);
    if (fs.existsSync(canonicalAbs)) {
      fs.rmSync(canonicalAbs, { recursive: true, force: true });
      removedPaths.push(entry.canonicalPath);
    }
  }

  if (entry.mcpConfigs && entry.mcpServerKey) {
    const entryScope = entry.scope === 'user' || entry.scope === 'project' ? entry.scope : scope;
    for (const harnessId of entry.targets || []) {
      if (typeof harnessId !== 'string' || !Object.prototype.hasOwnProperty.call(HARNESSES, harnessId)) {
        continue;
      }
      const h = HARNESSES[harnessId];
      const relConfigPath = entryScope === 'user' ? h.mcpConfigUser : h.mcpConfigProject;
      assertSafeTargetPath(scopeRoot, relConfigPath);
      if (entry.mcpConfigs.includes(relConfigPath)) {
        const res = removeHarnessMcpConfig({
          scopeRoot,
          relConfigPath,
          harnessId,
          serverKey: entry.mcpServerKey,
        });
        if (res.removed) {
          cleanedMcpConfigs.push(relConfigPath);
        }
      }
    }
  }

  delete lock.abilities[id];
  writeLockfile(scopeRoot, lock);

  return {
    id,
    scope,
    scopeRoot,
    removedPaths,
    cleanedMcpConfigs,
  };
}

/**
 * Runs environment & integrity diagnostics:
 * - Detected harness directories
 * - Lockfile integrity & blob SHA verification on disk
 * - Broken symlinks across harness skills directories
 * - Missing required environment variables for installed MCP servers
 */
export async function runDoctor({
  scope = 'project',
  cwd = process.cwd(),
  homeDir = process.env.HOME || '',
  env = process.env,
} = {}) {
  const scopeRoot = resolveScopeRoot({ scope, cwd, homeDir });
  const harnesses = detectInstalledHarnesses({ cwd, homeDir });
  const issues = [];
  const warnings = [];
  const lockPath = getLockfilePath(scopeRoot);

  let lock = null;
  if (!fs.existsSync(lockPath)) {
    warnings.push('No skilltome.lock.json found in this workspace yet.');
  } else {
    try {
      lock = readLockfile(scopeRoot);
    } catch (err) {
      issues.push({
        kind: 'lockfile-invalid',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  let checkedAbilities = 0;
  if (lock) {
    for (const entry of Object.values(lock.abilities)) {
      checkedAbilities++;

      // Verify blob SHAs on disk for canonical or native installation
      const verifyRoots = [];
      if (entry.canonicalPath) {
        try {
          verifyRoots.push({
            rel: entry.canonicalPath,
            abs: assertSafeTargetPath(scopeRoot, entry.canonicalPath),
            isCanonical: true,
          });
        } catch (err) {
          issues.push({
            kind: 'lockfile-invalid',
            ability: entry.id,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
      for (const np of entry.nativePaths || []) {
        try {
          verifyRoots.push({
            rel: np,
            abs: assertSafeTargetPath(scopeRoot, np),
            isCanonical: false,
          });
        } catch (err) {
          issues.push({
            kind: 'lockfile-invalid',
            ability: entry.id,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      for (const { rel: rootRel, abs: rootDir, isCanonical } of verifyRoots) {
        if (!fs.existsSync(rootDir)) {
          issues.push({
            kind: 'missing-install-dir',
            ability: entry.id,
            message: `Missing installed directory for "${entry.id}": ${rootRel}`,
          });
          continue;
        }
        const isCanonicalAdapted = isCanonical && entry.skippedHooks?.length > 0;

        for (const [relPath, expectedSha] of Object.entries(entry.blobs || {})) {
          if (isCanonicalAdapted && entry.skippedHooks.includes(relPath)) continue;
          let fileAbs;
          try {
            fileAbs = assertSafeTargetPath(rootDir, relPath);
          } catch (err) {
            issues.push({
              kind: 'lockfile-invalid',
              ability: entry.id,
              path: relPath,
              message: err instanceof Error ? err.message : String(err),
            });
            continue;
          }
          if (!fs.existsSync(fileAbs)) {
            issues.push({
              kind: 'missing-file',
              ability: entry.id,
              path: relPath,
              message: `Missing file "${relPath}" in "${entry.id}"`,
            });
            continue;
          }
          const actualSha = computeGitBlobSha(fs.readFileSync(fileAbs));
          if (actualSha !== expectedSha) {
            issues.push({
              kind: 'sha-mismatch',
              ability: entry.id,
              path: relPath,
              message: `Modified or tampered file "${relPath}" in "${entry.id}" (expected ${expectedSha.slice(0, 10)}, got ${actualSha.slice(0, 10)})`,
            });
          }
        }
      }

      // Check harness symlinks/bridges
      for (const bridgeRel of entry.bridges || []) {
        let bridgeAbs;
        try {
          bridgeAbs = assertSafeTargetPath(scopeRoot, bridgeRel);
        } catch (err) {
          issues.push({
            kind: 'lockfile-invalid',
            ability: entry.id,
            path: bridgeRel,
            message: err instanceof Error ? err.message : String(err),
          });
          continue;
        }
        try {
          const lstat = fs.lstatSync(bridgeAbs);
          if (lstat.isSymbolicLink() && !fs.existsSync(bridgeAbs)) {
            issues.push({
              kind: 'broken-symlink',
              ability: entry.id,
              path: bridgeRel,
              message: `Broken symlink at "${bridgeRel}" for "${entry.id}"`,
            });
          }
        } catch {
          issues.push({
            kind: 'missing-bridge',
            ability: entry.id,
            path: bridgeRel,
            message: `Missing harness bridge "${bridgeRel}" for "${entry.id}"`,
          });
        }
      }

      // Check required MCP environment variables
      for (const varName of entry.requiredEnv || []) {
        if (!env || !env[varName]) {
          warnings.push(`Missing environment variable ${varName} required by "${entry.id}".`);
        }
      }
    }
  }

  // Also scan all harness skills directories for stray broken symlinks
  for (const h of Object.values(HARNESSES)) {
    const skillsAbs = path.join(scopeRoot, h.skillsDir);
    if (!fs.existsSync(skillsAbs)) continue;
    for (const dirent of fs.readdirSync(skillsAbs, { withFileTypes: true })) {
      const full = path.join(skillsAbs, dirent.name);
      const rel = path.relative(scopeRoot, full);
      try {
        const lstat = fs.lstatSync(full);
        if (lstat.isSymbolicLink() && !fs.existsSync(full)) {
          const alreadyLogged = issues.some((i) => i.kind === 'broken-symlink' && i.path === rel);
          if (!alreadyLogged) {
            issues.push({
              kind: 'broken-symlink',
              path: rel,
              message: `Broken symlink detected at "${rel}"`,
            });
          }
        }
      } catch {
        // Ignore race conditions
      }
    }
  }

  return {
    healthy: issues.length === 0,
    scope,
    scopeRoot,
    harnesses,
    checkedAbilities,
    issues,
    warnings,
  };
}
