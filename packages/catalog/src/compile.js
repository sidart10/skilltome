import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  InspectionCache,
  defaultDeterministicJudge,
  inspectComponent,
} from '@skilltome/inspector';
import {
  REGISTRY_SUBDIRS,
  extractMcpServerSpec,
  validateCatalogIndex,
  validateManifest,
  validateRequiresGraph,
} from '@skilltome/schema';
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

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const DEFAULT_PUBLIC_BASE_URL = 'https://skilltome.xyz';

/**
 * Detects a regular (non-symlink) root `SKILL.md` (case-insensitive) inside a materialized directory.
 */
export function detectRootSkillMd(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) {
    return { found: false, filename: null };
  }
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  // Prefer exact `SKILL.md` if both ever appeared on a case-sensitive FS
  const exact = entries.find((e) => !e.isSymbolicLink() && e.isFile() && e.name === 'SKILL.md');
  if (exact) return { found: true, filename: exact.name };
  const match = entries.find((e) => !e.isSymbolicLink() && e.isFile() && /^skill\.md$/i.test(e.name));
  return { found: Boolean(match), filename: match ? match.name : null };
}

const INSTRUCTION_FILES_BY_TYPE = {
  routine: ['routine.md'],
  agent: ['agent.md', 'profile.md'],
};

/** Finds the root file holding an ability's instructions: `SKILL.md`, else the type's own convention. */
export function detectInstructionFile(type, dirPath) {
  const skill = detectRootSkillMd(dirPath);
  if (skill.found) return skill.filename;
  const names = INSTRUCTION_FILES_BY_TYPE[type];
  if (!names || !dirPath || !fs.existsSync(dirPath)) return null;
  const files = fs.readdirSync(dirPath, { withFileTypes: true }).filter((e) => e.isFile());
  for (const name of names) {
    const match = files.find((e) => e.name.toLowerCase() === name);
    if (match) return match.name;
  }
  return null;
}

/** Reads the short doc published at `/s/<id>`, or `null` when there is no single instruction file. */
export function readShortDoc(item, dirPath) {
  if (item.source?.kind === 'marketplace-listing' || item.type === 'mcp') return null;
  const filename = detectInstructionFile(item.type, dirPath);
  if (!filename) return null;
  const raw = fs.readFileSync(path.join(dirPath, filename), 'utf8').replace(/\r\n/g, '\n').trimEnd();
  return `${raw}\n`;
}

const SKILL_FRONTMATTER_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/**
 * Parses the top-level YAML frontmatter `name:` field from a `SKILL.md` file.
 * Returns a safe skill slug matching `/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/` or `null`.
 */
export function parseSkillFrontmatterName(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
  const head = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').slice(0, 8192);
  if (!head.startsWith('---\n')) return null;
  const closeMatch = head.slice(4).match(/\n---(?=[ \t]*(?:\n|$))/);
  if (!closeMatch || closeMatch.index === undefined) return null;
  const block = head.slice(4, 4 + closeMatch.index);
  const nameMatch = block.match(/^name:\s*(.+?)\s*$/m);
  if (!nameMatch) return null;
  let value = nameMatch[1].trim();
  const doubleQuoted = value.match(/^"([^"]*)"(?:\s+#.*)?$/);
  const singleQuoted = value.match(/^'([^']*)'(?:\s+#.*)?$/);
  if (doubleQuoted) {
    value = doubleQuoted[1].trim();
  } else if (singleQuoted) {
    value = singleQuoted[1].trim();
  } else {
    value = value.replace(/(?:^|\s+)#.*$/, '').trim();
  }
  return SKILL_FRONTMATTER_NAME_RE.test(value) ? value : null;
}

function collectMaterializedFiles(dirPath, baseDir = dirPath, out = []) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === '.skilltome-materialized.json' || entry.name === '.git') continue;
    if (entry.isSymbolicLink()) continue;
    const abs = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectMaterializedFiles(abs, baseDir, out);
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, abs).replace(/\\/g, '/');
      out.push({ path: rel, buffer: fs.readFileSync(abs) });
    }
  }
  return out;
}

