import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EXEC_FILE_RE, isBlockedProprietarySource, isSafeRelativePath, validateManifest } from '@skilltome/schema';
import { computeGitBlobSha } from '@skilltome/inspector';

const ROOT_DOC_ALLOW_RE =
  /^(?:SKILL\.md|AGENTS\.md|README\.md|LICENSE(?:\.[A-Za-z0-9]+)?|LICENCE(?:\.[A-Za-z0-9]+)?|NOTICE(?:\.[A-Za-z0-9]+)?|COPYING(?:\.[A-Za-z0-9]+)?|package\.json|package-lock\.json|pyproject\.toml|uv\.lock|Cargo\.toml|go\.mod|Dockerfile|Makefile|server\.json|mcp\.json|\.mcp\.json|mcp_config\.json|config\.toml|hooks\.json|\.claude\/settings\.json|plugin\.json|\.claude-plugin\/plugin\.json|\.cursor-plugin\/plugin\.json)$/i;

const MCP_ROOT_EXCLUDE_DIR_RE =
  /(?:^|\/)(?:node_modules|\.git|\.venv|venv|__pycache__|\.pytest_cache|dist|build|target|out|coverage|\.next|\.astro|vendor|testdata|fixtures|__tests__|tests?|spec|docs|examples|benchmarks|assets|images|img|media|\.github\/ISSUE_TEMPLATE)\//i;

const MEDIA_BINARY_SKIP_RE =
  /\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|otf|eot|mp4|mov|mp3|wav)$/i;

const OPAQUE_BINARY_SKIP_RE =
  /\.(?:pdf|zip|tar|gz|tgz|bz2|xz|7z|wasm|exe|dll|so|dylib|pyc|pyo|whl|jar|class|node|bin|dmg|pkg)$/i;

const TIER1_CONFIG_RE =
  /(?:(?:^|\/)(?:licen[cs]e|copying|notice|terms)|(?:^|\/)(?:server\.json|mcp\.json|\.mcp\.json|skilltome-mcp\.json|mcp_config\.json|plugin\.json|hooks\.json|\.claude\/settings\.json|package\.json|pyproject\.toml|Cargo\.toml|go\.mod|config\.toml)$|(?:^|\/)(?:hooks|routines|\.claude-plugin|\.cursor-plugin|\.codex-plugin)\/|\.(?:ya?ml|toml)$)/i;

const TIER2_CORE_DOC_RE =
  /(?:(?:^|\/)(?:SKILL\.md|AGENTS\.md|README\.md|CLAUDE\.md)$|(?:^|\/)(?:skills|agents|commands)\/.*\.md$)/i;

const MAX_BLOB_BYTES = 512_000;
const MAX_LICENSE_BLOB_BYTES = 128_000;
const MAX_BLOBS_PER_ABILITY = 120;
const MAX_MUST_INCLUDE_BLOBS = 120;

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

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const MAX_FETCH_ATTEMPTS = 5;
const MAX_RETRY_DELAY_MS = 30_000;
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * GET with bounded backoff for rate limits, 5xx, and network errors, so one throttled
 * download does not reject an ability. Other HTTP statuses return immediately.
 */
