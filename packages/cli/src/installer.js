import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  COMPONENT_TYPES,
  LIFECYCLE_STATES,
  extractReachableManifests,
  isSafeRelativePath,
  parseSafeHttpsUrl,
  validateRequiresGraph,
} from '@skilltome/schema';
import { computeGitBlobSha } from '@skilltome/inspector';
import { HARNESSES, detectInstalledHarnesses, getHarnessMcpConfigRelPath, resolveScopeRoot, resolveTargetHarnesses } from './harnesses.js';
import {
  SecurityError,
  assertNoSymlinkEscape,
  assertSafeAbilityId,
  assertSafeTargetPath,
  verifyBundlePreflight,
} from './security.js';
import { getLockfilePath, readLockfile, writeLockfile } from './lockfile.js';
import {
  extractMcpServerSpec,
  mergeHarnessMcpConfig,
  preflightHarnessMcpConfig,
  removeHarnessMcpConfig,
} from './mcp-config.js';
import { fetchUpstreamAbilityFiles, findCatalogItem, loadCatalog, stripUnsafeText } from './catalog.js';

const CLAUDE_HOOK_FILE_RE = /(^|\/)(hooks\/|hooks\.json$|\.claude-plugin\/hooks\.json$|\.claude\/settings\.json$)/i;
const GITHUB_REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const SHA40_RE = /^[0-9a-f]{40}$/;
const PLACEHOLDER_SHA40 = '0'.repeat(40);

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
  const normalizedTargets = [];
  for (const target of targets) {
    if (typeof target !== 'string') {
      throw new SecurityError(
        'INVALID_LOCKFILE',
        `Unknown target harness "${String(target)}" in skilltome.lock.json for "${entry?.id || 'unknown'}".`
      );
    }
    // Migrate legacy v0.1.0 lockfiles that recorded the removed "grokbot" CLI target
    const mapped = target === 'grokbot' ? 'grok-build' : target;
    if (!Object.prototype.hasOwnProperty.call(HARNESSES, mapped)) {
      throw new SecurityError(
        'INVALID_LOCKFILE',
        `Unknown target harness "${String(target)}" in skilltome.lock.json for "${entry?.id || 'unknown'}".`
      );
    }
    if (!normalizedTargets.includes(mapped)) {
      normalizedTargets.push(mapped);
    }
  }
  return { scope, targets: normalizedTargets };
}

