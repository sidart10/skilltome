import fs from 'node:fs';
import path from 'node:path';
import {
  extractMcpServerSpec,
  extractReachableManifests,
  isSafeRelativePath,
  validateRequiresGraph,
} from '@skilltome/schema';
import { computeGitBlobSha } from '@skilltome/inspector';

export class SecurityError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'SecurityError';
    this.code = code;
    this.details = details;
  }
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/;

/**
 * Validates that an ability ID is a safe lowercase kebab-case slug with no traversal characters.
 * @param {unknown} id
 */
export function assertSafeAbilityId(id) {
  if (typeof id !== 'string' || !SLUG_RE.test(id)) {
    throw new SecurityError(
      'INVALID_ABILITY_ID',
      `Unsafe or invalid ability id "${String(id)}": must be a lowercase kebab-case slug.`
    );
  }
}

/**
 * Strictly validates that a relative file path cannot escape `targetRoot`.
 * Rejects `..`, `.`, absolute paths, backslashes, null bytes, Windows drive letters,
 * and any resolved path outside `targetRoot`.
 * @param {string} targetRoot
 * @param {string} relPath
 * @returns {string} The safe absolute path inside `targetRoot`
 */
export function assertSafeTargetPath(targetRoot, relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0) {
    throw new SecurityError(
      'PATH_TRAVERSAL',
      `Refusing empty or non-string file path inside "${targetRoot}".`
    );
  }
  if (
    relPath.includes('\0') ||
    relPath.includes('\\') ||
    path.isAbsolute(relPath) ||
    WINDOWS_DRIVE_RE.test(relPath) ||
    !isSafeRelativePath(relPath)
  ) {
    throw new SecurityError(
      'PATH_TRAVERSAL',
      `Blocked unsafe path "${relPath}": path traversal or absolute paths are forbidden.`,
      { relPath }
    );
  }

  const normalizedRoot = path.resolve(targetRoot);
  const resolved = path.resolve(normalizedRoot, relPath);
  if (resolved === normalizedRoot || !resolved.startsWith(normalizedRoot + path.sep)) {
    throw new SecurityError(
      'PATH_TRAVERSAL',
      `Blocked path "${relPath}": resolved destination escapes target root.`,
      { relPath, targetRoot: normalizedRoot }
    );
  }

  return resolved;
}

/**
 * Verifies that walking from `realpathSync(rootDir)` down every component of `relPath`
 * does not traverse any symlink outside `rootDir`.
 * When `allowFinalSymlink` is false, the final component also cannot be a symlink.
 * @param {string} rootDir
 * @param {string} relPath
 * @param {{ allowFinalSymlink?: boolean }} [options]
 * @returns {string}
 */
export function assertNoSymlinkEscape(rootDir, relPath, { allowFinalSymlink = false } = {}) {
  const lexicalAbs = assertSafeTargetPath(rootDir, relPath);
  const resolvedRoot = path.resolve(rootDir);
  if (!fs.existsSync(resolvedRoot)) {
    return lexicalAbs;
  }
  const realRoot = fs.realpathSync(resolvedRoot);
  const segments = relPath.split('/');
  let current = realRoot;

  for (let i = 0; i < segments.length; i++) {
    current = path.join(current, segments[i]);
    const isLast = i === segments.length - 1;
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        break;
      }
      throw err;
    }
    if (stat.isSymbolicLink()) {
      if (!isLast || !allowFinalSymlink) {
        throw new SecurityError(
          'SYMLINK_ESCAPE',
          `Blocked symlink traversal at "${segments.slice(0, i + 1).join('/')}" inside "${resolvedRoot}".`,
          { relPath }
        );
      }
    }
  }
  return path.join(realRoot, ...segments);
}

/**
 * Converts a bundle file's content into a Buffer.
 * @param {Buffer | Uint8Array | string} content
 * @returns {Buffer}
 */
export function toFileBuffer(content) {
  if (Buffer.isBuffer(content)) return content;
  if (content instanceof Uint8Array) return Buffer.from(content);
  if (typeof content === 'string') return Buffer.from(content, 'utf8');
  throw new SecurityError('INVALID_FILE_CONTENT', 'Bundle file content must be a Buffer or string.');
}

/**
 * Pre-flight security verification of all files in a bundle BEFORE anything is written to disk:
 * 1. Validates every file path against traversal/escape from `targetRoot`
 * 2. Computes Git blob SHA-1 (`computeGitBlobSha`) for every file
 * 3. Verifies every file against `expectedShas` (if provided) and rejects missing/tampered blobs
 *
 * @param {{
 *   targetRoot: string,
 *   files: Array<{ path: string, content: Buffer | Uint8Array | string, gitBlobSha?: string }>,
 *   expectedShas?: Record<string, string> | null,
 *   manifest?: any,
 *   catalogItems?: Array<any> | null,
 *   strictMcpSpec?: boolean,
 * }} params
 * @returns {{ verifiedFiles: Array<{ path: string, absPath: string, buffer: Buffer, gitBlobSha: string }>, blobs: Record<string, string>, mcpSpec: any }}
 */
