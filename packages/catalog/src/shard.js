import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  InspectionCache,
  defaultDeterministicJudge,
  inspectComponent,
} from '@skilltome/inspector';
import { validateManifest } from '@skilltome/schema';
import {
  buildEverydayBundles,
  buildMcpbManifest,
  detectRootSkillMd,
  finalizeCompiledCatalog,
  loadRegistryManifests,
} from './compile.js';
import { materializeManifest } from './fetch-upstream.js';

const DEFAULT_PUBLIC_BASE_URL = 'https://skilltome.xyz';

/**
 * Deterministically maps an ability ID to a shard index in `[0, totalShards)`.
 */
export function computeShardIndex(abilityId, totalShards) {
  if (!Number.isInteger(totalShards) || totalShards < 1) {
    throw new Error(`Invalid totalShards: ${totalShards}`);
  }
  const digest = crypto.createHash('sha256').update(String(abilityId)).digest();
  return digest.readUInt32BE(0) % totalShards;
}

/**
 * Partitions loaded registry entries into deterministic shards keyed by SHA-256 of `manifest.id`.
 */
export function filterEntriesForShard(entries, shardIndex, totalShards) {
  if (!Number.isInteger(totalShards) || totalShards < 1) {
    throw new Error(`Invalid totalShards: ${totalShards}`);
  }
  if (!Number.isInteger(shardIndex) || shardIndex < 0 || shardIndex >= totalShards) {
    throw new Error(`Invalid shardIndex ${shardIndex} for totalShards ${totalShards}`);
  }
  return entries.filter(({ manifest }) => computeShardIndex(manifest.id, totalShards) === shardIndex);
}

/**
 * Compiles one shard of registry pointer manifests so CI can run a parallel N-way matrix.
 * Passes the full manifest list into `inspectComponent` for accurate cross-manifest validation.
 */