function detectMcpbVersion(materializedDir, args = []) {
  for (const fileName of ['server.json', 'package.json']) {
    const filePath = path.join(materializedDir, fileName);
    if (!fs.existsSync(filePath)) continue;
    try {
      const stat = fs.lstatSync(filePath);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (typeof parsed?.version === 'string' && SEMVER_RE.test(parsed.version.trim())) {
        return parsed.version.trim();
      }
    } catch {
      // Ignore unparseable metadata files
    }
  }
  for (const arg of args) {
    const s = String(arg);
    const npmMatch = s.match(/@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/);
    if (npmMatch) return npmMatch[1];
    const pypiMatch = s.match(/==(\d+\.\d+(?:\.\d+)?(?:[A-Za-z0-9.+-]*)?)$/);
    if (pypiMatch) return pypiMatch[1];
  }
  return '0.1.0';
}

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MCPB_ROOT_EXTRA_RE = /^(?:LICENSE|LICENCE|COPYING|NOTICE)(?:\.(?:md|txt))?$|^README\.md$/i;

/**
 * Builds an MCPB v0.3 Desktop Extension manifest object for eligible local stdio MCP servers.
 * Returns `null` for non-MCP items, remote-mcp items, or servers without a local stdio command.
 */
export function buildMcpbManifest(item, materializedDir) {
  if (item?.type !== 'mcp') return null;
  if ((item.source?.kind ?? 'git') !== 'git') return null;
  if (!materializedDir || !fs.existsSync(materializedDir)) return null;

  const files = collectMaterializedFiles(materializedDir);
  const spec = extractMcpServerSpec(item, files);
  const cmd = spec?.serverConfig?.command;
  if (typeof cmd !== 'string' || !cmd.trim() || spec?.serverConfig?.url) {
    return null;
  }

  const normalizedCmd = path.posix.basename(cmd.trim()).toLowerCase();
  const serverType =
    normalizedCmd === 'npx' || normalizedCmd === 'node'
      ? 'node'
      : normalizedCmd === 'uvx' || normalizedCmd === 'uv'
        ? 'uv'
        : normalizedCmd === 'python' || normalizedCmd === 'python3'
          ? 'python'
          : 'binary';

  const args = Array.isArray(spec.serverConfig.args) ? [...spec.serverConfig.args] : [];
  const envObj = Object.create(null);
  if (spec.serverConfig.env && typeof spec.serverConfig.env === 'object') {
    for (const [k, v] of Object.entries(spec.serverConfig.env)) {
      if (UNSAFE_OBJECT_KEYS.has(k)) continue;
      envObj[k] = v;
    }
  }
  const userConfig = Object.create(null);
  for (const varName of spec.requiredEnv || []) {
    if (UNSAFE_OBJECT_KEYS.has(varName)) continue;
    userConfig[varName] = {
      type: 'string',
      title: varName,
      description: `Required environment variable for ${item.storefront.displayName}`,
      required: true,
      sensitive: true,
    };
    envObj[varName] = `\${user_config.${varName}}`;
  }

  const owner = String(item.source.repo).split('/')[0];
  return {
    manifest_version: '0.3',
    name: item.id,
    display_name: item.storefront.displayName,
    version: detectMcpbVersion(materializedDir, args),
    description: item.storefront.tagline,
    long_description: item.storefront.plainSummary || item.storefront.tagline,
    author: { name: owner, url: `https://github.com/${owner}` },
    repository: { type: 'git', url: `https://github.com/${item.source.repo}` },
    license: item.source.license,
    server: {
      type: serverType,
      entry_point: args.find((a) => !String(a).startsWith('-')) || cmd,
      mcp_config: {
        command: cmd,
        args,
        ...(Object.keys(envObj).length > 0 ? { env: { ...envObj } } : {}),
      },
    },
    ...(Object.keys(userConfig).length > 0 ? { user_config: { ...userConfig } } : {}),
  };
}

/**
 * Emits a `.mcpb` (`manifest_version: "0.3"`) archive for an eligible local stdio MCP server.
 * Bundles full non-symlink materialized files for local `node`/`python`/`binary` servers, and
 * `manifest.json` + license/notice/README variants for `npx`/`uvx` launcher packages.
 * Returns `{ mcpbPath, manifest }` or `null` if the item is not eligible.
 */
