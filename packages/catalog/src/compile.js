import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  InspectionCache,
  defaultDeterministicJudge,
  inspectComponent,
} from '@skilltome/inspector';
import { REGISTRY_SUBDIRS, validateCatalogIndex, validateManifest, validateRequiresGraph } from '@skilltome/schema';
import { materializeManifest } from './fetch-upstream.js';

/**
 * Loads all pointer manifests from `registry/<subdir>/*.json` for every canonical
 * type subdirectory exported by `@skilltome/schema` in deterministic sorted order.
 */
export function loadRegistryManifests(registryDir) {
  const entries = [];
  for (const subdir of REGISTRY_SUBDIRS) {
    const dir = path.join(registryDir, subdir);
    if (!fs.existsSync(dir)) continue;
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort((a, b) => a.localeCompare(b));
    for (const file of files) {
      const filePath = path.join(dir, file);
      const manifest = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      entries.push({ filePath, manifest });
    }
  }
  return entries;
}

/**
 * Generates a calm, plain-English 2-step drop-in install guide included inside
 * every downloadable `.skill` / `.zip` everyday bundle.
 */
export function buildInstallReadme(item) {
  const lines = [
    `${item.storefront.displayName} — Skilltome Verified Ability`,
    '='.repeat(item.storefront.displayName.length + 25),
    '',
    item.storefront.tagline,
    '',
    item.storefront.plainSummary || '',
    '',
    'How to use in Claude Desktop, Cowork, or Claude.ai:',
    '  1. Open Settings -> Capabilities (or your Skills folder).',
    '  2. Drop this file in or unzip it into your skills folder, then ask Claude to use it.',
    '',
    'How to use in ChatGPT or Gemini:',
    '  Open SKILL.md (or README.md) and paste its guidance into a Custom GPT or Gem.',
    '',
    'Provenance & License:',
    `  Source:  https://github.com/${item.source.repo}${item.source.path ? `/tree/${item.source.commit}/${item.source.path}` : `/tree/${item.source.commit}`}`,
    `  Commit:  ${item.source.commit}`,
    `  License: ${item.source.license}`,
    '',
  ];
  return lines.join('\n');
}

/**
 * Builds deterministic everyday `.zip` and `.skill` bundles for a verified ability,
 * preserving all materialized upstream files (including LICENSE/NOTICE) plus a
 * plain-English README-INSTALL.txt.
 */
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

function copyDirNoSymlinks(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '.skilltome-materialized.json' || entry.name === '.git') continue;
    if (entry.isSymbolicLink()) continue;
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirNoSymlinks(src, dst);
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dst);
    }
  }
}

export function buildEverydayBundles(item, materializedDir, bundlesDir) {
  if (typeof item?.id !== 'string' || !SLUG_RE.test(item.id)) {
    throw new Error(`Unsafe ability id for bundle generation: "${String(item?.id)}"`);
  }
  const absBundlesDir = path.resolve(bundlesDir);
  fs.mkdirSync(absBundlesDir, { recursive: true });
  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), `skilltome-bundle-${item.id}-`));
  const pkgDir = path.join(stagingRoot, item.id);
  fs.mkdirSync(pkgDir, { recursive: true });

  try {
    // Copy materialized files safely without dereferencing symlinks
    copyDirNoSymlinks(materializedDir, pkgDir);

    fs.writeFileSync(path.join(pkgDir, 'README-INSTALL.txt'), buildInstallReadme(item), 'utf8');
    fs.writeFileSync(
      path.join(pkgDir, 'skilltome-manifest.json'),
      JSON.stringify(item, null, 2) + '\n',
      'utf8'
    );

    const zipPath = path.join(absBundlesDir, `${item.id}.zip`);
    const skillPath = path.join(absBundlesDir, `${item.id}.skill`);
    fs.rmSync(zipPath, { force: true });
    fs.rmSync(skillPath, { force: true });

    execFileSync('zip', ['-r', '-q', '-X', '-y', zipPath, `./${item.id}`], { cwd: stagingRoot });
    fs.copyFileSync(zipPath, skillPath);

    return { zipPath, skillPath };
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
}