function validateLockEntryProvenance(entry) {
  if (!COMPONENT_TYPES.includes(entry?.type)) {
    throw new SecurityError('INVALID_LOCKFILE', `Invalid component type "${String(entry?.type)}" for "${entry?.id}".`);
  }
  if (entry?.sourceKind === 'remote-mcp') {
    if (entry.type !== 'mcp') {
      throw new SecurityError(
        'INVALID_LOCKFILE',
        `Remote MCP sourceKind is only valid for type "mcp" (got "${String(entry.type)}") for "${entry?.id}".`
      );
    }
    if (!parseSafeHttpsUrl(entry.remoteUrl)) {
      throw new SecurityError(
        'INVALID_LOCKFILE',
        `Invalid remoteUrl "${String(entry.remoteUrl)}" in lockfile for "${entry?.id}".`
      );
    }
    if (entry.repo !== undefined && (typeof entry.repo !== 'string' || !GITHUB_REPO_RE.test(entry.repo))) {
      throw new SecurityError('INVALID_LOCKFILE', `Invalid repo "${String(entry.repo)}" in lockfile for "${entry?.id}".`);
    }
    if (
      entry.commit !== undefined &&
      (typeof entry.commit !== 'string' || !SHA40_RE.test(entry.commit) || entry.commit === PLACEHOLDER_SHA40)
    ) {
      throw new SecurityError('INVALID_LOCKFILE', `Invalid commit SHA "${String(entry.commit)}" in lockfile for "${entry?.id}".`);
    }
    if (!isSafeRelativePath(entry?.path ?? '')) {
      throw new SecurityError('INVALID_LOCKFILE', `Unsafe path "${String(entry?.path)}" in lockfile for "${entry?.id}".`);
    }
    if (entry.blobs !== undefined) {
      if (!entry.blobs || typeof entry.blobs !== 'object' || Array.isArray(entry.blobs)) {
        throw new SecurityError('INVALID_LOCKFILE', `Invalid blobs map in lockfile for "${entry?.id}".`);
      }
      for (const [rel, sha] of Object.entries(entry.blobs)) {
        if (!isSafeRelativePath(rel) || typeof sha !== 'string' || !SHA40_RE.test(sha)) {
          throw new SecurityError('INVALID_LOCKFILE', `Invalid blob entry "${rel}" in lockfile for "${entry?.id}".`);
        }
      }
    }
    return;
  }
  if (typeof entry?.repo !== 'string' || !GITHUB_REPO_RE.test(entry.repo)) {
    throw new SecurityError('INVALID_LOCKFILE', `Invalid repo "${String(entry?.repo)}" in lockfile for "${entry?.id}".`);
  }
  if (typeof entry?.commit !== 'string' || !SHA40_RE.test(entry.commit) || entry.commit === PLACEHOLDER_SHA40) {
    throw new SecurityError('INVALID_LOCKFILE', `Invalid commit SHA "${String(entry?.commit)}" in lockfile for "${entry?.id}".`);
  }
  if (!isSafeRelativePath(entry?.path ?? '')) {
    throw new SecurityError('INVALID_LOCKFILE', `Unsafe path "${String(entry?.path)}" in lockfile for "${entry?.id}".`);
  }
  if (!entry?.blobs || typeof entry.blobs !== 'object' || Array.isArray(entry.blobs) || Object.keys(entry.blobs).length === 0) {
    throw new SecurityError('INVALID_LOCKFILE', `Missing or empty blobs map in lockfile for "${entry?.id}".`);
  }
  for (const [rel, sha] of Object.entries(entry.blobs)) {
    if (!isSafeRelativePath(rel) || typeof sha !== 'string' || !SHA40_RE.test(sha)) {
      throw new SecurityError('INVALID_LOCKFILE', `Invalid blob entry "${rel}" in lockfile for "${entry?.id}".`);
    }
  }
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
 * Atomically replaces `targetRel` under `scopeRoot` using a fresh staging dir so
 * stale files deleted in newer upstream versions never remain on disk and intermediate
 * symlinks can never escape `scopeRoot`.
 */
function writeVerifiedFilesAtomic(
  scopeRoot,
  targetRel,
  verifiedFiles,
  { isManaged = true, force = false, backupLabel = 'item' } = {}
) {
  assertNoSymlinkEscape(scopeRoot, targetRel, { allowFinalSymlink: true });
  const parentRel = path.posix.dirname(targetRel);
  const targetName = path.posix.basename(targetRel);
  const parentAbs = path.join(path.resolve(scopeRoot), parentRel);
  fs.mkdirSync(parentAbs, { recursive: true });
  assertNoSymlinkEscape(scopeRoot, parentRel);

  const stageDir = fs.mkdtempSync(path.join(parentAbs, `.tmp-${targetName}-`));
  const backupDir = path.join(parentAbs, `.bak-${targetName}-${process.pid}-${Date.now()}`);
  const finalAbs = path.join(parentAbs, targetName);
  let movedOld = false;
  let movedToUserBackup = null;

  try {
    for (const file of verifiedFiles) {
      const dest = assertSafeTargetPath(stageDir, file.path);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, file.buffer);
    }

    let existingStat = null;
    try {
      existingStat = fs.lstatSync(finalAbs);
    } catch (err) {
      if (err && err.code !== 'ENOENT') throw err;
    }

    if (existingStat) {
      if (existingStat.isSymbolicLink() || existingStat.isFile()) {
        fs.unlinkSync(finalAbs);
      } else if (existingStat.isDirectory()) {
        if (!isManaged && !force) {
          throw new Error(
            `Refusing to replace existing unmanaged directory at "${targetRel}". Move it or pass --force (will back up to .skilltome/backup/).`
          );
        }
        if (!isManaged) {
          const userBackupRel = `.skilltome/backup/${Date.now()}-${backupLabel}`;
          movedToUserBackup = assertNoSymlinkEscape(scopeRoot, userBackupRel);
          fs.mkdirSync(path.dirname(movedToUserBackup), { recursive: true });
          fs.renameSync(finalAbs, movedToUserBackup);
        } else {
          fs.renameSync(finalAbs, backupDir);
          movedOld = true;
        }
      }
    }
    fs.renameSync(stageDir, finalAbs);
    if (movedOld) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
  } catch (err) {
    if (movedOld && fs.existsSync(backupDir)) {
      try {
        fs.renameSync(backupDir, finalAbs);
      } catch {}
    } else if (movedToUserBackup && fs.existsSync(movedToUserBackup)) {
      try {
        fs.renameSync(movedToUserBackup, finalAbs);
      } catch {}
    }
    if (fs.existsSync(stageDir)) {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
    throw err;
  }
}

/**
 * Creates or replaces a relative symlink at `linkRel` pointing to `targetAbsPath`.
 * Refuses to delete an unmanaged real directory unless `force: true` (and moves it to backup).
 */
function ensureRelativeSymlink(
  scopeRoot,
  linkRel,
  targetAbsPath,
  { isManaged = false, force = false, backupLabel = 'skill' } = {}
) {
  const linkPath = assertNoSymlinkEscape(scopeRoot, linkRel, { allowFinalSymlink: true });
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  try {
    const stat = fs.lstatSync(linkPath);
    if (stat.isSymbolicLink() || stat.isFile()) {
      fs.unlinkSync(linkPath);
    } else if (stat.isDirectory()) {
      if (!isManaged && !force) {
        throw new Error(
          `Refusing to replace existing unmanaged directory at "${linkRel}". Move it or pass --force (will back up to .skilltome/backup/).`
        );
      }
      if (!isManaged) {
        const userBackupRel = `.skilltome/backup/${Date.now()}-${backupLabel}`;
        const backupDir = assertNoSymlinkEscape(scopeRoot, userBackupRel);
        fs.mkdirSync(path.dirname(backupDir), { recursive: true });
        fs.renameSync(linkPath, backupDir);
      } else {
        fs.rmSync(linkPath, { recursive: true, force: true });
      }
    }
  } catch (err) {
    if (err && err.code !== 'ENOENT') throw err;
  }
  const relTarget = path.relative(path.dirname(linkPath), targetAbsPath);
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(relTarget, linkPath, linkType);
}

// Legacy v0.1.0 bridge dirs accepted strictly for safe doctor/upgrade/remove cleanup
const LEGACY_BRIDGE_DIRS = Object.freeze(['.agent/skills', '.grokbot/skills']);

function isAllowedManagedPath(id, rel, kind) {
  if (kind === 'canonical') {
    return rel === `.agents/skills/${id}` || rel === `.agents/mcp/${id}`;
  }
  if (kind === 'native') {
    return rel === `.claude/plugins/${id}` || rel === `.claude/agents/${id}`;
  }
  if (kind === 'bridge') {
    return (
      Object.values(HARNESSES).some((h) => rel === `${h.skillsDir}/${id}`) ||
      LEGACY_BRIDGE_DIRS.some((dir) => rel === `${dir}/${id}`)
    );
  }
  return false;
}

function collectRelativeFiles(rootDir, baseDir = rootDir, out = []) {
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const abs = path.join(rootDir, entry.name);
    const rel = path.relative(baseDir, abs).replace(/\\/g, '/');
    if (entry.isSymbolicLink()) {
      out.push({ rel, isSymlink: true });
    } else if (entry.isDirectory()) {
      collectRelativeFiles(abs, baseDir, out);
    } else if (entry.isFile()) {
      out.push({ rel, isSymlink: false });
    }
  }
  return out;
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
  force = false,
  previousEntry = null,
  fetchFiles,
  expectedShasOverride = null,
}) {
  assertSafeAbilityId(item.id);

  if (item.source?.kind === 'marketplace-listing') {
    const listingUrl = item.source.listingUrl || `https://skilltome.xyz/ability/${item.id}`;
    throw new SecurityError(
      'HOSTED_MARKETPLACE_LISTING',
      `"${item.id}" is a hosted first-party marketplace listing (${item.source.vendor || 'vendor'}) with no local files to install. Open ${listingUrl} to add it directly in its native app.`
    );
  }

  if (item.type === 'mcp' && item.source?.kind === 'remote-mcp') {
    const spec = extractMcpServerSpec(item, []);
    if (!spec) {
      throw new Error(
        `Remote MCP ability "${item.id}" does not define a valid safe HTTPS remoteUrl.`
      );
    }

    // Preflight ALL harness MCP configs BEFORE mutating disk
    for (const harnessId of targets) {
      preflightHarnessMcpConfig({
        scopeRoot,
        scope,
        harnessId,
        serverKey: spec.serverKey,
        ownedServerKey: previousEntry?.mcpServerKey ?? null,
        force,
      });
    }

    const mcpConfigs = [];
    const mcpPreviews = [];
    const mcpServerKey = spec.serverKey;
    const requiredEnv = spec.requiredEnv;

    for (const harnessId of targets) {
      const mergeResult = mergeHarnessMcpConfig({
        scopeRoot,
        scope,
        harnessId,
        serverKey: spec.serverKey,
        serverConfig: spec.serverConfig,
        ownedServerKey: previousEntry?.mcpServerKey ?? null,
        force,
        dryRun,
      });
      mcpConfigs.push(mergeResult.relConfigPath);
      mcpPreviews.push(mergeResult);
    }

    // Clean up orphaned MCP configs if re-installed with fewer targets
    if (!dryRun && previousEntry && previousEntry.mcpServerKey && Array.isArray(previousEntry.mcpConfigs)) {
      for (const oldTarget of previousEntry.targets || []) {
        if (!targets.includes(oldTarget) && Object.prototype.hasOwnProperty.call(HARNESSES, oldTarget)) {
          const relCfg = getHarnessMcpConfigRelPath(oldTarget, previousEntry.scope || scope);
          if (previousEntry.mcpConfigs.includes(relCfg)) {
            try {
              removeHarnessMcpConfig({
                scopeRoot,
                relConfigPath: relCfg,
                harnessId: oldTarget,
                serverKey: previousEntry.mcpServerKey,
              });
            } catch {}
          }
        }
      }
    }

    const sortedMcpConfigs = [...mcpConfigs].sort();
    const lockEntry = {
      id: item.id,
      type: item.type,
      scope,
      sourceKind: 'remote-mcp',
      remoteUrl: spec.serverConfig.url,
      ...(item.source.repo !== undefined ? { repo: item.source.repo } : {}),
      path: item.source.path ?? '',
      ...(item.source.commit !== undefined ? { commit: item.source.commit } : {}),
      ...(item.source.license !== undefined ? { license: item.source.license } : {}),
      blobs: {},
      targets: [...targets].sort(),
      ...(sortedMcpConfigs.length > 0 ? { mcpConfigs: sortedMcpConfigs } : {}),
      ...(mcpServerKey ? { mcpServerKey } : {}),
      ...(requiredEnv.length > 0 ? { requiredEnv } : {}),
    };

    return {
      id: item.id,
      type: item.type,
      dryRun,
      targets,
      canonicalPath: null,
      bridges: [],
      nativePaths: [],
      mcpConfigs: sortedMcpConfigs,
      mcpPreviews,
      mcpServerKey,
      requiredEnv,
      skippedHooks: [],
      warnings: [],
      lockEntry,
    };
  }

  const fetched = await fetchFiles(item);
  const rawFiles = Array.isArray(fetched) ? fetched : fetched.files;
  const expectedShas = expectedShasOverride || (Array.isArray(fetched) ? null : fetched.expectedShas || null);

  // Determine canonical storage root before writing anything
  const canonicalRel =
    item.type === 'mcp' ? `.agents/mcp/${item.id}` : `.agents/skills/${item.id}`;
  const canonicalAbs = path.join(scopeRoot, canonicalRel);

  // Pre-flight security check: validates ALL paths, case collisions & blob SHAs BEFORE touching disk
  const { verifiedFiles, blobs } = verifyBundlePreflight({
    targetRoot: canonicalAbs,
    files: rawFiles,
    expectedShas,
    manifest: item,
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

  if (item.type === 'skill' || item.type === 'routine') {
    usedCanonical = true;
    // Preflight bridge collisions before touching canonical files
    if (!dryRun) {
      for (const harnessId of targets) {
        const h = HARNESSES[harnessId];
        const bridgeRel = `${h.skillsDir}/${item.id}`;
        if (bridgeRel === canonicalRel) continue;
        const bridgeAbs = assertNoSymlinkEscape(scopeRoot, bridgeRel, { allowFinalSymlink: true });
        const wasManaged = Boolean(previousEntry?.bridges?.includes(bridgeRel));
        if (!wasManaged && !force && fs.existsSync(bridgeAbs)) {
          const stat = fs.lstatSync(bridgeAbs);
          if (stat.isDirectory() && !stat.isSymbolicLink()) {
            throw new Error(
              `Refusing to replace existing unmanaged directory at "${bridgeRel}". Move it or pass --force (will back up to .skilltome/backup/).`
            );
          }
        }
      }
      writeVerifiedFilesAtomic(scopeRoot, canonicalRel, verifiedFiles, {
        isManaged: Boolean(previousEntry?.canonicalPath === canonicalRel),
        force,
        backupLabel: `canonical-${item.id}`,
      });
    }
    for (const harnessId of targets) {
      const h = HARNESSES[harnessId];
      const bridgeRel = `${h.skillsDir}/${item.id}`;
      // Skip self-symlink when a harness (e.g. Antigravity) natively reads canonical .agents/skills/
      if (bridgeRel === canonicalRel) continue;
      const wasManaged = Boolean(previousEntry?.bridges?.includes(bridgeRel));
      if (!dryRun) {
        ensureRelativeSymlink(scopeRoot, bridgeRel, canonicalAbs, {
          isManaged: wasManaged,
          force,
          backupLabel: `${harnessId}-${item.id}`,
        });
      }
      bridges.push(bridgeRel);
    }
  } else if (item.type === 'mcp') {
    usedCanonical = true;
    const spec = extractMcpServerSpec(item, verifiedFiles);

    // Preflight ALL harness MCP configs BEFORE writing any files to disk
    if (spec) {
      for (const harnessId of targets) {
        preflightHarnessMcpConfig({
          scopeRoot,
          scope,
          harnessId,
          serverKey: spec.serverKey,
          ownedServerKey: previousEntry?.mcpServerKey ?? null,
          force,
        });
      }
    }

    if (!dryRun) {
      writeVerifiedFilesAtomic(scopeRoot, canonicalRel, verifiedFiles, {
        isManaged: Boolean(previousEntry?.canonicalPath === canonicalRel),
        force,
        backupLabel: `mcp-${item.id}`,
      });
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
          ownedServerKey: previousEntry?.mcpServerKey ?? null,
          force,
          dryRun,
        });
        mcpConfigs.push(mergeResult.relConfigPath);
        mcpPreviews.push(mergeResult);
      }
    } else {
      warnings.push(
        'No version-pinned machine-readable mcp.json/server.json launch spec in upstream repo; see installed files for server startup instructions.'
      );
    }
  } else {
    // plugin, agent, team
    const hasClaude = targets.includes('claude');
    const nonClaudeTargets = targets.filter((t) => t !== 'claude');

    if (hasClaude) {
      const nativeBase = item.type === 'plugin' ? HARNESSES.claude.pluginsDir : HARNESSES.claude.agentsDir;
      const nativeRel = `${nativeBase}/${item.id}`;
      if (!dryRun) {
        writeVerifiedFilesAtomic(scopeRoot, nativeRel, verifiedFiles, {
          isManaged: Boolean(previousEntry?.nativePaths?.includes(nativeRel)),
          force,
          backupLabel: `claude-${item.id}`,
        });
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
          for (const harnessId of nonClaudeTargets) {
            const h = HARNESSES[harnessId];
            const bridgeRel = `${h.skillsDir}/${item.id}`;
            if (bridgeRel === canonicalRel) continue;
            const bridgeAbs = assertNoSymlinkEscape(scopeRoot, bridgeRel, { allowFinalSymlink: true });
            const wasManaged = Boolean(previousEntry?.bridges?.includes(bridgeRel));
            if (!wasManaged && !force && fs.existsSync(bridgeAbs)) {
              const stat = fs.lstatSync(bridgeAbs);
              if (stat.isDirectory() && !stat.isSymbolicLink()) {
                throw new Error(
                  `Refusing to replace existing unmanaged directory at "${bridgeRel}". Move it or pass --force (will back up to .skilltome/backup/).`
                );
              }
            }
          }
          writeVerifiedFilesAtomic(scopeRoot, canonicalRel, portableFiles, {
            isManaged: Boolean(previousEntry?.canonicalPath === canonicalRel),
            force,
            backupLabel: `portable-${item.id}`,
          });
        }
        for (const harnessId of nonClaudeTargets) {
          const h = HARNESSES[harnessId];
          const bridgeRel = `${h.skillsDir}/${item.id}`;
          if (bridgeRel === canonicalRel) continue;
          const wasManaged = Boolean(previousEntry?.bridges?.includes(bridgeRel));
          if (!dryRun) {
            ensureRelativeSymlink(scopeRoot, bridgeRel, canonicalAbs, {
              isManaged: wasManaged,
              force,
              backupLabel: `${harnessId}-${item.id}`,
            });
          }
          bridges.push(bridgeRel);
        }
      }
    }
  }

  // Clean up orphaned bridges/MCP configs if re-installed with fewer targets
  if (!dryRun && previousEntry) {
    for (const oldBridge of previousEntry.bridges || []) {
      if (!bridges.includes(oldBridge) && isAllowedManagedPath(item.id, oldBridge, 'bridge')) {
        try {
          const abs = assertNoSymlinkEscape(scopeRoot, oldBridge, { allowFinalSymlink: true });
          const stat = fs.lstatSync(abs);
          if (stat.isSymbolicLink() || stat.isFile()) fs.unlinkSync(abs);
        } catch {}
      }
    }
    if (previousEntry.mcpServerKey && Array.isArray(previousEntry.mcpConfigs)) {
      for (const oldTarget of previousEntry.targets || []) {
        if (!targets.includes(oldTarget) && Object.prototype.hasOwnProperty.call(HARNESSES, oldTarget)) {
          const relCfg = getHarnessMcpConfigRelPath(oldTarget, previousEntry.scope || scope);
          if (previousEntry.mcpConfigs.includes(relCfg)) {
            try {
              removeHarnessMcpConfig({
                scopeRoot,
                relConfigPath: relCfg,
                harnessId: oldTarget,
                serverKey: previousEntry.mcpServerKey,
              });
            } catch {}
          }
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
    ...(Array.isArray(item.source.include) && item.source.include.length > 0
      ? { include: [...item.source.include].sort() }
      : {}),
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
 * Resolves the effective lifecycle record for an ability id.
 * Live runtime `lifecycleOverrides[id]` takes precedence over static `item.lifecycle`.
 */
const CLI_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

export function normalizeAbilityLifecycle(id, item = null, lifecycleOverrides = null) {
  const override =
    lifecycleOverrides &&
    typeof lifecycleOverrides === 'object' &&
    Object.prototype.hasOwnProperty.call(lifecycleOverrides, id)
      ? lifecycleOverrides[id]
      : null;
  const raw = override ?? item?.lifecycle ?? null;
  if (!raw) {
    return { state: 'active', reason: null, supersededBy: null, heldCommit: null };
  }
  if (typeof raw === 'string') {
    return {
      state: LIFECYCLE_STATES.includes(raw) ? raw : 'active',
      reason: null,
      supersededBy: null,
      heldCommit: null,
    };
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const state = LIFECYCLE_STATES.includes(raw.state) ? raw.state : 'active';
    const rawReason = typeof raw.reason === 'string' ? stripUnsafeText(raw.reason).trim().slice(0, 240) : '';
    const rawSuperseded =
      state === 'tombstoned' && typeof raw.supersededBy === 'string' ? raw.supersededBy.trim() : '';
    const safeSuperseded =
      rawSuperseded && CLI_SLUG_RE.test(rawSuperseded) && rawSuperseded !== id ? rawSuperseded : null;
    const rawHeld =
      state === 'drift-hold' && typeof raw.heldCommit === 'string' ? raw.heldCommit.trim() : '';
    const safeHeld = rawHeld && SHA40_RE.test(rawHeld) ? rawHeld : null;
    return {
      state,
      reason: rawReason || null,
      supersededBy: safeSuperseded,
      heldCommit: safeHeld,
    };
  }
  return { state: 'active', reason: null, supersededBy: null, heldCommit: null };
}

/**
 * Adds one or more abilities from the catalog into the workspace/user scope.
 */
export async function addAbilities({
  ids,
  agent,
  scope = 'project',
  cwd = process.cwd(),
  homeDir = os.homedir(),
  dryRun = false,
  force = false,
  catalog,
  catalogPath,
  lifecycleOverrides = null,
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

  // Check lifecycle gates BEFORE preflight/fetching/touching disk
  const lifecycleWarnings = new Map();
  for (const id of ids) {
    const item = findCatalogItem(loadedCatalog, id);
    const lc = normalizeAbilityLifecycle(id, item, lifecycleOverrides);
    if (lc.state === 'quarantined') {
      throw new SecurityError(
        'ABILITY_QUARANTINED',
        `Refusing to install "${id}": paused for safety (quarantined)${lc.reason ? ` — ${lc.reason}` : ''}.`
      );
    }
    if (lc.state === 'removed') {
      throw new SecurityError(
        'ABILITY_REMOVED',
        `Refusing to install "${id}": this ability has been removed and is no longer available.`
      );
    }
    if (lc.state === 'tombstoned') {
      const swap = lc.supersededBy ? ` Run: npx skilltome add ${lc.supersededBy}` : '';
      throw new Error(`Ability "${id}" is no longer listed in the Skilltome catalog.${swap}`);
    }
    if (lc.state === 'drift-hold') {
      lifecycleWarnings.set(
        id,
        `WARN drift-hold: installing last clean pinned SHA for "${id}"${lc.reason ? ` (${lc.reason})` : ''}.`
      );
    }
  }

  // Pre-validate transitive source.requires graph before fetching or touching disk
  const reachable = extractReachableManifests(ids, loadedCatalog.items || []);
  if (reachable.some((m) => Array.isArray(m.source?.requires) && m.source.requires.length > 0)) {
    const graphCheck = validateRequiresGraph(reachable);
    if (!graphCheck.valid) {
      throw new SecurityError('INVALID_REQUIRES_GRAPH', graphCheck.errors.join('; '), graphCheck);
    }
  }

  const results = [];
  let lockfilePath = null;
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
      force,
      previousEntry: lock.abilities[item.id] ?? null,
      fetchFiles,
    });
    if (lifecycleWarnings.has(id)) {
      res.warnings.push(lifecycleWarnings.get(id));
    }
    results.push(res);
    lock.abilities[item.id] = res.lockEntry;
    if (!dryRun) {
      // Persist per completed ability so mid-batch failures never leave untracked files
      lockfilePath = writeLockfile(scopeRoot, lock);
    }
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
  homeDir = os.homedir(),
  dryRun = false,
  force = false,
  catalog = null,
  catalogPath = undefined,
  lifecycleOverrides = null,
  fetchFiles = fetchUpstreamAbilityFiles,
}) {
  const scopeRoot = resolveScopeRoot({ scope, cwd, homeDir });
  const lockPath = getLockfilePath(scopeRoot);
  if (!fs.existsSync(lockPath)) {
    throw new Error(`No ${path.basename(lockPath)} found in ${scopeRoot}. Run "skilltome add <id>" first.`);
  }

  const loadedCatalog =
    catalog || catalogPath ? await loadCatalog({ catalog, catalogPath }) : null;
  const lock = readLockfile(scopeRoot);
  const entries = Object.values(lock.abilities);
  const results = [];
  const warnings = [];

  // Pre-check ALL lockfile entries before fetching or touching disk so sync stays fail-closed
  const lifecycleByEntry = new Map();
  for (const entry of entries) {
    assertSafeAbilityId(entry.id);
    const catalogItem = loadedCatalog ? findCatalogItem(loadedCatalog, entry.id) : null;
    const lc = normalizeAbilityLifecycle(entry.id, catalogItem, lifecycleOverrides);
    if (lc.state === 'quarantined') {
      throw new SecurityError(
        'ABILITY_QUARANTINED',
        `Refusing to sync "${entry.id}": paused for safety (quarantined)${lc.reason ? ` — ${lc.reason}` : ''}. Run "npx skilltome remove ${entry.id}".`
      );
    }
    if (lc.state === 'removed') {
      throw new SecurityError(
        'ABILITY_REMOVED',
        `Refusing to sync "${entry.id}": removed from Skilltome. Run "npx skilltome remove ${entry.id}".`
      );
    }
    lifecycleByEntry.set(entry.id, lc);
  }

  for (const entry of entries) {
    const lc = lifecycleByEntry.get(entry.id);
    if (lc.state === 'tombstoned') {
      const swap = lc.supersededBy ? ` Replacement: "${lc.supersededBy}".` : '';
      warnings.push(
        `INFO tombstoned: "${entry.id}" is no longer listed; keeping local pinned snapshot.${swap}`
      );
      continue;
    }

    const { scope: entryScope, targets: entryTargets } = validateLockEntryScopeAndTargets(entry, scope);
    if (entryScope !== scope) {
      throw new SecurityError(
        'SCOPE_MISMATCH',
        `Lockfile entry "${entry.id}" has scope "${entryScope}", which does not match --scope "${scope}".`
      );
    }
    validateLockEntryProvenance(entry);
    const syntheticItem =
      entry.sourceKind === 'remote-mcp'
        ? {
            id: entry.id,
            type: entry.type,
            source: {
              kind: 'remote-mcp',
              remoteUrl: entry.remoteUrl,
              ...(entry.license !== undefined ? { license: entry.license } : {}),
              ...(entry.repo !== undefined ? { repo: entry.repo } : {}),
              ...(entry.commit !== undefined ? { commit: entry.commit } : {}),
              ...(entry.path ? { path: entry.path } : {}),
            },
          }
        : {
            id: entry.id,
            type: entry.type,
            source: {
              repo: entry.repo,
              path: entry.path,
              commit: entry.commit,
              license: entry.license,
              ...(Array.isArray(entry.include) && entry.include.length > 0 ? { include: entry.include } : {}),
            },
          };
    const res = await installSingleAbility({
      item: syntheticItem,
      scopeRoot,
      scope: entryScope,
      targets: entryTargets,
      dryRun,
      force,
      previousEntry: entry,
      fetchFiles,
      expectedShasOverride: entry.blobs,
    });
    if (lc.state === 'drift-hold') {
      const msg = `WARN drift-hold: synced last clean pinned SHA for "${entry.id}"${lc.reason ? ` (${lc.reason})` : ''}.`;
      res.warnings.push(msg);
      warnings.push(msg);
    }
    results.push(res);
  }

  return {
    scope,
    scopeRoot,
    dryRun,
    syncedCount: results.length,
    results,
    warnings,
  };
}

/**
 * Re-verifies pinned SHAs against the catalog and updates installed files + `skilltome.lock.json`.
 */
export async function updateAbilities({
  id = null,
  scope = 'project',
  cwd = process.cwd(),
  homeDir = os.homedir(),
  dryRun = false,
  force = false,
  catalog,
  catalogPath,
  lifecycleOverrides = null,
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
    return { scope, scopeRoot, dryRun, updated: [], warnings: [] };
  }

  // Pre-check lifecycle gates before touching any installed ability
  const lcById = new Map();
  for (const targetId of targetIds) {
    assertSafeAbilityId(targetId);
    const existing = lock.abilities[targetId];
    if (!existing) {
      throw new Error(`Ability "${targetId}" is not installed in ${path.basename(lockPath)}.`);
    }
    const item = findCatalogItem(loadedCatalog, targetId);
    const lc = normalizeAbilityLifecycle(targetId, item, lifecycleOverrides);
    if (lc.state === 'quarantined') {
      throw new SecurityError(
        'ABILITY_QUARANTINED',
        `Refusing to update "${targetId}": paused for safety (quarantined)${lc.reason ? ` — ${lc.reason}` : ''}. Run "npx skilltome remove ${targetId}".`
      );
    }
    if (lc.state === 'removed') {
      throw new SecurityError(
        'ABILITY_REMOVED',
        `Refusing to update "${targetId}": removed from Skilltome. Run "npx skilltome remove ${targetId}".`
      );
    }
    lcById.set(targetId, lc);
  }

  const updated = [];
  const warnings = [];
  for (const targetId of targetIds) {
    const existing = lock.abilities[targetId];
    const lc = lcById.get(targetId);
    if (lc.state === 'tombstoned') {
      const swap = lc.supersededBy ? ` Replacement: "${lc.supersededBy}".` : '';
      warnings.push(
        `INFO tombstoned: "${targetId}" is no longer listed; keeping local pinned snapshot.${swap}`
      );
      continue;
    }
    if (lc.state === 'drift-hold') {
      const msg = `WARN drift-hold: "${targetId}" is held at its last clean SHA${lc.reason ? ` (${lc.reason})` : ''}; skipping upstream bump.`;
      warnings.push(msg);
      updated.push({
        id: targetId,
        previousCommit: existing.commit,
        currentCommit: existing.commit,
        changed: false,
        dryRun,
        held: true,
      });
      continue;
    }
    const { scope: entryScope, targets: entryTargets } = validateLockEntryScopeAndTargets(existing, scope);
    if (entryScope !== scope) {
      throw new SecurityError(
        'SCOPE_MISMATCH',
        `Lockfile entry "${targetId}" has scope "${entryScope}", which does not match --scope "${scope}".`
      );
    }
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
      force,
      previousEntry: existing,
      fetchFiles,
    });

    const changed =
      existing.commit !== res.lockEntry.commit ||
      existing.remoteUrl !== res.lockEntry.remoteUrl ||
      JSON.stringify(existing.blobs) !== JSON.stringify(res.lockEntry.blobs);

    lock.abilities[targetId] = res.lockEntry;
    if (!dryRun) {
      writeLockfile(scopeRoot, lock);
    }
    updated.push({
      id: targetId,
      previousCommit: existing.commit ?? (existing.sourceKind === 'remote-mcp' ? 'remote' : ''),
      currentCommit: res.lockEntry.commit ?? (res.lockEntry.sourceKind === 'remote-mcp' ? 'remote' : ''),
      ...(existing.remoteUrl !== undefined ? { previousRemoteUrl: existing.remoteUrl } : {}),
      ...(res.lockEntry.remoteUrl !== undefined ? { currentRemoteUrl: res.lockEntry.remoteUrl } : {}),
      changed,
      dryRun,
    });
  }

  return {
    scope,
    scopeRoot,
    dryRun,
    updated,
    warnings,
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
  homeDir = os.homedir(),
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
    if (!isAllowedManagedPath(id, bridgeRel, 'bridge')) {
      throw new SecurityError(
        'INVALID_LOCKFILE',
        `Refusing to delete unmanaged bridge path "${bridgeRel}" for "${id}".`
      );
    }
    const safeAbs = assertNoSymlinkEscape(scopeRoot, bridgeRel, { allowFinalSymlink: true });
    try {
      const stat = fs.lstatSync(safeAbs);
      if (stat.isSymbolicLink() || stat.isFile()) {
        fs.unlinkSync(safeAbs);
        removedPaths.push(bridgeRel);
      } else if (stat.isDirectory()) {
        fs.rmSync(safeAbs, { recursive: true, force: true });
        removedPaths.push(bridgeRel);
      }
    } catch (err) {
      if (err && err.code !== 'ENOENT') throw err;
    }
  }

  for (const nativeRel of entry.nativePaths || []) {
    assertSafeTargetPath(scopeRoot, nativeRel);
    if (!isAllowedManagedPath(id, nativeRel, 'native')) {
      throw new SecurityError(
        'INVALID_LOCKFILE',
        `Refusing to delete unmanaged native path "${nativeRel}" for "${id}".`
      );
    }
    const safeAbs = assertNoSymlinkEscape(scopeRoot, nativeRel);
    if (fs.existsSync(safeAbs)) {
      fs.rmSync(safeAbs, { recursive: true, force: true });
      removedPaths.push(nativeRel);
    }
  }

  if (entry.canonicalPath) {
    assertSafeTargetPath(scopeRoot, entry.canonicalPath);
    if (!isAllowedManagedPath(id, entry.canonicalPath, 'canonical')) {
      throw new SecurityError(
        'INVALID_LOCKFILE',
        `Refusing to delete unmanaged canonical path "${entry.canonicalPath}" for "${id}".`
      );
    }
    const canonicalAbs = assertNoSymlinkEscape(scopeRoot, entry.canonicalPath);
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
      const relConfigPath = getHarnessMcpConfigRelPath(harnessId, entryScope);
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
 * - Lockfile integrity, blob SHA verification, and unexpected extra files on disk
 * - Broken symlinks across harness skills directories
 * - Missing required environment variables for installed MCP servers
 */
export async function runDoctor({
  scope = 'project',
  cwd = process.cwd(),
  homeDir = os.homedir(),
  env = process.env,
  catalog = null,
  catalogPath = undefined,
  lifecycleOverrides = null,
} = {}) {
  const scopeRoot = resolveScopeRoot({ scope, cwd, homeDir });
  const harnesses = detectInstalledHarnesses({ cwd, homeDir });
  const issues = [];
  const warnings = [];
  const lockPath = getLockfilePath(scopeRoot);
  const loadedCatalog =
    catalog || catalogPath ? await loadCatalog({ catalog, catalogPath }) : null;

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

      const catalogItem = loadedCatalog ? findCatalogItem(loadedCatalog, entry.id) : null;
      const lc = normalizeAbilityLifecycle(entry.id, catalogItem, lifecycleOverrides);
      if (lc.state === 'quarantined') {
        issues.push({
          kind: 'ability-quarantined',
          ability: entry.id,
          message: `Ability "${entry.id}" is quarantined for safety${lc.reason ? ` (${lc.reason})` : ''}. Run: npx skilltome remove ${entry.id}`,
        });
      } else if (lc.state === 'removed') {
        issues.push({
          kind: 'ability-removed',
          ability: entry.id,
          message: `Ability "${entry.id}" has been removed. Run: npx skilltome remove ${entry.id}`,
        });
      } else if (lc.state === 'tombstoned') {
        const swap = lc.supersededBy ? ` Replacement: "${lc.supersededBy}".` : '';
        warnings.push(`INFO tombstoned: "${entry.id}" is no longer listed.${swap}`);
      } else if (lc.state === 'drift-hold') {
        warnings.push(
          `WARN drift-hold: "${entry.id}" is held at its last clean pinned SHA${lc.reason ? ` (${lc.reason})` : ''}.`
        );
      }

      if (entry.sourceKind === 'remote-mcp') {
        if (entry.type !== 'mcp' || !parseSafeHttpsUrl(entry.remoteUrl)) {
          issues.push({
            kind: 'lockfile-invalid',
            ability: entry.id,
            message: `Invalid remote-mcp entry "${entry.id}" in skilltome.lock.json (unsafe or missing remoteUrl).`,
          });
        }
      }

      const verifyRoots = [];
      if (entry.canonicalPath) {
        try {
          if (!isAllowedManagedPath(entry.id, entry.canonicalPath, 'canonical')) {
            throw new SecurityError('INVALID_LOCKFILE', `Unexpected canonical path "${entry.canonicalPath}" for "${entry.id}".`);
          }
          verifyRoots.push({
            rel: entry.canonicalPath,
            abs: assertNoSymlinkEscape(scopeRoot, entry.canonicalPath),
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
          if (!isAllowedManagedPath(entry.id, np, 'native')) {
            throw new SecurityError('INVALID_LOCKFILE', `Unexpected native path "${np}" for "${entry.id}".`);
          }
          verifyRoots.push({
            rel: np,
            abs: assertNoSymlinkEscape(scopeRoot, np),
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
        const expectedSet = new Set();

        for (const [relPath, expectedSha] of Object.entries(entry.blobs || {})) {
          if (isCanonicalAdapted && entry.skippedHooks.includes(relPath)) continue;
          expectedSet.add(relPath);
          let fileAbs;
          try {
            fileAbs = assertNoSymlinkEscape(rootDir, relPath);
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

        // Flag unexpected/untracked files or symlinks inside managed dirs
        for (const onDisk of collectRelativeFiles(rootDir)) {
          if (onDisk.isSymlink) {
            issues.push({
              kind: 'unexpected-symlink',
              ability: entry.id,
              path: onDisk.rel,
              message: `Unexpected symlink "${onDisk.rel}" inside "${entry.id}"`,
            });
          } else if (!expectedSet.has(onDisk.rel)) {
            issues.push({
              kind: 'unexpected-file',
              ability: entry.id,
              path: onDisk.rel,
              message: `Untracked extra file "${onDisk.rel}" inside "${entry.id}"`,
            });
          }
        }
      }

      // Check harness symlinks/bridges
      for (const bridgeRel of entry.bridges || []) {
        let bridgeAbs;
        try {
          if (!isAllowedManagedPath(entry.id, bridgeRel, 'bridge')) {
            throw new SecurityError('INVALID_LOCKFILE', `Unexpected bridge path "${bridgeRel}" for "${entry.id}".`);
          }
          bridgeAbs = assertNoSymlinkEscape(scopeRoot, bridgeRel, { allowFinalSymlink: true });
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
      const rel = path.relative(scopeRoot, full).replace(/\\/g, '/');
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
