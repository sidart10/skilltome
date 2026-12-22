import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isBlockedProprietarySource, isSafeRelativePath, validateManifest } from '@skilltome/schema';
import { computeGitBlobSha } from '@skilltome/inspector';

const ROOT_DOC_ALLOW_RE =
  /^(?:SKILL\.md|README\.md|LICENSE(?:\.[A-Za-z0-9]+)?|LICENCE(?:\.[A-Za-z0-9]+)?|NOTICE(?:\.[A-Za-z0-9]+)?|COPYING|package\.json|server\.json|mcp\.json|\.mcp\.json|plugin\.json|\.claude-plugin\/plugin\.json)$/i;

const BINARY_SKIP_RE = /\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|eot|mp4|mov|pdf|zip|tar|gz|wasm|exe|dll|so|dylib)$/i;

function getGitHubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  try {
    return execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return '';
  }
}

const treeCache = new Map();

async function fetchRepoTree(repo, commit, token) {
  const key = `${repo}@${commit}`;
  if (treeCache.has(key)) return treeCache.get(key);

  const headers = {
    'User-Agent': 'skilltome-catalog-builder/1.0',
    Accept: 'application/vnd.github+json',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(
    `https://api.github.com/repos/${repo}/git/trees/${commit}?recursive=1`,
    { headers, signal: AbortSignal.timeout(20_000) }
  );
  if (!res.ok) {
    throw new Error(`GitHub tree API failed for ${key}: HTTP ${res.status}`);
  }
  const data = await res.json();
  const blobs = (data.tree || []).filter((entry) => entry.type === 'blob');
  const result = { blobs, truncated: data.truncated === true };
  treeCache.set(key, result);
  return result;
}

async function fetchRawFile(repo, commit, relPath, token) {
  const headers = { 'User-Agent': 'skilltome-catalog-builder/1.0' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const encodedPath = relPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const res = await fetch(
    `https://raw.githubusercontent.com/${repo}/${commit}/${encodedPath}`,
    { headers, signal: AbortSignal.timeout(20_000) }
  );
  if (!res.ok) {
    throw new Error(`Raw fetch failed for ${repo}@${commit}/${relPath}: HTTP ${res.status}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Selects which blob paths from a pinned repo tree belong to a pointer manifest.
 * Preserves upstream root LICENSE/NOTICE if not already inside the component subdir.
 */
const MAX_BLOB_BYTES = 512_000;
const MAX_LICENSE_BLOB_BYTES = 128_000;
const MAX_BLOBS_PER_ABILITY = 40;

export function selectManifestBlobs(blobs, manifest) {
  const basePath = manifest.source.path || '';
  if (isBlockedProprietarySource(manifest.source.repo, basePath)) {
    throw new Error(`Blocked proprietary source path encountered: ${manifest.source.repo}/${basePath}`);
  }
  const include = manifest.source.include;
  const selected = [];
  let skippedOversizeCount = 0;

  for (const blob of blobs) {
    if (!isSafeRelativePath(blob.path)) continue;
    if (BINARY_SKIP_RE.test(blob.path)) continue;

    let relInside = null;
    if (basePath === '') {
      if (Array.isArray(include) && include.length > 0) {
        const matched = include.some(
          (inc) => blob.path === inc || blob.path.startsWith(`${inc}/`)
        );
        if (matched) relInside = blob.path;
      } else if (ROOT_DOC_ALLOW_RE.test(blob.path)) {
        relInside = blob.path;
      }
    } else if (blob.path === basePath) {
      relInside = path.posix.basename(blob.path);
    } else if (blob.path.startsWith(`${basePath}/`)) {
      const sub = blob.path.slice(basePath.length + 1);
      if (Array.isArray(include) && include.length > 0) {
        const matched = include.some((inc) => sub === inc || sub.startsWith(`${inc}/`));
        if (matched) relInside = sub;
      } else {
        relInside = sub;
      }
    }

    if (relInside && isSafeRelativePath(relInside)) {
      if (isBlockedProprietarySource(manifest.source.repo, blob.path)) {
        throw new Error(`Blocked proprietary source path encountered: ${manifest.source.repo}/${blob.path}`);
      }
      if (typeof blob.size === 'number' && blob.size > MAX_BLOB_BYTES) {
        skippedOversizeCount += 1;
        continue;
      }
      selected.push({ repoPath: blob.path, relPath: relInside, sha: blob.sha });
    }
  }

  const truncatedByFileCap = selected.length > MAX_BLOBS_PER_ABILITY;
  // Cap at 40 files per component to keep bundles lean & fast
  const capped = selected.slice(0, MAX_BLOBS_PER_ABILITY);

  // Preserve upstream root LICENSE / NOTICE / COPYING if the component subdir lacks one (capped at 128 KB)
  const hasLicense = capped.some((f) => /^(?:licen[cs]e|copying)/i.test(path.posix.basename(f.relPath)));
  if (!hasLicense) {
    const rootLicense = blobs.find(
      (b) =>
        /^(?:LICENSE|LICENSE\.txt|LICENSE\.md|LICENCE|COPYING)$/i.test(b.path) &&
        (typeof b.size !== 'number' || b.size <= MAX_LICENSE_BLOB_BYTES)
    );
    if (rootLicense) {
      capped.push({
        repoPath: rootLicense.path,
        relPath: rootLicense.path,
        sha: rootLicense.sha,
      });
    }
  }
  const hasNotice = capped.some((f) => /^notice/i.test(path.posix.basename(f.relPath)));
  if (!hasNotice) {
    const rootNotice = blobs.find(
      (b) =>
        /^NOTICE(?:\.txt|\.md)?$/i.test(b.path) &&
        (typeof b.size !== 'number' || b.size <= MAX_LICENSE_BLOB_BYTES)
    );
    if (rootNotice) {
      capped.push({
        repoPath: rootNotice.path,
        relPath: rootNotice.path,
        sha: rootNotice.sha,
      });
    }
  }

  capped.skippedOversizeCount = skippedOversizeCount;
  capped.truncatedByFileCap = truncatedByFileCap;
  return capped;
}

/**
 * Materializes a pinned pointer manifest into a local cache directory and
 * verifies every downloaded file's Git blob SHA-1 byte-for-byte.
 */
export async function materializeManifest(manifest, { cacheRoot, offline = false } = {}) {
  const rawCandidate = { ...manifest };
  delete rawCandidate.audit;
  const schemaCheck = validateManifest(rawCandidate);
  if (!schemaCheck.valid) {
    throw new Error(`Invalid manifest before materialize: ${schemaCheck.errors.join('; ')}`);
  }
  if (!isSafeRelativePath(manifest.source.path || '')) {
    throw new Error(`Unsafe source.path: "${manifest.source.path}"`);
  }

  const resolvedRoot = path.resolve(cacheRoot);
  const safeRepo = manifest.source.repo.replace('/', '__');
  const rawSub = manifest.source.path || '_root';
  const pathHash = crypto.createHash('sha256').update(rawSub).digest('hex').slice(0, 8);
  const safeSubBase = `${rawSub.replace(/[^A-Za-z0-9._-]+/g, '_')}_${pathHash}`;
  const includeSuffix =
    Array.isArray(manifest.source.include) && manifest.source.include.length > 0
      ? `__inc-${crypto
          .createHash('sha256')
          .update([...manifest.source.include].sort().join('\0'))
          .digest('hex')
          .slice(0, 8)}`
      : '';
  const safeSub = `${safeSubBase}${includeSuffix}`;
  const destDir = path.resolve(resolvedRoot, safeRepo, manifest.source.commit, safeSub);
  if (!destDir.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`Refusing cache path outside cacheRoot: ${destDir}`);
  }
  const markerPath = path.join(destDir, '.skilltome-materialized.json');

  if (fs.existsSync(markerPath)) {
    return { dirPath: destDir, fromCache: true };
  }
  if (offline) {
    throw new Error(`Offline mode: missing materialized cache for ${manifest.id} at ${destDir}`);
  }

  const token = getGitHubToken();
  const { blobs, truncated } = await fetchRepoTree(manifest.source.repo, manifest.source.commit, token);
  if (truncated) {
    throw new Error(
      `GitHub tree API truncated repository listing for ${manifest.id} (${manifest.source.repo}@${manifest.source.commit})`
    );
  }
  const filesToFetch = selectManifestBlobs(blobs, manifest);

  if (filesToFetch.length === 0) {
    throw new Error(
      `No eligible files found for ${manifest.id} at ${manifest.source.repo}@${manifest.source.commit}/${manifest.source.path}`
    );
  }

  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });

  const verifiedBlobs = {};
  const CONCURRENCY = 8;
  for (let i = 0; i < filesToFetch.length; i += CONCURRENCY) {
    const batch = filesToFetch.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async (item) => {
        const buf = await fetchRawFile(manifest.source.repo, manifest.source.commit, item.repoPath, token);
        const actualSha = computeGitBlobSha(buf);
        if (actualSha !== item.sha) {
          throw new Error(
            `Git blob SHA mismatch for ${manifest.id}:${item.repoPath} (expected ${item.sha}, got ${actualSha})`
          );
        }
        const outPath = path.join(destDir, item.relPath);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, buf);
        verifiedBlobs[item.relPath] = actualSha;
      })
    );
  }

  fs.writeFileSync(
    markerPath,
    JSON.stringify(
      {
        id: manifest.id,
        repo: manifest.source.repo,
        path: manifest.source.path,
        commit: manifest.source.commit,
        fileCount: filesToFetch.length,
        skippedOversizeCount: filesToFetch.skippedOversizeCount || 0,
        truncatedByFileCap: Boolean(filesToFetch.truncatedByFileCap),
        verifiedBlobs,
      },
      null,
      2
    ) + '\n',
    'utf8'
  );

  return { dirPath: destDir, fromCache: false };
}
