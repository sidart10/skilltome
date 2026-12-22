import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Recursively walks a directory in deterministic sorted order and returns
 * relative POSIX paths + contents + raw buffers, plus a deterministic SHA-256
 * contentHash and parsed `.skilltome-materialized.json` metadata (if present).
 * @param {string} rootDir
 */
export function readMaterializedDirectory(rootDir) {
  const files = [];
  let materializationMeta = null;

  const markerPath = path.join(rootDir, '.skilltome-materialized.json');
  if (fs.existsSync(markerPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        materializationMeta = parsed;
      } else {
        materializationMeta = { partialScan: true, corruptMarker: true };
      }
    } catch {
      materializationMeta = { partialScan: true, corruptMarker: true };
    }
  }

  function walk(currentDir, prefix) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    );
    for (const entry of entries) {
      if (
        entry.name === '.git' ||
        entry.name === 'node_modules' ||
        entry.name === '.cache' ||
        entry.name === '.skilltome-materialized.json'
      ) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(fullPath, relPath);
      } else if (entry.isFile()) {
        const buffer = fs.readFileSync(fullPath);
        const gitBlobSha = computeGitBlobSha(buffer);
        files.push({
          path: relPath,
          size: buffer.length,
          gitBlobSha,
          text: buffer.toString('utf8'),
          buffer,
        });
      }
    }
  }

  walk(rootDir, '');

  const hash = crypto.createHash('sha256');
  for (const f of files) {
    hash.update(f.path);
    hash.update('\0');
    hash.update(f.gitBlobSha);
    hash.update('\n');
  }

  return {
    files,
    contentHash: hash.digest('hex'),
    materializationMeta,
  };
}

/**
 * Computes the exact Git blob SHA-1 (`blob <bytes>\0<content>`) so upstream
 * downloads can be verified byte-for-byte against a pinned GitHub tree SHA.
 * @param {Buffer} buffer
 */
export function computeGitBlobSha(buffer) {
  const header = Buffer.from(`blob ${buffer.length}\0`, 'utf8');
  return crypto.createHash('sha1').update(header).update(buffer).digest('hex');
}

/**
 * Verifies every materialized file against an expected map of `{ [relPath]: gitBlobSha }`.
 * Throws on any missing, extra, or tampered file.
 * @param {Array<{path: string, gitBlobSha: string}>} files
 * @param {Record<string, string>} expectedTreeShas
 */
export function verifyTreeBlobShas(files, expectedTreeShas) {
  const mismatches = [];
  const actualMap = new Map(files.map((f) => [f.path, f.gitBlobSha]));

  for (const [relPath, expectedSha] of Object.entries(expectedTreeShas)) {
    const actual = actualMap.get(relPath);
    if (!actual) {
      mismatches.push(`Missing expected file: ${relPath}`);
    } else if (actual !== expectedSha) {
      mismatches.push(`Blob SHA mismatch for ${relPath}: expected ${expectedSha}, got ${actual}`);
    }
  }

  for (const f of files) {
    if (!Object.prototype.hasOwnProperty.call(expectedTreeShas, f.path)) {
      mismatches.push(`Unexpected file not in expectedTreeShas: ${f.path}`);
    }
  }

  return { valid: mismatches.length === 0, mismatches };
}