export async function fetchWithRetry(
  url,
  { headers = {}, fetchImpl = globalThis.fetch, sleep = defaultSleep, attempts = MAX_FETCH_ATTEMPTS } = {}
) {
  for (let attempt = 1; ; attempt += 1) {
    let retryAfterMs = 0;
    try {
      const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(20_000) });
      if (!RETRYABLE_STATUS.has(res.status) || attempt >= attempts) return res;
      retryAfterMs = (Number(res.headers?.get?.('retry-after')) || 0) * 1000;
      await res.body?.cancel?.();
    } catch (err) {
      if (attempt >= attempts) throw err;
    }
    const backoffMs = 1000 * 2 ** attempt + Math.random() * 1000;
    await sleep(Math.min(MAX_RETRY_DELAY_MS, Math.max(retryAfterMs, backoffMs)));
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

  const res = await fetchWithRetry(
    `https://api.github.com/repos/${repo}/git/trees/${commit}?recursive=1`,
    { headers }
  );
  if (!res.ok) {
    throw new Error(`GitHub tree API failed for ${key}: HTTP ${res.status}`);
  }
  const data = await res.json();
  // Preserve `mode` on blob entries so selectManifestBlobs filters and counts `120000` symlinks in scope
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
  const res = await fetchWithRetry(
    `https://raw.githubusercontent.com/${repo}/${commit}/${encodedPath}`,
    { headers }
  );
  if (!res.ok) {
    throw new Error(`Raw fetch failed for ${repo}@${commit}/${relPath}: HTTP ${res.status}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

function materializationPriority(relPath) {
  if (EXEC_FILE_RE.test(relPath)) return 0;
  if (TIER1_CONFIG_RE.test(relPath)) return 1;
  if (TIER2_CORE_DOC_RE.test(relPath)) return 2;
  return 3;
}

function codeUnitCompare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Selects which blob paths from a pinned repo tree belong to a pointer manifest.
 * - Filters out Git tree symlinks (`mode === '120000'`) and records them in `skippedSymlinks`.
 * - Tracks media and opaque binary/archive skips transparently (`skippedBinaryCount`, `skippedOpaqueBinaryCount`).
 * - For root-level `git` MCP manifests, fetches real server source code (excluding test/vendor/build dirs).
 * - Prioritizes executable (Tier 0) and config/hook/routine/license (Tier 1) files ahead of the
 *   40-file cap so 100% of security-relevant files are never truncated behind the cap.
 * - Preserves upstream root LICENSE/NOTICE if not already inside the component subdir.
 */
export function selectManifestBlobs(blobs, manifest) {
  const basePath = manifest.source.path || '';
  if (isBlockedProprietarySource(manifest.source.repo, basePath)) {
    throw new Error(`Blocked proprietary source path encountered: ${manifest.source.repo}/${basePath}`);
  }
  const include = manifest.source.include;
  const isGitMcpRoot =
    manifest.type === 'mcp' &&
    (manifest.source?.kind ?? 'git') === 'git' &&
    basePath === '' &&
    !(Array.isArray(include) && include.length > 0);

  const selected = [];
  const skippedSymlinks = [];
  let skippedOversizeCount = 0;
  let skippedBinaryCount = 0;
  let skippedOpaqueBinaryCount = 0;

  for (const blob of blobs) {
    if (!blob || !isSafeRelativePath(blob.path)) continue;

    let relInside = null;
    if (basePath === '') {
      if (Array.isArray(include) && include.length > 0) {
        const matched = include.some(
          (inc) => blob.path === inc || blob.path.startsWith(`${inc}/`)
        );
        if (matched) relInside = blob.path;
      } else if (isGitMcpRoot) {
        if (!MCP_ROOT_EXCLUDE_DIR_RE.test(blob.path)) {
          relInside = blob.path;
        }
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

    if (!relInside || !isSafeRelativePath(relInside)) continue;

    if (isBlockedProprietarySource(manifest.source.repo, blob.path)) {
      throw new Error(`Blocked proprietary source path encountered: ${manifest.source.repo}/${blob.path}`);
    }

    if (blob.mode === '120000') {
      skippedSymlinks.push(blob.path);
      continue;
    }

    if (OPAQUE_BINARY_SKIP_RE.test(blob.path)) {
      skippedBinaryCount += 1;
      skippedOpaqueBinaryCount += 1;
      continue;
    }

    if (MEDIA_BINARY_SKIP_RE.test(blob.path)) {
      skippedBinaryCount += 1;
      continue;
    }

    if (typeof blob.size === 'number' && blob.size > MAX_BLOB_BYTES) {
      skippedOversizeCount += 1;
      continue;
    }

    selected.push({
      repoPath: blob.path,
      relPath: relInside,
      sha: blob.sha,
      mode: blob.mode || '100644',
      tier: materializationPriority(relInside),
    });
  }

  selected.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    return codeUnitCompare(a.relPath, b.relPath);
  });

  // Never drop Tier 0/1 behind the 40-file cap; cap total mustInclude at MAX_MUST_INCLUDE_BLOBS fail-closed
  const allMustInclude = selected.filter((f) => f.tier <= 1);
  const mustIncludeTruncated = allMustInclude.length > MAX_MUST_INCLUDE_BLOBS;
  const mustInclude = mustIncludeTruncated
    ? allMustInclude.slice(0, MAX_MUST_INCLUDE_BLOBS)
    : allMustInclude;
  const optional = selected.filter((f) => f.tier >= 2);
  const remaining = Math.max(0, MAX_BLOBS_PER_ABILITY - mustInclude.length);
  const truncatedByFileCap = mustIncludeTruncated || optional.length > remaining;

  const capped = [...mustInclude, ...optional.slice(0, remaining)].map(
    ({ repoPath, relPath, sha }) => ({ repoPath, relPath, sha })
  );

  // Preserve upstream root LICENSE / NOTICE / COPYING if the component subdir lacks one (capped at 128 KB)
  const hasLicense = capped.some((f) => /^(?:licen[cs]e|copying)/i.test(path.posix.basename(f.relPath)));
  if (!hasLicense) {
    const rootLicenseCandidate = blobs.find(
      (b) => b.mode !== '120000' && /^(?:LICENSE|LICENSE\.txt|LICENSE\.md|LICENCE|COPYING)$/i.test(b.path)
    );
    if (rootLicenseCandidate) {
      if (typeof rootLicenseCandidate.size === 'number' && rootLicenseCandidate.size > MAX_LICENSE_BLOB_BYTES) {
        skippedOversizeCount += 1;
      } else {
        capped.push({
          repoPath: rootLicenseCandidate.path,
          relPath: rootLicenseCandidate.path,
          sha: rootLicenseCandidate.sha,
        });
      }
    }
  }
  const hasNotice = capped.some((f) => /^notice/i.test(path.posix.basename(f.relPath)));
  if (!hasNotice) {
    const rootNoticeCandidate = blobs.find(
      (b) => b.mode !== '120000' && /^NOTICE(?:\.txt|\.md)?$/i.test(b.path)
    );
    if (rootNoticeCandidate) {
      if (typeof rootNoticeCandidate.size === 'number' && rootNoticeCandidate.size > MAX_LICENSE_BLOB_BYTES) {
        skippedOversizeCount += 1;
      } else {
        capped.push({
          repoPath: rootNoticeCandidate.path,
          relPath: rootNoticeCandidate.path,
          sha: rootNoticeCandidate.sha,
        });
      }
    }
  }

  const skippedSymlinkCount = skippedSymlinks.length;
  const partialScan =
    skippedOversizeCount > 0 ||
    truncatedByFileCap ||
    skippedOpaqueBinaryCount > 0 ||
    skippedSymlinkCount > 0;

  capped.skippedOversizeCount = skippedOversizeCount;
  capped.skippedBinaryCount = skippedBinaryCount;
  capped.skippedOpaqueBinaryCount = skippedOpaqueBinaryCount;
  capped.skippedSymlinkCount = skippedSymlinkCount;
  capped.skippedSymlinks = skippedSymlinks;
  capped.truncatedByFileCap = truncatedByFileCap;
  capped.partialScan = partialScan;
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

  const resolvedRoot = path.resolve(cacheRoot);

  // Remote MCPs and hosted marketplace listings carry no GitHub repository snapshot to materialize
  if (manifest.source?.kind === 'remote-mcp' || manifest.source?.kind === 'marketplace-listing') {
    const isMarketplace = manifest.source.kind === 'marketplace-listing';
    const pointerUrl = isMarketplace ? manifest.source.listingUrl : manifest.source.remoteUrl;
    const safeId = String(manifest.id).replace(/[^A-Za-z0-9._-]+/g, '_');
    const urlHash = crypto.createHash('sha256').update(pointerUrl).digest('hex').slice(0, 8);
    const cacheBucket = isMarketplace ? '_marketplace' : '_remote';
    const destDir = path.resolve(resolvedRoot, cacheBucket, `${safeId}_${urlHash}`);
    if (!destDir.startsWith(`${resolvedRoot}${path.sep}`)) {
      throw new Error(`Refusing cache path outside cacheRoot: ${destDir}`);
    }
    const markerPath = path.join(destDir, '.skilltome-materialized.json');
    if (fs.existsSync(markerPath)) {
      return { dirPath: destDir, fromCache: true };
    }
    fs.mkdirSync(destDir, { recursive: true });
    fs.writeFileSync(
      markerPath,
      JSON.stringify(
        {
          id: manifest.id,
          kind: manifest.source.kind,
          ...(isMarketplace ? { listingUrl: pointerUrl } : { remoteUrl: pointerUrl }),
          fileCount: 0,
          skippedOversizeCount: 0,
          skippedBinaryCount: 0,
          skippedOpaqueBinaryCount: 0,
          skippedSymlinkCount: 0,
          skippedSymlinks: [],
          truncatedByFileCap: false,
          partialScan: false,
          verifiedBlobs: {},
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    return { dirPath: destDir, fromCache: false };
  }

  if (!isSafeRelativePath(manifest.source.path || '')) {
    throw new Error(`Unsafe source.path: "${manifest.source.path}"`);
  }

  const safeRepo = manifest.source.repo.replace('/', '__');
  const rawSub = manifest.source.path || '_root';
  const isGitMcpRoot =
    manifest.type === 'mcp' &&
    (manifest.source?.kind ?? 'git') === 'git' &&
    rawSub === '_root' &&
    !(Array.isArray(manifest.source.include) && manifest.source.include.length > 0);
  const fetchMode = isGitMcpRoot ? 'mcp-root' : 'std';
  const pathHash = crypto.createHash('sha256').update(rawSub).digest('hex').slice(0, 8);
  const safeSubBase = `${rawSub.replace(/[^A-Za-z0-9._-]+/g, '_')}_${pathHash}_${fetchMode}`;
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
    try {
      const existingMarker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
      // Allow legacy markers lacking `fetchMode` for `std`, but never reuse a `std` cache for `mcp-root`
      if (fetchMode !== 'mcp-root' || existingMarker?.fetchMode === 'mcp-root') {
        return { dirPath: destDir, fromCache: true };
      }
    } catch {
      // Corrupt marker falls through to clean refetch
    }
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

  const seenLower = new Set();
  for (const item of filesToFetch) {
    const lower = item.relPath.toLowerCase();
    if (seenLower.has(lower)) {
      throw new Error(`Case-insensitive path collision in ${manifest.id}: "${item.relPath}"`);
    }
    seenLower.add(lower);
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
        fetchMode,
        repo: manifest.source.repo,
        path: manifest.source.path,
        commit: manifest.source.commit,
        fileCount: filesToFetch.length,
        skippedOversizeCount: filesToFetch.skippedOversizeCount || 0,
        skippedBinaryCount: filesToFetch.skippedBinaryCount || 0,
        skippedOpaqueBinaryCount: filesToFetch.skippedOpaqueBinaryCount || 0,
        skippedSymlinkCount: filesToFetch.skippedSymlinkCount || 0,
        skippedSymlinks: filesToFetch.skippedSymlinks || [],
        truncatedByFileCap: Boolean(filesToFetch.truncatedByFileCap),
        partialScan: Boolean(filesToFetch.partialScan),
        verifiedBlobs,
      },
      null,
      2
    ) + '\n',
    'utf8'
  );

  return { dirPath: destDir, fromCache: false };
}