export function buildMcpbBundle(item, materializedDir, bundlesDir, { manifest: precomputedManifest = undefined } = {}) {
  if (typeof item?.id !== 'string' || !SLUG_RE.test(item.id)) {
    throw new Error(`Unsafe ability id for mcpb generation: "${String(item?.id)}"`);
  }
  const manifest =
    precomputedManifest !== undefined
      ? precomputedManifest
      : buildMcpbManifest(item, materializedDir);
  if (!manifest) return null;

  const absBundlesDir = path.resolve(bundlesDir);
  fs.mkdirSync(absBundlesDir, { recursive: true });
  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), `skilltome-mcpb-${item.id}-`));
  try {
    const cmdName = path.posix.basename(String(manifest.server?.mcp_config?.command || '')).toLowerCase();
    const isRemoteLauncher = cmdName === 'npx' || cmdName === 'uvx';
    if (isRemoteLauncher) {
      for (const entry of fs.readdirSync(materializedDir, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || !entry.isFile()) continue;
        if (!MCPB_ROOT_EXTRA_RE.test(entry.name)) continue;
        fs.copyFileSync(path.join(materializedDir, entry.name), path.join(stagingRoot, entry.name));
      }
    } else {
      copyDirNoSymlinks(materializedDir, stagingRoot);
    }
    fs.writeFileSync(
      path.join(stagingRoot, 'manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n',
      'utf8'
    );
    const mcpbPath = path.join(absBundlesDir, `${item.id}.mcpb`);
    fs.rmSync(mcpbPath, { force: true });
    execFileSync('zip', ['-r', '-q', '-X', '-y', mcpbPath, '.'], { cwd: stagingRoot });
    return { mcpbPath, manifest };
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
}

/**
 * Generates a calm, plain-English 2-step drop-in install guide included inside
 * every downloadable `.skill` / `.zip` everyday bundle.
 */
export function buildInstallReadme(item, { hasSkillMd = true } = {}) {
  const lines = [
    `${item.storefront.displayName} — Skilltome Verified Ability`,
    '='.repeat(item.storefront.displayName.length + 25),
    '',
    item.storefront.tagline,
    '',
    item.storefront.plainSummary || '',
    '',
  ];

  if (hasSkillMd) {
    lines.push(
      'How to use in Claude Desktop, Cowork, or Claude.ai:',
      '  1. Open Plugins -> Add -> Upload plugin and choose this .skill file.',
      '     If your sidebar says Customize instead, go to',
      '     Customize -> Skills -> + -> Create skill -> Upload a skill.',
      '  2. In Settings -> Capabilities, make sure "Code execution and file creation"',
      '     (or "Create and edit files") is on, then ask Claude to use it.',
      '  If Claude asks for a ZIP, rename .skill to .zip.',
      '',
      'How to use in ChatGPT or Gemini:',
      '  Open SKILL.md and paste its guidance into a Custom GPT or Gem.',
      ''
    );
  } else if (item.type === 'mcp') {
    lines.push(
      'How to connect this MCP server:',
      `  1. Open https://skilltome.xyz/ability/${item.id} for the setup details and .mcpb download (when available).`,
      "  2. Add the server to your AI app's MCP settings, then start a new chat.",
      ''
    );
  } else {
    lines.push(
      'How to use this archive:',
      '  1. Unzip this archive into your agent skills/plugins folder.',
      '  2. Open README.md for usage instructions.',
      ''
    );
  }

  const sourceLine = item.source.repo
    ? `https://github.com/${item.source.repo}${item.source.path ? `/tree/${item.source.commit}/${item.source.path}` : `/tree/${item.source.commit}`}`
    : item.source.remoteUrl;
  lines.push('Provenance & License:', `  Source:  ${sourceLine}`);
  if (item.source.commit) lines.push(`  Commit:  ${item.source.commit}`);
  if (item.source.license) lines.push(`  License: ${item.source.license}`);
  lines.push('');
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

export function buildEverydayBundles(item, materializedDir, bundlesDir, { mcpbManifest = undefined } = {}) {
  if (typeof item?.id !== 'string' || !SLUG_RE.test(item.id)) {
    throw new Error(`Unsafe ability id for bundle generation: "${String(item?.id)}"`);
  }
  const absBundlesDir = path.resolve(bundlesDir);
  fs.mkdirSync(absBundlesDir, { recursive: true });
  const rootSkill = detectRootSkillMd(materializedDir);
  const hasSkillMd = item.type !== 'mcp' && rootSkill.found;
  const archiveDirName = hasSkillMd
    ? parseSkillFrontmatterName(path.join(materializedDir, rootSkill.filename)) || item.id
    : item.id;
  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), `skilltome-bundle-${item.id}-`));
  const pkgDir = path.join(stagingRoot, archiveDirName);
  fs.mkdirSync(pkgDir, { recursive: true });

  try {
    // Copy materialized files safely without dereferencing symlinks
    copyDirNoSymlinks(materializedDir, pkgDir);

    if (hasSkillMd && rootSkill.filename && rootSkill.filename !== 'SKILL.md') {
      // Rename via a unique temp name so case-insensitive filesystems (macOS) update directory casing
      let tmpSkill = path.join(pkgDir, `.__skilltome-skill-${process.pid}-${Date.now()}.tmp`);
      while (fs.existsSync(tmpSkill)) {
        tmpSkill = `${tmpSkill}-x`;
      }
      fs.renameSync(path.join(pkgDir, rootSkill.filename), tmpSkill);
      fs.renameSync(tmpSkill, path.join(pkgDir, 'SKILL.md'));
    }

    fs.writeFileSync(
      path.join(pkgDir, 'README-INSTALL.txt'),
      buildInstallReadme(item, { hasSkillMd }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(pkgDir, 'skilltome-manifest.json'),
      JSON.stringify(item, null, 2) + '\n',
      'utf8'
    );

    const zipPath = path.join(absBundlesDir, `${item.id}.zip`);
    const skillPath = path.join(absBundlesDir, `${item.id}.skill`);
    const mcpbPath = path.join(absBundlesDir, `${item.id}.mcpb`);
    fs.rmSync(zipPath, { force: true });
    fs.rmSync(skillPath, { force: true });
    fs.rmSync(mcpbPath, { force: true });

    // Emit strictly one archive per ability: .skill iff SKILL.md present (non-MCP), else .zip
    const bundlePath = hasSkillMd ? skillPath : zipPath;
    execFileSync('zip', ['-r', '-q', '-X', '-y', bundlePath, `./${archiveDirName}`], { cwd: stagingRoot });

    const mcpbRes =
      item.type === 'mcp'
        ? buildMcpbBundle(item, materializedDir, absBundlesDir, { manifest: mcpbManifest })
        : null;

    return {
      bundlePath,
      skillPath: hasSkillMd ? skillPath : null,
      zipPath: hasSkillMd ? null : zipPath,
      mcpbPath: mcpbRes?.mcpbPath ?? null,
      hasSkillMd,
    };
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
}

/**
 * Selects a representative sample item for `/trust` using the exact priority order:
 * first item with observations + code snippet, else first with observations, else first item.
 */
function pickSampleSecurityItem(catalogItems, reportsMap) {
  const list = Array.isArray(catalogItems) ? catalogItems : [];
  return (
    list.find(
      (i) =>
        (reportsMap[i.id]?.observationCount ?? 0) > 0 &&
        (reportsMap[i.id]?.observations?.[0]?.snippet?.length ?? 0) > 0
    ) ??
    list.find((i) => (reportsMap[i.id]?.observationCount ?? 0) > 0) ??
    list[0] ??
    null
  );
}

/**
 * Builds the compact `security-summary.json` aggregate payload (plus one representative
 * sample report for `/trust`) from a compiled `securityReports` object and ordered catalog items.
 */
export function buildSecuritySummary(securityReportsData, catalogItems = []) {
  const reports =
    securityReportsData?.reports && typeof securityReportsData.reports === 'object'
      ? securityReportsData.reports
      : {};
  const orderedIds =
    Array.isArray(catalogItems) && catalogItems.length > 0
      ? catalogItems.map((i) => i.id).filter((id) => Boolean(reports[id]))
      : Object.keys(reports);
  const allReports = orderedIds.map((id) => reports[id]);

  let cleanCount = 0;
  let observedCount = 0;
  let maxRisk = 0;
  let criticalOverallCount = 0;
  let highOverallCount = 0;
  let highObsCount = 0;
  let abilitiesWithHighObs = 0;
  let derivedVersion =
    typeof securityReportsData?.scannerVersion === 'string'
      ? securityReportsData.scannerVersion
      : '';
  const catTotals = new Map();

  for (const rep of allReports) {
    if (!derivedVersion && rep?.scannerVersion) derivedVersion = rep.scannerVersion;
    if (rep.riskScore === 0 && rep.observationCount === 0) cleanCount += 1;
    else observedCount += 1;
    if (rep.riskScore > maxRisk) maxRisk = rep.riskScore;
    const overallSev = String(rep?.severity ?? '').toUpperCase();
    if (overallSev === 'CRITICAL') criticalOverallCount += 1;
    if (overallSev === 'HIGH') highOverallCount += 1;
    const obsList = Array.isArray(rep?.observations) ? rep.observations : [];
    const itemHighObs = obsList.filter((o) => String(o?.severity ?? '').toLowerCase() === 'high').length;
    highObsCount += itemHighObs;
    if (itemHighObs > 0) abilitiesWithHighObs += 1;
    for (const c of rep?.categories || []) {
      catTotals.set(c.name, (catTotals.get(c.name) ?? 0) + c.count);
    }
  }

  const categoryTotals = Array.from(catTotals.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const sampleItems =
    Array.isArray(catalogItems) && catalogItems.length > 0
      ? catalogItems
      : orderedIds.map((id) => ({ id }));
  const sampleItem = pickSampleSecurityItem(sampleItems, reports);
  const sampleId = sampleItem?.id ?? null;
  const sampleReport = sampleId ? reports[sampleId] ?? null : null;

  return {
    generatedAt: securityReportsData?.generatedAt ?? new Date().toISOString(),
    scannerVersion: derivedVersion || '2.12.0',
    totalScanned: orderedIds.length,
    cleanCount,
    observedCount,
    maxRisk,
    criticalOverallCount,
    highOverallCount,
    highObsCount,
    abilitiesWithHighObs,
    categoryTotals,
    sampleId,
    sampleReport,
  };
}

/**
 * Writes minified `security-summary.json` and per-item `<reportsDir>/<id>.json` files,
 * pruning any orphaned `.json` files left behind by removed or withheld abilities.
 */
export function writeSplitSecurityReports(
  securityReportsData,
  { summaryOutPath = null, reportsDir = null, catalogItems = [] } = {}
) {
  const reports =
    securityReportsData?.reports && typeof securityReportsData.reports === 'object'
      ? securityReportsData.reports
      : {};
  const summary = buildSecuritySummary(securityReportsData, catalogItems);

  if (summaryOutPath) {
    fs.mkdirSync(path.dirname(summaryOutPath), { recursive: true });
    fs.writeFileSync(summaryOutPath, JSON.stringify(summary) + '\n', 'utf8');
  }

  const writtenFiles = [];
  if (reportsDir) {
    fs.mkdirSync(reportsDir, { recursive: true });
    const expectedFiles = new Set();
    const ids = Object.keys(reports).sort((a, b) => a.localeCompare(b));
    for (const id of ids) {
      if (!SLUG_RE.test(id)) {
        throw new Error(`Unsafe ability id for split security report: "${String(id)}"`);
      }
      const fileName = `${id}.json`;
      fs.writeFileSync(path.join(reportsDir, fileName), JSON.stringify(reports[id]) + '\n', 'utf8');
      expectedFiles.add(fileName);
      writtenFiles.push(fileName);
    }
    for (const entry of fs.readdirSync(reportsDir, { withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      if (!entry.name.endsWith('.json')) continue;
      if (!expectedFiles.has(entry.name)) {
        fs.rmSync(path.join(reportsDir, entry.name), { force: true });
      }
    }
  }

  return { summary, writtenFiles };
}

/**
 * Shared finalization pipeline used by both single-pass `compileCatalog()` and
 * sharded `mergeCatalogShards()` to guarantee byte-equivalent output.
 */
export function finalizeCompiledCatalog({
  published,
  securityReportsMap,
  shortDocsMap = null,
  expectedBundleFiles = null,
  catalogOutPath = null,
  securityReportsOutPath = null,
  securityReportsDir = null,
  securitySummaryOutPath = null,
  bundlesDir = null,
  shortDocsDir = null,
  generatedAt = new Date().toISOString(),
  totalCount = published.length,
  withheld = [],
  rejected = [],
  onBeforeWrite = null,
}) {
  // Validate final published requires graph so no dangling/cyclic dependencies enter catalog.json
  const graphCheck = validateRequiresGraph(published);
  if (!graphCheck.valid) {
    throw new Error(`Compiled catalog source.requires invalid:\n- ${graphCheck.errors.join('\n- ')}`);
  }

  // Deterministic sort: featured first, then craftScore desc, then displayName asc
  const orderedPublished = [...published].sort((a, b) => {
    if (a.audit.tier !== b.audit.tier) return a.audit.tier === 'featured' ? -1 : 1;
    if (b.audit.craftScore !== a.audit.craftScore) return b.audit.craftScore - a.audit.craftScore;
    return a.storefront.displayName.localeCompare(b.storefront.displayName);
  });

  const catalog = {
    version: '1.0',
    generatedAt,
    items: orderedPublished,
  };

  const validation = validateCatalogIndex(catalog);
  if (!validation.valid) {
    throw new Error(`Compiled catalog failed schema validation:\n- ${validation.errors.join('\n- ')}`);
  }

  let bundleSet = expectedBundleFiles;
  if (typeof onBeforeWrite === 'function') {
    const res = onBeforeWrite(orderedPublished);
    if (res?.expectedBundleFiles) bundleSet = res.expectedBundleFiles;
  }

  // Write short docs and prune orphaned short docs
  if (shortDocsDir) {
    const expectedShortDocs = new Set();
    if (shortDocsMap instanceof Map) {
      const sortedShortIds = Array.from(shortDocsMap.keys()).sort((a, b) => a.localeCompare(b));
      for (const id of sortedShortIds) {
        if (!SLUG_RE.test(id)) {
          throw new Error(`Unsafe ability id for short doc: "${String(id)}"`);
        }
        const content = shortDocsMap.get(id);
        if (typeof content !== 'string') continue;
        fs.mkdirSync(shortDocsDir, { recursive: true });
        const docName = `${id}.md`;
        fs.writeFileSync(path.join(shortDocsDir, docName), content, 'utf8');
        expectedShortDocs.add(docName);
      }
    }
    if (fs.existsSync(shortDocsDir)) {
      for (const entry of fs.readdirSync(shortDocsDir, { withFileTypes: true })) {
        if (entry.isDirectory()) continue;
        if (!entry.name.endsWith('.md')) continue;
        if (!expectedShortDocs.has(entry.name)) {
          fs.rmSync(path.join(shortDocsDir, entry.name), { force: true });
        }
      }
    }
  }

  // Prune orphaned bundles left behind by removed/withheld abilities or changed archive types
  if (bundlesDir && bundleSet instanceof Set && fs.existsSync(bundlesDir)) {
    for (const entry of fs.readdirSync(bundlesDir, { withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      if (!/\.(skill|zip|mcpb)$/i.test(entry.name)) continue;
      if (!bundleSet.has(entry.name)) {
        fs.rmSync(path.join(bundlesDir, entry.name), { force: true });
      }
    }
  }

  if (catalogOutPath) {
    fs.mkdirSync(path.dirname(catalogOutPath), { recursive: true });
    fs.writeFileSync(catalogOutPath, JSON.stringify(catalog) + '\n', 'utf8');
  }

  let securityReportsSummary = null;
  if (securityReportsOutPath || securityReportsDir || securitySummaryOutPath) {
    const orderedReports = {};
    const catTotals = new Map();
    let cleanCount = 0;
    let observedCount = 0;
    let maxRisk = 0;
    let derivedVersion = '';
    for (const item of orderedPublished) {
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
    if (securityReportsOutPath) {
      fs.mkdirSync(path.dirname(securityReportsOutPath), { recursive: true });
      fs.writeFileSync(
        securityReportsOutPath,
        JSON.stringify(securityReportsSummary) + '\n',
        'utf8'
      );
    }
    if (securityReportsDir || securitySummaryOutPath) {
      writeSplitSecurityReports(securityReportsSummary, {
        summaryOutPath: securitySummaryOutPath,
        reportsDir: securityReportsDir,
        catalogItems: orderedPublished,
      });
    }
  }

  return {
    catalog,
    securityReports: securityReportsSummary,
    counts: {
      total: totalCount,
      published: orderedPublished.length,
      withheld: withheld.length,
      rejected: rejected.length,
    },
    withheld,
    rejected,
  };
}

/**
 * Compiles all registry pointer manifests through `@skilltome/inspector`, validates
 * the resulting Catalog API v1 payload, and optionally builds everyday bundles.
 */
export async function compileCatalog({
  registryDir,
  catalogOutPath,
  securityReportsOutPath = null,
  securityReportsDir = null,
  securitySummaryOutPath = null,
  bundlesDir = null,
  shortDocsDir = null,
  publicBaseUrl = DEFAULT_PUBLIC_BASE_URL,
  cacheRoot,
  inspectionCachePath,
  offline = false,
  writeAudits = false,
  judge = defaultDeterministicJudge,
  preferExternalCli = true,
  requireExternalCli = false,
  verifyMcpRegistry = false,
  rubricVersion = undefined,
  reuseCommittedAudit = false,
  generatedAt = new Date().toISOString(),
}) {
  const entries = loadRegistryManifests(registryDir);
  const allManifests = entries.map((e) => e.manifest);
  const cache = new InspectionCache(inspectionCachePath);

  const published = [];
  const pendingWrites = [];
  const securityReportsMap = {};
  const shortDocsMap = new Map();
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
        const rootSkill = isMarketplaceListing ? { found: false, filename: null } : detectRootSkillMd(dirPath);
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
        published.push(compiled);
        const isMetadataOnly =
          compiled.source?.kind === 'marketplace-listing' ||
          compiled.source?.kind === 'remote-mcp';
        if (!isMetadataOnly && result.securityReport) {
          securityReportsMap[compiled.id] = {
            ...result.securityReport,
            ...(compiled.type === 'mcp' ? { mcpRuntimeExternal: true } : {}),
          };
        }
        pendingWrites.push({ filePath, compiled, dirPath, mcpbManifest });
      } else if (result.decision === 'withhold') {
        withheld.push({ id: manifest.id, reason: result.reason, feedback: result.feedback });
      } else {
        rejected.push({ id: manifest.id, reason: result.reason, blockers: result.blockers });
      }
    } catch (err) {
      rejected.push({ id: manifest.id, reason: err.message, blockers: [err.message] });
    }
  }

  return finalizeCompiledCatalog({
    published,
    securityReportsMap,
    shortDocsMap,
    catalogOutPath,
    securityReportsOutPath,
    securityReportsDir,
    securitySummaryOutPath,
    bundlesDir,
    shortDocsDir,
    generatedAt,
    totalCount: entries.length,
    withheld,
    rejected,
    onBeforeWrite: () => {
      const expectedBundleFiles = new Set();
      for (const { filePath, compiled, dirPath, mcpbManifest } of pendingWrites) {
        if (writeAudits) {
          fs.writeFileSync(filePath, JSON.stringify(compiled, null, 2) + '\n', 'utf8');
        }
        if (bundlesDir && compiled.source?.kind !== 'marketplace-listing') {
          const built = buildEverydayBundles(compiled, dirPath, bundlesDir, { mcpbManifest });
          expectedBundleFiles.add(path.basename(built.bundlePath));
          if (built.mcpbPath) {
            expectedBundleFiles.add(path.basename(built.mcpbPath));
          }
        }
        const shortDoc = shortDocsDir ? readShortDoc(compiled, dirPath) : null;
        if (shortDoc !== null) shortDocsMap.set(compiled.id, shortDoc);
      }
      return { expectedBundleFiles };
    },
  });
}
