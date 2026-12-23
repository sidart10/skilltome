import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isBlockedProprietarySource, isSafeRelativePath, validateCatalogIndex } from '@skilltome/schema';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REMOTE_CATALOG_URL = 'https://skilltome.xyz/api/v1/catalog.json';
const ALLOW_MONOREPO_AUTO_CATALOG = true;
const GITHUB_REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const SHA40_RE = /^[0-9a-f]{40}$/;
const PLACEHOLDER_SHA40 = '0'.repeat(40);
const MAX_CATALOG_BYTES = 10 * 1024 * 1024;

const ROOT_DOC_ALLOW_RE =
  /^(?:SKILL\.md|AGENTS\.md|README\.md|LICENSE(?:\.[A-Za-z0-9]+)?|LICENCE(?:\.[A-Za-z0-9]+)?|NOTICE(?:\.[A-Za-z0-9]+)?|COPYING(?:\.[A-Za-z0-9]+)?|package\.json|pyproject\.toml|server\.json|mcp\.json|\.mcp\.json|plugin\.json|\.claude-plugin\/plugin\.json)$/i;

const BINARY_SKIP_RE =
  /\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|otf|eot|mp4|mov|pdf|zip|tar|gz|exe|dll|so|dylib|wasm)$/i;

const MAX_BLOB_BYTES = 512_000;
const MAX_LICENSE_BLOB_BYTES = 128_000;
const MAX_BLOBS_PER_ABILITY = 40;
const FETCH_CONCURRENCY = 6;
const FETCH_TIMEOUT_MS = 20_000;

export function stripUnsafeText(value) {
  return String(value ?? '')
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
}

