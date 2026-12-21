import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCatalogIndex } from '@skilltome/schema';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REMOTE_CATALOG_URL = 'https://skilltome.xyz/api/v1/catalog.json';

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
    const res = await fetch(target);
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
 * @param {any} item
 */
export async function fetchUpstreamAbilityFiles(item) {
  const { repo, commit, path: subPath = '' } = item.source;
  const treeUrl = `https://api.github.com/repos/${repo}/git/trees/${commit}?recursive=1`;
  const headers = { 'User-Agent': 'skilltome-cli/0.1.0', Accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const treeRes = await fetch(treeUrl, { headers });
  if (!treeRes.ok) {
    throw new Error(`Failed to fetch upstream tree for ${item.id} (${repo}@${commit}): HTTP ${treeRes.status}`);
  }
  const treeData = await treeRes.json();
  const prefix = subPath ? `${subPath.replace(/\/+$/, '')}/` : '';

  const matchingBlobs = (treeData.tree || []).filter((entry) => {
    if (entry.type !== 'blob') return false;
    if (!prefix) return true;
    return entry.path.startsWith(prefix);
  });

  if (matchingBlobs.length === 0) {
    throw new Error(`No files found for ${item.id} at ${repo}/${subPath}@${commit}`);
  }

  const files = [];
  const expectedShas = {};
  for (const blob of matchingBlobs) {
    const relPath = prefix ? blob.path.slice(prefix.length) : blob.path;
    const rawUrl = `https://raw.githubusercontent.com/${repo}/${commit}/${blob.path}`;
    const rawRes = await fetch(rawUrl, { headers: { 'User-Agent': 'skilltome-cli/0.1.0' } });
    if (!rawRes.ok) {
      throw new Error(`Failed to download ${blob.path} for ${item.id}: HTTP ${rawRes.status}`);
    }
    const content = Buffer.from(await rawRes.arrayBuffer());
    files.push({ path: relPath, content, gitBlobSha: blob.sha });
    expectedShas[relPath] = blob.sha;
  }

  return { files, expectedShas };
}