/**
 * Compiles all registry pointer manifests through `@skilltome/inspector`, validates
 * the resulting Catalog API v1 payload, and optionally builds everyday bundles.
 */
export async function compileCatalog({
  registryDir,
  catalogOutPath,
  securityReportsOutPath = null,
  bundlesDir = null,
  cacheRoot,
  inspectionCachePath,
  offline = false,
  writeAudits = false,
  judge = defaultDeterministicJudge,
  preferExternalCli = true,
  requireExternalCli = false,
  rubricVersion = undefined,
  generatedAt = new Date().toISOString(),
}) {
  const entries = loadRegistryManifests(registryDir);
  const allManifests = entries.map((e) => e.manifest);
  const cache = new InspectionCache(inspectionCachePath);

  const published = [];
  const pendingWrites = [];
  const securityReportsMap = {};
  const withheld = [];
  const rejected = [];

  for (const { filePath, manifest } of entries) {
    try {
      const { dirPath } = await materializeManifest(manifest, { cacheRoot, offline });
      const result = await inspectComponent({
        dirPath,
        manifest,
        cache,
        judge,
        preferExternalCli,
        requireExternalCli,
        registryManifests: allManifests,
        ...(rubricVersion ? { rubricVersion } : {}),
      });

      if (result.decision === 'publish') {
        const mergedTags =
          Array.isArray(manifest.storefront?.tags) && manifest.storefront.tags.length > 0
            ? manifest.storefront.tags
            : Array.isArray(result.compiledManifest.storefront?.tags) &&
                result.compiledManifest.storefront.tags.length > 0
              ? result.compiledManifest.storefront.tags
              : null;
        const curatedSf = manifest.storefront || {};
        const compiled = {
          ...result.compiledManifest,
          storefront: {
            ...result.compiledManifest.storefront,
            ...(typeof curatedSf.displayName === 'string' && curatedSf.displayName.trim().length >= 2
              ? { displayName: curatedSf.displayName.trim() }
              : {}),
            ...(typeof curatedSf.tagline === 'string' && curatedSf.tagline.trim().length >= 10
              ? { tagline: curatedSf.tagline.trim() }
              : {}),
            ...(typeof curatedSf.plainSummary === 'string' && curatedSf.plainSummary.trim().length >= 20
              ? { plainSummary: curatedSf.plainSummary.trim() }
              : {}),
            ...(Array.isArray(curatedSf.highlights) && curatedSf.highlights.length >= 2
              ? { highlights: curatedSf.highlights }
              : {}),
            ...(curatedSf.artifactSeed ? { artifactSeed: curatedSf.artifactSeed } : {}),
            ...(curatedSf.category ? { category: curatedSf.category } : {}),
            ...(mergedTags ? { tags: mergedTags } : {}),
            ...(curatedSf.experimental === true || manifest.type === 'team'
              ? { experimental: true }
              : {}),
          },
        };
        const itemCheck = validateManifest(compiled);
        if (!itemCheck.valid) {
          rejected.push({
            id: manifest.id,
            reason: `Compiled manifest failed schema validation: ${itemCheck.errors.join('; ')}`,
            blockers: itemCheck.errors,
          });
          continue;
        }
        published.push(compiled);
        if (result.securityReport) {
          let meta = null;
          const markerFile = path.join(dirPath, '.skilltome-materialized.json');
          if (fs.existsSync(markerFile)) {
            try {
              meta = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
            } catch {}
          }
          const skippedOversizeCount = Number(meta?.skippedOversizeCount || 0);
          const skippedBinaryCount = Number(meta?.skippedBinaryCount || 0);
          const skippedOpaqueBinaryCount = Number(meta?.skippedOpaqueBinaryCount || 0);
          const skippedSymlinkCount = Number(meta?.skippedSymlinkCount || 0);
          const truncatedByFileCap = Boolean(meta?.truncatedByFileCap);
          const skippedFiles = skippedOversizeCount + skippedOpaqueBinaryCount + skippedSymlinkCount;
          const partialScan =
            skippedFiles > 0 || truncatedByFileCap || Boolean(meta?.partialScan);
          securityReportsMap[compiled.id] = {
            ...result.securityReport,
            skippedOversizeCount,
            skippedBinaryCount,
            skippedOpaqueBinaryCount,
            skippedSymlinkCount,
            truncatedByFileCap,
            ...(partialScan ? { partialScan: true, skippedFiles } : {}),
            ...(compiled.type === 'mcp' ? { mcpRuntimeExternal: true } : {}),
          };
        }
        pendingWrites.push({ filePath, compiled, dirPath });
      } else if (result.decision === 'withhold') {
        withheld.push({ id: manifest.id, reason: result.reason, feedback: result.feedback });
      } else {
        rejected.push({ id: manifest.id, reason: result.reason, blockers: result.blockers });
      }
    } catch (err) {
      rejected.push({ id: manifest.id, reason: err.message, blockers: [err.message] });
    }
  }

  // Validate final published requires graph so no dangling/cyclic dependencies enter catalog.json
  const graphCheck = validateRequiresGraph(published);
  if (!graphCheck.valid) {
    throw new Error(`Compiled catalog source.requires invalid:\n- ${graphCheck.errors.join('\n- ')}`);
  }

  // Deterministic sort: featured first, then craftScore desc, then displayName asc
  published.sort((a, b) => {
    if (a.audit.tier !== b.audit.tier) return a.audit.tier === 'featured' ? -1 : 1;
    if (b.audit.craftScore !== a.audit.craftScore) return b.audit.craftScore - a.audit.craftScore;
    return a.storefront.displayName.localeCompare(b.storefront.displayName);
  });

  const catalog = {
    version: '1.0',
    generatedAt,
    items: published,
  };

  const validation = validateCatalogIndex(catalog);
  if (!validation.valid) {
    throw new Error(`Compiled catalog failed schema validation:\n- ${validation.errors.join('\n- ')}`);
  }

  // Defer registry writes & bundle builds until catalog schema passes atomically
  for (const { filePath, compiled, dirPath } of pendingWrites) {
    if (writeAudits) {
      fs.writeFileSync(filePath, JSON.stringify(compiled, null, 2) + '\n', 'utf8');
    }
    if (bundlesDir) {
      buildEverydayBundles(compiled, dirPath, bundlesDir);
    }
  }

  if (catalogOutPath) {
    fs.mkdirSync(path.dirname(catalogOutPath), { recursive: true });
    fs.writeFileSync(catalogOutPath, JSON.stringify(catalog, null, 2) + '\n', 'utf8');
  }

  let securityReportsSummary = null;
  if (securityReportsOutPath) {
    const orderedReports = {};
    const catTotals = new Map();
    let cleanCount = 0;
    let observedCount = 0;
    let maxRisk = 0;
    let derivedVersion = '';
    for (const item of published) {
      const rep = securityReportsMap[item.id];
      if (!rep) continue;
      if (!derivedVersion && rep.scannerVersion) derivedVersion = rep.scannerVersion;
      orderedReports[item.id] = rep;
      if (rep.riskScore === 0 && rep.observationCount === 0) cleanCount += 1;
      else observedCount += 1;
      if (rep.riskScore > maxRisk) maxRisk = rep.riskScore;
      for (const c of rep.categories || []) {
        catTotals.set(c.name, (catTotals.get(c.name) ?? 0) + c.count);
      }
    }
    const categoryTotals = Array.from(catTotals.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    securityReportsSummary = {
      generatedAt,
      scannerVersion: derivedVersion || '2.12.0',
      totalScanned: Object.keys(orderedReports).length,
      cleanCount,
      observedCount,
      maxRisk,
      categoryTotals,
      reports: orderedReports,
    };
    fs.mkdirSync(path.dirname(securityReportsOutPath), { recursive: true });
    fs.writeFileSync(
      securityReportsOutPath,
      JSON.stringify(securityReportsSummary, null, 2) + '\n',
      'utf8'
    );
  }

  return {
    catalog,
    securityReports: securityReportsSummary,
    counts: {
      total: entries.length,
      published: published.length,
      withheld: withheld.length,
      rejected: rejected.length,
    },
    withheld,
    rejected,
  };
}