async function readBufferWithLimit(res, maxBytes, label) {
  const lenHeader = Number(res.headers?.get?.('content-length') || 0);
  if (Number.isFinite(lenHeader) && lenHeader > maxBytes) {
    throw new Error(`${label} exceeds maximum size of ${maxBytes} bytes`);
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    let buf;
    if (typeof res.arrayBuffer === 'function') {
      buf = Buffer.from(await res.arrayBuffer());
    } else if (typeof res.text === 'function') {
      buf = Buffer.from(await res.text(), 'utf8');
    } else if (typeof res.json === 'function') {
      buf = Buffer.from(JSON.stringify(await res.json()), 'utf8');
    } else {
      throw new Error(`${label} response body is unreadable`);
    }
    if (buf.length > maxBytes) {
      throw new Error(`${label} exceeds maximum size of ${maxBytes} bytes`);
    }
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`${label} exceeds maximum size of ${maxBytes} bytes`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

/**
 * Loads the Skilltome Catalog API v1 JSON from an explicit path/URL, environment variable,
 * monorepo local data file, or remote default.
 * @param {{ catalogPath?: string, catalog?: any }} [options]
 */
export async function loadCatalog(options = {}) {
  if (options.catalog) {
    return options.catalog;
  }

  const explicitTarget = options.catalogPath || process.env.SKILLTOME_CATALOG_PATH || '';
  const target =
    explicitTarget ||
    resolveLocalMonorepoCatalog() ||
    DEFAULT_REMOTE_CATALOG_URL;

  if (explicitTarget) {
    process.stderr.write(`[skilltome] Using custom catalog source: ${explicitTarget}\n`);
  }

  let raw;
  if (/^https?:\/\//i.test(target)) {
    const parsed = new URL(target);
    const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
      throw new Error(`Refusing insecure catalog URL "${target}": use https:// (or loopback http://).`);
    }
    const res = await fetch(parsed.toString(), {
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch catalog from ${target} (HTTP ${res.status})`);
    }
    const buf = await readBufferWithLimit(res, MAX_CATALOG_BYTES, 'Catalog payload');
    raw = JSON.parse(buf.toString('utf8'));
  } else {
    const absPath = path.resolve(target);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Catalog file not found at ${absPath}`);
    }
    const stat = fs.statSync(absPath);
    if (stat.size > MAX_CATALOG_BYTES) {
      throw new Error(`Catalog file exceeds maximum size of ${MAX_CATALOG_BYTES} bytes`);
    }
    raw = JSON.parse(fs.readFileSync(absPath, 'utf8'));
  }

  const validation = validateCatalogIndex(raw);
  if (!validation.valid) {
    throw new Error(`Invalid catalog index: ${validation.errors.slice(0, 3).join('; ')}`);
  }

  return raw;
}

function resolveLocalMonorepoCatalog() {
  if (!ALLOW_MONOREPO_AUTO_CATALOG) return null;
  const candidate = path.resolve(__dirname, '../../../apps/web/src/data/catalog.json');
  if (fs.existsSync(candidate)) return candidate;
  return null;
}

/**
 * Searches catalog items by free-text query, optional category, and optional component type.
 * @param {{ items: any[] }} catalog
 * @param {{ query?: string, category?: string, type?: string }} [filters]
 */
export function searchCatalog(catalog, { query = '', category = '', type = '' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const cat = String(category || '').trim().toLowerCase();
  const typ = String(type || '').trim().toLowerCase();

  return (catalog.items || []).filter((item) => {
    if (cat && cat !== 'all' && item.storefront?.category?.toLowerCase() !== cat) {
      return false;
    }
    if (typ && typ !== 'all' && item.type?.toLowerCase() !== typ) {
      return false;
    }
    if (!q) return true;

    const haystack = [
      item.id,
      item.type,
      item.source?.repo,
      item.storefront?.displayName,
      item.storefront?.category,
      item.storefront?.tagline,
      item.storefront?.plainSummary || '',
      ...(item.storefront?.highlights || []),
      ...(item.storefront?.tags || []),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    return haystack.includes(q);
  });
}

/**
 * Finds a single catalog ability by exact id.
 * @param {{ items: any[] }} catalog
 * @param {string} id
 */
export function findCatalogItem(catalog, id) {
  return (catalog.items || []).find((item) => item.id === id) || null;
}

/**
 * Fetches live runtime lifecycle overrides (`GET /api/v1/lifecycle`) from the Skilltome Worker.
 * Fails open to `{}` on offline/network errors so pinned local installs still function.
 */
export async function fetchLifecycleOverrides({
  mcpUrl = 'https://mcp.skilltome.xyz',
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof fetchImpl !== 'function') return {};
  try {
    const parsed = new URL(mcpUrl || 'https://mcp.skilltome.xyz');
    const isLoopback =
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '[::1]';
    if (parsed.username || parsed.password) return {};
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) return {};
    const res = await fetchImpl(`${parsed.origin}/api/v1/lifecycle`, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
    if (!res?.ok) {
      process.stderr.write(`[skilltome] Warning: unable to reach lifecycle overrides (${res?.status ?? 'error'}); continuing with local/catalog metadata.\n`);
      return {};
    }
    const buf = await readBufferWithLimit(res, 1024 * 1024, 'Lifecycle overrides');
    const parsedJson = JSON.parse(buf.toString('utf8'));
    if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) return {};
    const overrides = parsedJson.overrides;
    return overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? overrides : {};
  } catch {
    process.stderr.write('[skilltome] Warning: could not fetch live lifecycle overrides; continuing with local/catalog metadata.\n');
    return {};
  }
}

/**
 * Formats an ability's verified provenance, license, craft score, compatibility, and highlights.
 * @param {any} item
 */
export function formatInspectReport(item) {
  const compatEntries = Object.entries(item.audit?.harnessCompat || {});
  const compatSummary =
    compatEntries.length > 0
      ? compatEntries.map(([k, v]) => `${k}: ${v}`).join(', ')
      : 'claude-code: native';

  const isMarketplace = item.source?.kind === 'marketplace-listing';
  const isRemoteMcp = item.source?.kind === 'remote-mcp';
  const provenanceLine = isMarketplace
    ? `  Listing:    ${stripUnsafeText(item.source.listingUrl || '')} (hosted by ${stripUnsafeText(item.source.vendor || 'vendor')})`
    : isRemoteMcp
      ? `  Endpoint:   ${stripUnsafeText(item.source.remoteUrl || '')} (hosted by ${stripUnsafeText(item.source.vendor || 'vendor')})`
      : `  Provenance: github.com/${stripUnsafeText(item.source.repo)}${item.source.path ? `/${stripUnsafeText(item.source.path)}` : ''} @ ${stripUnsafeText(item.source.commit)}`;

  const lines = [
    `${stripUnsafeText(item.storefront.displayName)} (${stripUnsafeText(item.id)})`,
    `  Type:       ${stripUnsafeText(item.type)}`,
    `  Category:   ${stripUnsafeText(item.storefront.category)}`,
    `  Summary:    ${stripUnsafeText(item.storefront.plainSummary || item.storefront.tagline)}`,
    provenanceLine,
    ...(item.source?.license ? [`  License:    ${stripUnsafeText(item.source.license)}`] : []),
    `  Audit:      ${stripUnsafeText(item.audit.tier)} · craft ${stripUnsafeText(item.audit.craftScore)}/100 · security ${stripUnsafeText(item.audit.securityVerdict)}`,
    `  Harnesses:  ${stripUnsafeText(compatSummary)}`,
    `  Highlights: ${(item.storefront.highlights || []).map(stripUnsafeText).join(' · ')}`,
  ];
  if (isMarketplace) {
    lines.push('  Note:       Pointer-only first-party marketplace listing. Open the listing URL above to add it directly in its native app.');
  } else if (item.type === 'mcp') {
    lines.push(
      isRemoteMcp
        ? '  Note:       Remote hosted MCP endpoint — runtime code is hosted externally by the vendor.'
        : '  Note:       GitHub metadata/server.json are SHA-pinned; MCP server runtime executes the version-pinned npm/PyPI package.'
    );
  }
  return lines.join('\n');
}

/**
 * Default upstream fetcher that retrieves files for a pinned GitHub repo + commit SHA
 * via GitHub's Git Trees API and raw.githubusercontent.com.
 * Applies root doc allowlist, `source.include`, single-file `source.path`, binary/size/file caps,
 * segment-encoded raw URLs, bounded concurrency, and fetch timeouts.
 * @param {any} item
 */
export async function fetchUpstreamAbilityFiles(item) {
  const { repo, commit, path: subPath = '', include } = item.source || {};
  if (typeof repo !== 'string' || !GITHUB_REPO_RE.test(repo)) {
    throw new Error(`Invalid upstream repository identifier "${String(repo)}" for ${item?.id || 'unknown'}.`);
  }
  if (typeof commit !== 'string' || !SHA40_RE.test(commit) || commit === PLACEHOLDER_SHA40) {
    throw new Error(`Invalid upstream commit SHA "${String(commit)}" for ${item?.id || 'unknown'}. Must be a pinned 40-char lowercase hex SHA.`);
  }
  const cleanSubPath = String(subPath || '').replace(/\/+$/, '');
  if (!isSafeRelativePath(cleanSubPath)) {
    throw new Error(`Unsafe upstream path "${cleanSubPath}" for ${item?.id || 'unknown'}.`);
  }
  const treeUrl = `https://api.github.com/repos/${repo}/git/trees/${commit}?recursive=1`;
  const headers = { 'User-Agent': 'skilltome-cli/0.2.0', Accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const treeRes = await fetch(treeUrl, {
    headers,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!treeRes.ok) {
    const rateHint =
      treeRes.status === 403 && !process.env.GITHUB_TOKEN
        ? " (Tip: set GITHUB_TOKEN to raise GitHub's 60 req/hr unauthenticated API limit.)"
        : '';
    throw new Error(`Failed to fetch upstream tree for ${item.id} (${repo}@${commit}): HTTP ${treeRes.status}${rateHint}`);
  }
  const treeBuf = await readBufferWithLimit(treeRes, MAX_CATALOG_BYTES, `Upstream tree for ${item.id}`);
  const treeData = JSON.parse(treeBuf.toString('utf8'));
  const hasInclude = Array.isArray(include) && include.length > 0;
  if (treeData.truncated === true) {
    throw new Error(`Upstream repository tree for ${item.id} (${repo}@${commit}) was truncated by GitHub.`);
  }

  const allBlobs = (treeData.tree || []).filter(
    (entry) =>
      entry &&
      entry.type === 'blob' &&
      isSafeRelativePath(entry.path) &&
      !isBlockedProprietarySource(repo, entry.path)
  );

  const selected = [];
  for (const blob of allBlobs) {
    if (BINARY_SKIP_RE.test(blob.path)) continue;
    if (typeof blob.size === 'number' && blob.size > MAX_BLOB_BYTES) continue;

    let relPath = null;
    if (cleanSubPath === '') {
      if (hasInclude) {
        if (include.some((inc) => blob.path === inc || blob.path.startsWith(`${inc}/`))) {
          relPath = blob.path;
        }
      } else if (ROOT_DOC_ALLOW_RE.test(blob.path)) {
        relPath = blob.path;
      }
    } else if (blob.path === cleanSubPath) {
      relPath = path.posix.basename(blob.path);
    } else if (blob.path.startsWith(`${cleanSubPath}/`)) {
      const sub = blob.path.slice(cleanSubPath.length + 1);
      if (hasInclude) {
        if (include.some((inc) => sub === inc || sub.startsWith(`${inc}/`))) {
          relPath = sub;
        }
      } else {
        relPath = sub;
      }
    }

    if (relPath && isSafeRelativePath(relPath)) {
      selected.push({ blob, relPath });
    }
  }

  const capped = selected.slice(0, MAX_BLOBS_PER_ABILITY);

  // Preserve root LICENSE / NOTICE / COPYING if missing from the selected files (capped at 128 KB)
  const hasLicense = capped.some((s) => /^licen[cs]e|^copying/i.test(path.posix.basename(s.relPath)));
  if (!hasLicense) {
    const rootLicense = allBlobs.find(
      (b) =>
        /^(?:LICENSE|LICENSE\.txt|LICENSE\.md|LICENCE|COPYING)$/i.test(b.path) &&
        (typeof b.size !== 'number' || b.size <= MAX_LICENSE_BLOB_BYTES)
    );
    if (rootLicense) {
      capped.push({ blob: rootLicense, relPath: rootLicense.path });
    }
  }
  const hasNotice = capped.some((s) => /^notice/i.test(path.posix.basename(s.relPath)));
  if (!hasNotice) {
    const rootNotice = allBlobs.find(
      (b) =>
        /^NOTICE(?:\.txt|\.md)?$/i.test(b.path) &&
        (typeof b.size !== 'number' || b.size <= MAX_LICENSE_BLOB_BYTES)
    );
    if (rootNotice) {
      capped.push({ blob: rootNotice, relPath: rootNotice.path });
    }
  }

  if (capped.length === 0) {
    throw new Error(`No files found for ${item.id} at ${repo}/${cleanSubPath}@${commit}`);
  }

  const files = new Array(capped.length);
  const expectedShas = {};

  for (let i = 0; i < capped.length; i += FETCH_CONCURRENCY) {
    const batch = capped.slice(i, i + FETCH_CONCURRENCY);
    await Promise.all(
      batch.map(async ({ blob, relPath }, idx) => {
        const encodedPath = blob.path.split('/').map(encodeURIComponent).join('/');
        const rawUrl = `https://raw.githubusercontent.com/${repo}/${commit}/${encodedPath}`;
        const rawRes = await fetch(rawUrl, {
          headers: { 'User-Agent': 'skilltome-cli/0.2.0' },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!rawRes.ok) {
          throw new Error(`Failed to download ${blob.path} for ${item.id}: HTTP ${rawRes.status}`);
        }
        const content = await readBufferWithLimit(rawRes, MAX_BLOB_BYTES, blob.path);
        files[i + idx] = { path: relPath, content, gitBlobSha: blob.sha };
        expectedShas[relPath] = blob.sha;
      })
    );
  }

  return { files, expectedShas };
}
