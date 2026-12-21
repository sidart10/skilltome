import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSafeRelativePath, validateCatalogIndex } from '@skilltome/schema';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REMOTE_CATALOG_URL = 'https://skilltome.xyz/api/v1/catalog.json';

const ROOT_DOC_ALLOW_RE =
  /^(?:SKILL\.md|AGENTS\.md|README\.md|LICENSE(?:\.[A-Za-z0-9]+)?|LICENCE(?:\.[A-Za-z0-9]+)?|NOTICE(?:\.[A-Za-z0-9]+)?|COPYING(?:\.[A-Za-z0-9]+)?|package\.json|pyproject\.toml|server\.json|mcp\.json|\.mcp\.json|plugin\.json|\.claude-plugin\/plugin\.json)$/i;

const BINARY_SKIP_RE =
  /\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|otf|eot|mp4|mov|pdf|zip|tar|gz|exe|dll|so|dylib|wasm)$/i;

const MAX_BLOB_BYTES = 512_000;
const MAX_BLOBS_PER_ABILITY = 40;
const FETCH_CONCURRENCY = 6;
const FETCH_TIMEOUT_MS = 20_000;

/**
 * Loads the Skilltome Catalog API v1 JSON from an explicit path/URL, environment variable,
 * monorepo local data file, or remote default.
 * @param {{ catalogPath?: string, catalog?: any }} [options]
 */
export async function loadCatalog(options = {}) {
  if (options.catalog) {
    return options.catalog;
  }

  const target =
    options.catalogPath ||
    process.env.SKILLTOME_CATALOG_PATH ||
    resolveLocalMonorepoCatalog() ||
    DEFAULT_REMOTE_CATALOG_URL;

  let raw;
  if (/^https?:\/\//i.test(target)) {
    const res = await fetch(target, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) {
      throw new Error(`Failed to fetch catalog from ${target} (HTTP ${res.status})`);
    }
    raw = await res.json();
  } else {
    const absPath = path.resolve(target);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Catalog file not found at ${absPath}`);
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
  const candidates = [
    path.resolve(__dirname, '../../../apps/web/src/data/catalog.json'),
    path.resolve(process.cwd(), 'apps/web/src/data/catalog.json'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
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
 * Formats an ability's verified provenance, license, craft score, compatibility, and highlights.
 * @param {any} item
 */
export function formatInspectReport(item) {
  const compatEntries = Object.entries(item.audit?.harnessCompat || {});
  const compatSummary =
    compatEntries.length > 0
      ? compatEntries.map(([k, v]) => `${k}: ${v}`).join(', ')
      : 'claude-code: native';

  const lines = [
    `${item.storefront.displayName} (${item.id})`,
    `  Type:       ${item.type}`,
    `  Category:   ${item.storefront.category}`,
    `  Summary:    ${item.storefront.plainSummary || item.storefront.tagline}`,
    `  Provenance: github.com/${item.source.repo}${item.source.path ? `/${item.source.path}` : ''} @ ${item.source.commit}`,
    `  License:    ${item.source.license}`,
    `  Audit:      ${item.audit.tier} · craft ${item.audit.craftScore}/100 · security ${item.audit.securityVerdict}`,
    `  Harnesses:  ${compatSummary}`,
    `  Highlights: ${(item.storefront.highlights || []).join(' · ')}`,
  ];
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
  const { repo, commit, path: subPath = '', include } = item.source;
  const cleanSubPath = String(subPath || '').replace(/\/+$/, '');
  const treeUrl = `https://api.github.com/repos/${repo}/git/trees/${commit}?recursive=1`;
  const headers = { 'User-Agent': 'skilltome-cli/0.1.0', Accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const treeRes = await fetch(treeUrl, {
    headers,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!treeRes.ok) {
    throw new Error(`Failed to fetch upstream tree for ${item.id} (${repo}@${commit}): HTTP ${treeRes.status}`);
  }
  const treeData = await treeRes.json();
  const hasInclude = Array.isArray(include) && include.length > 0;
  if (treeData.truncated === true && cleanSubPath === '' && !hasInclude) {
    throw new Error(`Upstream repository tree for ${item.id} (${repo}@${commit}) was truncated by GitHub.`);
  }

  const allBlobs = (treeData.tree || []).filter(
    (entry) => entry && entry.type === 'blob' && isSafeRelativePath(entry.path)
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

  // Preserve root LICENSE / NOTICE / COPYING if missing from the selected files
  const hasLicense = capped.some((s) => /^licen[cs]e|^copying/i.test(path.posix.basename(s.relPath)));
  if (!hasLicense) {
    const rootLicense = allBlobs.find((b) =>
      /^(?:LICENSE|LICENSE\.txt|LICENSE\.md|LICENCE|COPYING)$/i.test(b.path)
    );
    if (rootLicense) {
      capped.push({ blob: rootLicense, relPath: rootLicense.path });
    }
  }
  const hasNotice = capped.some((s) => /^notice/i.test(path.posix.basename(s.relPath)));
  if (!hasNotice) {
    const rootNotice = allBlobs.find((b) => /^NOTICE(?:\.txt|\.md)?$/i.test(b.path));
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
          headers: { 'User-Agent': 'skilltome-cli/0.1.0' },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!rawRes.ok) {
          throw new Error(`Failed to download ${blob.path} for ${item.id}: HTTP ${rawRes.status}`);
        }
        const content = Buffer.from(await rawRes.arrayBuffer());
        files[i + idx] = { path: relPath, content, gitBlobSha: blob.sha };
        expectedShas[relPath] = blob.sha;
      })
    );
  }

  return { files, expectedShas };
}