export async function compileCatalogShard({
  shardIndex,
  totalShards,
  shardOutPath = null,
  registryDir,
  bundlesDir = null,
  publicBaseUrl = DEFAULT_PUBLIC_BASE_URL,
  cacheRoot,
  inspectionCachePath,
  offline = false,
  judge = defaultDeterministicJudge,
  preferExternalCli = true,
  requireExternalCli = false,
  verifyMcpRegistry = false,
  rubricVersion = undefined,
  reuseCommittedAudit = false,
  generatedAt = new Date().toISOString(),
}) {
  const allEntries = loadRegistryManifests(registryDir);
  const allManifests = allEntries.map((e) => e.manifest);
  const shardEntries = filterEntriesForShard(allEntries, shardIndex, totalShards);
  const cache = new InspectionCache(inspectionCachePath);

  const records = [];
  const withheld = [];
  const rejected = [];

  for (const { manifest } of shardEntries) {
    try {
      const { dirPath } = await materializeManifest(manifest, { cacheRoot, offline });
      const result = await inspectComponent({
        dirPath,
        manifest,
        cache,
        judge,
        preferExternalCli,
        requireExternalCli,
        verifyMcpRegistry: Boolean(verifyMcpRegistry && !offline),
        verifyRemoteMcpLive: !offline,
        registryManifests: allManifests,
        reuseCommittedAudit,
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
        const baseOrigin = String(publicBaseUrl || DEFAULT_PUBLIC_BASE_URL).replace(/\/+$/, '');
        const isMarketplaceListing = compiled.source?.kind === 'marketplace-listing';
        const isMetadataOnly =
          isMarketplaceListing || compiled.source?.kind === 'remote-mcp';
        const rootSkill = isMarketplaceListing
          ? { found: false, filename: null }
          : detectRootSkillMd(dirPath);
        const hasSkillMd = !isMarketplaceListing && compiled.type !== 'mcp' && rootSkill.found;
        const mcpbManifest = compiled.type === 'mcp' ? buildMcpbManifest(compiled, dirPath) : null;
        const nextInstall = {
          ...(compiled.install || {}),
          hasSkillMd,
          ...(mcpbManifest ? { mcpbUrl: `${baseOrigin}/bundles/${compiled.id}.mcpb` } : {}),
        };
        if (!mcpbManifest) delete nextInstall.mcpbUrl;
        compiled.install = nextInstall;

        const itemCheck = validateManifest(compiled);
        if (!itemCheck.valid) {
          rejected.push({
            id: manifest.id,
            reason: `Compiled manifest failed schema validation: ${itemCheck.errors.join('; ')}`,
            blockers: itemCheck.errors,
          });
          continue;
        }

        const securityReport =
          !isMetadataOnly && result.securityReport
            ? {
                ...result.securityReport,
                ...(compiled.type === 'mcp' ? { mcpRuntimeExternal: true } : {}),
              }
            : null;

        let shortDocContent = null;
        if (!isMarketplaceListing && compiled.type !== 'mcp' && rootSkill?.found && rootSkill.filename) {
          const rawContent = fs
            .readFileSync(path.join(dirPath, rootSkill.filename), 'utf8')
            .replace(/\r\n/g, '\n')
            .trimEnd();
          shortDocContent = `${rawContent}\n`;
        }

        const bundleFiles = [];
        if (bundlesDir && !isMarketplaceListing) {
          const built = buildEverydayBundles(compiled, dirPath, bundlesDir, { mcpbManifest });
          bundleFiles.push(path.basename(built.bundlePath));
          if (built.mcpbPath) bundleFiles.push(path.basename(built.mcpbPath));
        }

        records.push({
          compiled,
          securityReport,
          shortDocContent,
          bundleFiles,
        });
      } else if (result.decision === 'withhold') {
        withheld.push({ id: manifest.id, reason: result.reason, feedback: result.feedback });
      } else {
        rejected.push({ id: manifest.id, reason: result.reason, blockers: result.blockers });
      }
    } catch (err) {
      rejected.push({ id: manifest.id, reason: err.message, blockers: [err.message] });
    }
  }

  const shardPayload = {
    version: '1.0',
    shardIndex,
    totalShards,
    totalManifests: shardEntries.length,
    generatedAt,
    entries: records,
    withheld,
    rejected,
  };

  if (shardOutPath) {
    fs.mkdirSync(path.dirname(shardOutPath), { recursive: true });
    fs.writeFileSync(shardOutPath, JSON.stringify(shardPayload) + '\n', 'utf8');
  }

  return shardPayload;
}

/**
 * Merges a complete set of shard JSON files (`0..totalShards-1`) and runs the exact
 * shared `finalizeCompiledCatalog()` pipeline so merged artifacts are byte-equivalent
 * to a single-pass `compileCatalog()` invocation with the same `generatedAt`.
 */
export function mergeCatalogShards({
  shardPaths,
  catalogOutPath = null,
  securityReportsOutPath = null,
  securityReportsDir = null,
  securitySummaryOutPath = null,
  shortDocsDir = null,
  bundlesDir = null,
  generatedAt = null,
}) {
  if (!Array.isArray(shardPaths) || shardPaths.length === 0) {
    throw new Error('mergeCatalogShards requires at least one shard path.');
  }

  const shards = shardPaths.map((p) => {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!Number.isInteger(raw?.shardIndex) || !Number.isInteger(raw?.totalShards) || raw.totalShards < 1) {
      throw new Error(`Invalid shard metadata in ${p}`);
    }
    if (!Array.isArray(raw.entries)) {
      throw new Error(`Missing entries array in shard ${p}`);
    }
    return { filePath: p, data: raw };
  });

  const expectedTotal = shards[0].data.totalShards;
  const seenShards = new Set();
  for (const { filePath, data } of shards) {
    if (data.totalShards !== expectedTotal) {
      throw new Error(
        `Shard total mismatch in ${filePath}: expected ${expectedTotal}, got ${data.totalShards}`
      );
    }
    if (data.shardIndex < 0 || data.shardIndex >= expectedTotal) {
      throw new Error(`Out-of-range shardIndex ${data.shardIndex} in ${filePath}`);
    }
    if (seenShards.has(data.shardIndex)) {
      throw new Error(`Duplicate shardIndex ${data.shardIndex} detected (${filePath})`);
    }
    seenShards.add(data.shardIndex);
  }

  if (seenShards.size !== expectedTotal) {
    const missing = [];
    for (let i = 0; i < expectedTotal; i++) {
      if (!seenShards.has(i)) missing.push(i);
    }
    throw new Error(`Missing shard(s): ${missing.join(', ')} (expected ${expectedTotal} total)`);
  }

  // Sort shards by shardIndex for deterministic withheld/rejected ordering
  shards.sort((a, b) => a.data.shardIndex - b.data.shardIndex);

  const published = [];
  const securityReportsMap = {};
  const shortDocsMap = new Map();
  const expectedBundleFiles = new Set();
  const withheld = [];
  const rejected = [];
  const seenAbilityIds = new Set();
  let totalCount = 0;

  for (const { data } of shards) {
    totalCount += Number.isInteger(data.totalManifests) ? data.totalManifests : data.entries.length;
    for (const rec of data.entries) {
      const id = rec?.compiled?.id;
      if (!id) throw new Error('Shard entry is missing compiled.id');
      if (seenAbilityIds.has(id)) {
        throw new Error(`Duplicate ability id "${id}" across shards`);
      }
      seenAbilityIds.add(id);
      published.push(rec.compiled);
      if (rec.securityReport) {
        securityReportsMap[id] = rec.securityReport;
      }
      if (typeof rec.shortDocContent === 'string') {
        shortDocsMap.set(id, rec.shortDocContent);
      }
      for (const bf of rec.bundleFiles || []) {
        if (typeof bf === 'string' && bf) expectedBundleFiles.add(bf);
      }
    }
    for (const w of data.withheld || []) withheld.push(w);
    for (const r of data.rejected || []) rejected.push(r);
  }

  const resolvedGeneratedAt = generatedAt || shards[0].data.generatedAt || new Date().toISOString();

  return finalizeCompiledCatalog({
    published,
    securityReportsMap,
    shortDocsMap,
    expectedBundleFiles: bundlesDir ? expectedBundleFiles : null,
    catalogOutPath,
    securityReportsOutPath,
    securityReportsDir,
    securitySummaryOutPath,
    bundlesDir,
    shortDocsDir,
    generatedAt: resolvedGeneratedAt,
    totalCount,
    withheld,
    rejected,
  });
}