export function verifyBundlePreflight({
  targetRoot,
  files,
  expectedShas = null,
  manifest = null,
  catalogItems = null,
  strictMcpSpec = false,
}) {
  if (manifest) {
    assertSafeAbilityId(manifest.id);
  }
  if (!Array.isArray(files) || files.length === 0) {
    throw new SecurityError('EMPTY_BUNDLE', 'Refusing to install an empty ability bundle.');
  }

  if (expectedShas !== null && expectedShas !== undefined) {
    if (
      typeof expectedShas !== 'object' ||
      Array.isArray(expectedShas) ||
      Object.keys(expectedShas).length === 0
    ) {
      throw new SecurityError(
        'INVALID_EXPECTED_SHAS',
        'Expected SHA verification map must be a non-empty object.'
      );
    }
  }

  const seenPaths = new Set();
  const seenLowerPaths = new Set();
  const verifiedFiles = [];
  const blobs = {};

  for (const file of files) {
    const absPath = assertSafeTargetPath(targetRoot, file.path);
    if (seenPaths.has(file.path)) {
      throw new SecurityError('DUPLICATE_PATH', `Duplicate file path in bundle: ${file.path}`);
    }
    const lowerPath = file.path.toLowerCase();
    if (seenLowerPaths.has(lowerPath)) {
      throw new SecurityError(
        'CASE_COLLISION',
        `Case-insensitive path collision in bundle: ${file.path}`
      );
    }
    seenPaths.add(file.path);
    seenLowerPaths.add(lowerPath);

    const buffer = toFileBuffer(file.content);
    const actualSha = computeGitBlobSha(buffer);

    if (file.gitBlobSha && file.gitBlobSha !== actualSha) {
      throw new SecurityError(
        'BLOB_SHA_MISMATCH',
        `Blob SHA mismatch for "${file.path}": expected ${file.gitBlobSha}, computed ${actualSha}.`,
        { path: file.path, expected: file.gitBlobSha, actual: actualSha }
      );
    }

    if (expectedShas) {
      if (Object.prototype.hasOwnProperty.call(expectedShas, file.path)) {
        const expected = expectedShas[file.path];
        if (expected !== actualSha) {
          throw new SecurityError(
            'BLOB_SHA_MISMATCH',
            `Tampered blob detected for "${file.path}": expected ${expected}, computed ${actualSha}.`,
            { path: file.path, expected, actual: actualSha }
          );
        }
      } else {
        throw new SecurityError(
          'UNEXPECTED_BLOB',
          `Unexpected unpinned file "${file.path}" not listed in expected blob SHAs.`,
          { path: file.path }
        );
      }
    }

    blobs[file.path] = actualSha;
    verifiedFiles.push({
      path: file.path,
      absPath,
      buffer,
      gitBlobSha: actualSha,
    });
  }

  if (expectedShas) {
    for (const [expectedPath, expectedSha] of Object.entries(expectedShas)) {
      if (!seenPaths.has(expectedPath)) {
        throw new SecurityError(
          'MISSING_EXPECTED_BLOB',
          `Missing expected file "${expectedPath}" (expected SHA ${expectedSha}).`,
          { path: expectedPath, expected: expectedSha }
        );
      }
    }
  }

  // Return blobs in deterministic sorted key order
  const sortedBlobs = {};
  for (const key of Object.keys(blobs).sort()) {
    sortedBlobs[key] = blobs[key];
  }

  verifiedFiles.sort((a, b) => a.path.localeCompare(b.path));

  if (
    manifest &&
    catalogItems &&
    Array.isArray(manifest.source?.requires) &&
    manifest.source.requires.length > 0
  ) {
    const mergedPool = [
      ...catalogItems.filter((item) => item && item.id !== manifest.id),
      manifest,
    ];
    const reachable = extractReachableManifests([manifest.id], mergedPool);
    const graphCheck = validateRequiresGraph(reachable);
    if (!graphCheck.valid) {
      throw new SecurityError(
        'INVALID_REQUIRES_GRAPH',
        graphCheck.errors.join('; '),
        graphCheck
      );
    }
  }

  let mcpSpec = null;
  if (manifest?.type === 'mcp' && (manifest.source?.kind ?? 'git') === 'git') {
    mcpSpec = extractMcpServerSpec(manifest, verifiedFiles);
    if (strictMcpSpec && !mcpSpec) {
      throw new SecurityError(
        'INVALID_MCP_SPEC',
        `MCP ability "${manifest.id}" lacks a valid version-pinned server.json or mcp.json launch spec.`
      );
    }
  }

  return { verifiedFiles, blobs: sortedBlobs, mcpSpec };
}

/**
 * Pure dry-run CLI preflight helper validating bundle paths, SHAs, acyclic
 * non-dangling `source.requires`, and (optionally) pinned MCP launch specs
 * without touching disk.
 */
export function preflightAbilityBundle({
  manifest,
  files,
  catalogItems = [],
  expectedShas = null,
  targetRoot = '/virtual/skilltome-preflight',
  strictMcpSpec = true,
}) {
  return verifyBundlePreflight({
    targetRoot,
    files,
    expectedShas,
    manifest,
    catalogItems,
    strictMcpSpec,
  });
}
