import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  isAllowedLicense,
  isBlockedProprietarySource,
  validateCatalogIndex,
  validateManifest,
} from '@skilltome/schema';
import {
  buildEverydayBundles,
  buildInstallReadme,
  buildMcpbBundle,
  compileCatalog,
  compileCatalogShard,
  loadRegistryManifests,
  mergeCatalogShards,
  parseSkillFrontmatterName,
  writeSplitSecurityReports,
} from '../src/index.js';
import { selectManifestBlobs } from '../src/fetch-upstream.js';
import { detectChangedRegistryFiles, inspectManifestFiles } from '../src/pr-inspect.js';
import {
  INGEST_COMMENT_MARKER,
  extractManifestFromIssueBody,
  formatIssueIngestComment,
  formatSubmissionPrBody,
  ingestManifestObject,
} from '../src/ingest-issue.js';
import {
  OUTDATED_MARKER,
  checkUpstreamDrift,
  formatOutdatedMarkdown,
} from '../src/check-outdated.js';
import {
  DEFAULT_DAILY_STAGE2_CALL_CAP,
  SpendCapExceededError,
  SpendCircuitBreaker,
} from '@skilltome/inspector';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '../../..');
const registryDir = path.join(appRoot, 'registry');
const catalogPath = path.join(appRoot, 'apps/web/src/data/catalog.json');

describe('@skilltome/catalog curated seed & compiler', () => {
  it('stores >=115 valid SHA-pinned pointer manifests in registry/ with zero proprietary licenses', () => {
    const entries = loadRegistryManifests(registryDir);
    assert.ok(
      entries.length >= 115,
      `Expected >=115 curated pointer manifests in registry/, found ${entries.length}`
    );

    const seen = new Set();
    for (const { filePath, manifest } of entries) {
      const check = validateManifest(manifest);
      assert.equal(check.valid, true, `${filePath} invalid: ${check.errors.join('; ')}`);
      const isPointerOnly =
        manifest.source?.kind === 'marketplace-listing' ||
        manifest.source?.kind === 'remote-mcp';
      if (!isPointerOnly || manifest.source?.license !== undefined) {
        assert.equal(
          isAllowedLicense(manifest.source.license),
          true,
          `${manifest.id} has disallowed license ${manifest.source.license}`
        );
      }
      if (!isPointerOnly || manifest.source?.repo !== undefined) {
        assert.equal(
          isBlockedProprietarySource(manifest.source.repo, manifest.source.path),
          false,
          `${manifest.id} points to a blocked proprietary source`
        );
      }
      assert.equal(seen.has(manifest.id), false, `Duplicate registry id: ${manifest.id}`);
      seen.add(manifest.id);
    }
  });

  it('compiles a valid Catalog API v1 index with >=115 verified abilities across all 5 types, >=12 categories, and canonical harnessCompat (zero legacy grokbot)', () => {
    const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    const check = validateCatalogIndex(catalog);
    assert.equal(check.valid, true, `Catalog API v1 invalid: ${check.errors.join('; ')}`);
    assert.ok(
      catalog.items.length >= 115,
      `Expected >=115 published items in catalog.json, found ${catalog.items.length}`
    );

    const types = new Set(catalog.items.map((i) => i.type));
    for (const expected of ['skill', 'plugin', 'mcp', 'agent', 'team']) {
      assert.ok(types.has(expected), `Expected at least one compiled "${expected}" ability`);
    }

    const teams = catalog.items.filter((i) => i.type === 'team' && i.storefront.experimental === true);
    assert.ok(teams.length >= 6, `Expected >=6 experimental team abilities, found ${teams.length}`);

    const categories = new Set(catalog.items.map((i) => i.storefront.category));
    assert.ok(
      categories.size >= 12,
      `Expected rich multi-domain categories (>=12), found ${categories.size}: ${Array.from(categories).join(', ')}`
    );
    for (const expected of [
      'product',
      'video-film',
      'audio-voice',
      '3d-printing',
      'everyday',
      'design',
      'engineering',
      'research',
      'writing',
      'security',
      'agent-teams',
    ]) {
      assert.ok(categories.has(expected), `Expected at least one compiled "${expected}" category ability`);
    }
    const taggedCount = catalog.items.filter((i) => Array.isArray(i.storefront.tags) && i.storefront.tags.length >= 2).length;
    assert.equal(taggedCount, catalog.items.length, 'Expected every compiled ability to have searchable tags[]');
    const grokBotCount = catalog.items.filter((i) => typeof i.audit.harnessCompat?.['grok-bot'] === 'string').length;
    const grokBuildCount = catalog.items.filter((i) => typeof i.audit.harnessCompat?.['grok-build'] === 'string').length;
    const legacyGrokbotCount = catalog.items.filter((i) => Object.hasOwn(i.audit.harnessCompat || {}, 'grokbot')).length;
    assert.equal(grokBotCount, catalog.items.length, 'Expected every compiled ability to include grok-bot compatibility');
    assert.equal(grokBuildCount, catalog.items.length, 'Expected every compiled ability to include grok-build compatibility');
    assert.equal(legacyGrokbotCount, 0, 'Expected zero retired legacy grokbot keys');
  });

  it('builds downloadable .skill and .zip everyday bundles preserving LICENSE and README-INSTALL.txt', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-bundle-test-'));
    try {
      const matDir = path.join(tmp, 'src');
      const outDir = path.join(tmp, 'bundles');
      fs.mkdirSync(matDir, { recursive: true });
      fs.writeFileSync(path.join(matDir, 'SKILL.md'), '---\nname: sample\n---\n# Sample Skill\n', 'utf8');
      fs.writeFileSync(path.join(matDir, 'LICENSE'), 'MIT License\n', 'utf8');

      const sampleItem = {
        id: 'sample-ability',
        type: 'skill',
        source: {
          repo: 'example/sample',
          path: 'skills/sample',
          commit: 'a'.repeat(40),
          license: 'MIT',
        },
        storefront: {
          displayName: 'Sample Ability',
          category: 'work',
          tagline: 'A clean test ability for bundle verification.',
          plainSummary: 'Verifies that everyday .skill and .zip bundles preserve upstream licenses and install guides.',
          highlights: ['Clean install', 'Preserves license'],
          artifactSeed: 'layered-glass-planes',
        },
      };

      const { bundlePath, zipPath, skillPath, hasSkillMd } = buildEverydayBundles(sampleItem, matDir, outDir);
      assert.equal(hasSkillMd, true);
      assert.equal(bundlePath, skillPath);
      assert.equal(zipPath, null);
      assert.equal(fs.existsSync(skillPath), true);
      assert.equal(fs.existsSync(path.join(outDir, 'sample-ability.zip')), false);

      const listing = execFileSync('unzip', ['-l', skillPath], { encoding: 'utf8' });
      assert.match(listing, /sample\/SKILL\.md/);
      assert.match(listing, /sample\/LICENSE/);
      assert.match(listing, /sample\/README-INSTALL\.txt/);
      assert.match(listing, /sample\/skilltome-manifest\.json/);

      // The readme gives in-app steps and never a terminal command, for every kind of download
      const readme = execFileSync('unzip', ['-p', skillPath, 'sample/README-INSTALL.txt'], { encoding: 'utf8' });
      assert.match(readme, /Upload plugin/);
      for (const text of [
        readme,
        buildInstallReadme({ ...sampleItem, type: 'mcp' }, { hasSkillMd: false }),
        buildInstallReadme({ ...sampleItem, type: 'agent' }, { hasSkillMd: false }),
      ]) {
        assert.doesNotMatch(text, /\bnpx\b/);
      }

      // Without SKILL.md, emit ONLY .zip (zero broken .skill downloads)
      const noSkillDir = path.join(tmp, 'no-skill-src');
      fs.mkdirSync(noSkillDir, { recursive: true });
      fs.writeFileSync(path.join(noSkillDir, 'README.md'), '# Helper Only\n', 'utf8');
      fs.writeFileSync(path.join(noSkillDir, 'LICENSE'), 'MIT License\n', 'utf8');
      const noSkillItem = { ...sampleItem, id: 'helper-only-plugin', type: 'plugin' };
      const noSkillBuilt = buildEverydayBundles(noSkillItem, noSkillDir, outDir);
      assert.equal(noSkillBuilt.hasSkillMd, false);
      assert.equal(noSkillBuilt.skillPath, null);
      assert.equal(fs.existsSync(noSkillBuilt.zipPath), true);
      assert.equal(fs.existsSync(path.join(outDir, 'helper-only-plugin.skill')), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('loads and compiles registry/teams/*.json manifests as experimental Agent Teams', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-teams-test-'));
    try {
      const teamsDir = path.join(tmp, 'registry/teams');
      const matDir = path.join(tmp, 'mat/launch-squad');
      fs.mkdirSync(teamsDir, { recursive: true });
      fs.mkdirSync(matDir, { recursive: true });

      fs.writeFileSync(
        path.join(matDir, 'SKILL.md'),
        `---
name: launch-squad
description: Coordinates product, design, and engineering agents for focused launches.
---

# Launch Squad

## Workflow
1. Product agent writes acceptance criteria and scope guardrails.
2. Design agent builds accessible OKLCH tokens and responsive states.
3. Engineering agent implements code, tests, and rollback notes.
4. Review agent runs a fresh independent verification pass before shipping.

## Roles & Handoffs
- Keep every role artifact committed under docs/ so teammates share one source of truth.
- Never deploy or enable recurring spend without explicit human approval.
- Verify light and dark modes across desktop and mobile viewports.

## Checklist
- [ ] Acceptance criteria verified
- [ ] Independent review passed
- [ ] Rollback command documented

\`\`\`json
{ "squad": "launch-squad", "roles": ["product", "design", "engineering", "review"] }
\`\`\`
`,
        'utf8'
      );
      fs.writeFileSync(path.join(matDir, 'LICENSE'), 'MIT License\n', 'utf8');

      const teamManifest = {
        id: 'launch-squad',
        type: 'team',
        source: {
          repo: 'sidart10/skilltome-originals',
          path: 'teams/launch-squad',
          commit: 'b'.repeat(40),
          license: 'MIT',
        },
        storefront: {
          displayName: 'Launch Squad',
          category: 'agent-teams',
          tags: ['launch-team', 'multi-agent', 'release-qa'],
          experimental: true,
          tagline: 'Coordinates product, design, engineering, and review agents.',
          highlights: ['Four specialist roles', 'Clear handoffs', 'Review gate built in'],
          artifactSeed: 'concentric-halo-disc',
        },
      };
      const manifestPath = path.join(teamsDir, 'launch-squad.json');
      fs.writeFileSync(manifestPath, JSON.stringify(teamManifest, null, 2) + '\n', 'utf8');

      const loaded = loadRegistryManifests(path.join(tmp, 'registry'));
      assert.equal(loaded.length, 1);
      assert.equal(loaded[0].manifest.type, 'team');

      // Seed offline cache location expected by materializeManifest
      const pathHash = crypto.createHash('sha256').update('teams/launch-squad').digest('hex').slice(0, 8);
      const repoCacheDir = path.join(
        tmp,
        `cache/sidart10__skilltome-originals/${'b'.repeat(40)}/teams_launch-squad_${pathHash}_std`
      );
      fs.mkdirSync(repoCacheDir, { recursive: true });
      fs.cpSync(matDir, repoCacheDir, { recursive: true });
      fs.writeFileSync(
        path.join(repoCacheDir, '.skilltome-materialized.json'),
        JSON.stringify({ commit: 'b'.repeat(40), path: 'teams/launch-squad' }),
        'utf8'
      );

      const compiled = await compileCatalog({
        registryDir: path.join(tmp, 'registry'),
        catalogOutPath: path.join(tmp, 'out/catalog.json'),
        bundlesDir: path.join(tmp, 'out/bundles'),
        cacheRoot: path.join(tmp, 'cache'),
        inspectionCachePath: path.join(tmp, 'out/cache.json'),
        offline: true,
        preferExternalCli: false,
      });

      assert.equal(compiled.counts.published, 1, JSON.stringify(compiled.rejected));
      assert.equal(compiled.catalog.items[0].type, 'team');
      assert.equal(compiled.catalog.items[0].storefront.experimental, true);
      assert.equal(fs.existsSync(path.join(tmp, 'out/bundles/launch-squad.skill')), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('pr-inspect passes clean manifests, fails withheld/rejected ones, and formats PR markdown', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-pr-inspect-'));
    try {
      const cleanDir = path.join(tmp, 'clean');
      const slopDir = path.join(tmp, 'slop');
      fs.mkdirSync(cleanDir, { recursive: true });
      fs.mkdirSync(slopDir, { recursive: true });

      fs.writeFileSync(
        path.join(cleanDir, 'SKILL.md'),
        `---
name: clean-helper
description: Structured helper for clean workflows.
---

# Clean Helper

## Steps
1. Read the source files carefully before editing anything.
2. Make minimal, verified changes aligned with repository conventions.
3. Run tests and inspect edge cases across light and dark modes.
4. Confirm zero raw color literals and clean accessibility labels.
5. Check desktop and mobile widths for zero horizontal overflow.

## Verification
- [ ] Tests pass locally
- [ ] No unused code added
- [ ] Documentation matches behavior

\`\`\`js
export function ok() { return true; }
\`\`\`
`,
        'utf8'
      );
      fs.writeFileSync(path.join(cleanDir, 'LICENSE'), 'MIT License\n', 'utf8');
      fs.writeFileSync(
        path.join(slopDir, 'SKILL.md'),
        'Act as an expert. You are a helpful assistant. Always do your best and write clean, maintainable code.',
        'utf8'
      );
      fs.writeFileSync(path.join(slopDir, 'LICENSE'), 'MIT License\n', 'utf8');

      const cleanPath = path.join(tmp, 'registry/skills/clean-helper.json');
      const slopPath = path.join(tmp, 'registry/skills/slop-helper.json');
      const badJsonPath = path.join(tmp, 'registry/skills/broken.json');
      fs.mkdirSync(path.dirname(cleanPath), { recursive: true });

      fs.writeFileSync(
        cleanPath,
        JSON.stringify({
          id: 'clean-helper',
          type: 'skill',
          source: { repo: 'example/clean', path: 'skills/clean', commit: 'c'.repeat(40), license: 'MIT' },
          storefront: {
            displayName: 'Clean Helper',
            category: 'engineering',
            tagline: 'Structured checklist helper for reliable everyday edits.',
            highlights: ['Clear steps', 'Checklist included'],
            artifactSeed: 'layered-glass-planes',
          },
        }),
        'utf8'
      );
      fs.writeFileSync(
        slopPath,
        JSON.stringify({
          id: 'slop-helper',
          type: 'skill',
          source: { repo: 'example/slop', path: 'skills/slop', commit: 'd'.repeat(40), license: 'MIT' },
          storefront: {
            displayName: 'Slop Helper',
            category: 'work',
            tagline: 'Generic assistant prompt that should be withheld.',
            highlights: ['Generic tip', 'No structure'],
            artifactSeed: 'frosted-orb-ring',
          },
        }),
        'utf8'
      );
      fs.writeFileSync(badJsonPath, '{not valid json', 'utf8');

      const report = await inspectManifestFiles({
        filePaths: [cleanPath, slopPath, badJsonPath],
        appRoot: tmp,
        inspectionCachePath: path.join(tmp, 'inspect-cache.json'),
        preferExternalCli: false,
        useLlm: false,
        materialize: async (manifest) => ({
          dirPath: manifest.id === 'clean-helper' ? cleanDir : slopDir,
        }),
      });

      assert.equal(report.passed, false);
      assert.equal(report.stage2Mode, 'deterministic');
      assert.equal(report.results.find((r) => r.id === 'clean-helper')?.decision, 'publish');
      assert.equal(report.results.find((r) => r.id === 'slop-helper')?.decision, 'withhold');
      assert.equal(report.results.find((r) => r.id === 'broken')?.decision, 'reject');
      assert.ok(report.markdown.includes('<!-- skilltome-inspect-report:v1 -->'));
      assert.ok(report.markdown.includes('clean-helper'));
      assert.ok(report.markdown.includes('slop-helper'));
      assert.ok(report.markdown.includes('broken'));
      assert.ok(report.markdown.includes('Stage 2: **deterministic**'));

      // Traversal manifest must be rejected BEFORE calling materialize()
      const traversalPath = path.join(tmp, 'registry/skills/evil-traversal.json');
      fs.writeFileSync(
        traversalPath,
        JSON.stringify({
          id: 'evil-traversal',
          type: 'skill',
          source: { repo: 'example/evil', path: '..', commit: 'e'.repeat(40), license: 'MIT' },
          storefront: {
            displayName: 'Evil Traversal',
            category: 'work',
            tagline: 'Attempts cache dir wipe via dot-dot path.',
            highlights: ['Traversal', 'Blocked'],
            artifactSeed: 'frosted-orb-ring',
          },
        }),
        'utf8'
      );
      let materializeCalled = false;
      const travReport = await inspectManifestFiles({
        filePaths: [traversalPath],
        appRoot: tmp,
        inspectionCachePath: path.join(tmp, 'inspect-cache.json'),
        preferExternalCli: false,
        useLlm: false,
        materialize: async () => {
          materializeCalled = true;
          return { dirPath: cleanDir };
        },
      });
      assert.equal(materializeCalled, false);
      assert.equal(travReport.passed, false);
      assert.equal(travReport.results[0].decision, 'reject');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('detectChangedRegistryFiles catches renamed manifests without skipping them', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-git-diff-'));
    try {
      const run = (args) => execFileSync('git', args, { cwd: tmp, encoding: 'utf8' });
      run(['init', '-b', 'main']);
      run(['config', 'user.email', 'test@example.com']);
      run(['config', 'user.name', 'Test']);
      run(['config', 'commit.gpgsign', 'false']);
      fs.mkdirSync(path.join(tmp, 'registry/skills'), { recursive: true });
      const orig = path.join(tmp, 'registry/skills/good.json');
      fs.writeFileSync(orig, JSON.stringify({ id: 'good', commit: 'a'.repeat(40), pad: 'x'.repeat(200) }), 'utf8');
      run(['add', '.']);
      run(['commit', '-m', 'init']);
      run(['checkout', '-b', 'pr']);
      const renamed = path.join(tmp, 'registry/skills/good-v2.json');
      fs.renameSync(orig, renamed);
      fs.writeFileSync(renamed, JSON.stringify({ id: 'good', commit: 'b'.repeat(40), pad: 'x'.repeat(200) }), 'utf8');
      run(['add', '-A']);
      run(['commit', '-m', 'rename and swap commit']);

      const changed = detectChangedRegistryFiles({ baseRef: 'main', cwd: tmp });
      assert.deepEqual(changed, ['registry/skills/good-v2.json']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('extractManifestFromIssueBody extracts JSON manifest blocks and rejects empty/malformed issues', () => {
    const body = '## Submission\n\n```json\n{\n  "id": "demo-skill",\n  "type": "skill"\n}\n```\n';
    assert.deepEqual(extractManifestFromIssueBody(body), { id: 'demo-skill', type: 'skill' });
    assert.throws(() => extractManifestFromIssueBody(''), /empty/i);
    assert.throws(() => extractManifestFromIssueBody('no code fence here'), /no fenced/i);
    assert.throws(() => extractManifestFromIssueBody('```json\n["array"]\n```'), /object/i);
  });

  it('ingestManifestObject rejects duplicate existing IDs before materializing', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-ingest-dup-'));
    try {
      const regDir = path.join(tmp, 'registry/skills');
      fs.mkdirSync(regDir, { recursive: true });
      fs.writeFileSync(
        path.join(regDir, 'demo-skill.json'),
        JSON.stringify({
          id: 'demo-skill',
          type: 'skill',
          source: { repo: 'orig/repo', path: 'skills/demo', commit: 'a'.repeat(40), license: 'MIT' },
          storefront: {
            displayName: 'Demo Skill',
            category: 'work',
            tagline: 'Original curated skill that must not be hijacked.',
            highlights: ['Original', 'Pinned'],
            artifactSeed: 'layered-glass-planes',
          },
        }),
        'utf8'
      );

      let matCalled = false;
      const res = await ingestManifestObject({
        appRoot: tmp,
        useLlm: false,
        manifest: {
          id: 'demo-skill',
          type: 'plugin',
          source: { repo: 'attacker/repo', path: 'plugins/evil', commit: 'b'.repeat(40), license: 'MIT' },
          storefront: {
            displayName: 'Demo Skill Hijack',
            category: 'work',
            tagline: 'Attempts to overwrite or duplicate existing id.',
            highlights: ['Duplicate', 'Blocked'],
            artifactSeed: 'frosted-orb-ring',
          },
        },
        materialize: async () => {
          matCalled = true;
          return { dirPath: tmp };
        },
      });
      assert.equal(matCalled, false);
      assert.equal(res.ok, false);
      assert.equal(res.decision, 'reject');
      assert.match(res.reason, /already exists/i);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ingestManifestObject resolves pending all-zero commit SHA via resolveHeadCommit (H6)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-ingest-sha-'));
    try {
      const matDir = path.join(tmp, 'mat');
      fs.mkdirSync(matDir, { recursive: true });
      fs.writeFileSync(
        path.join(matDir, 'SKILL.md'),
        `---\nname: resolved-skill\ndescription: Structured helper that validates API payloads clearly.\n---\n\n# Resolved Skill\n\n## Workflow\n1. Read the schema rules before writing code.\n2. Check required fields, types, and edge cases.\n3. Verify all boundary values with focused tests.\n4. Document any breaking changes clearly.\n\n## Checklist\n- [ ] Schema checked\n- [ ] Boundary tests pass\n\n\`\`\`json\n{ "ok": true }\n\`\`\`\n`,
        'utf8'
      );
      fs.writeFileSync(path.join(matDir, 'LICENSE'), 'MIT License\n', 'utf8');

      const resolvedSha = 'c'.repeat(40);
      let materializedCommit = null;
      const res = await ingestManifestObject({
        appRoot: tmp,
        preferExternalCli: false,
        useLlm: false,
        resolveHeadCommit: async () => resolvedSha,
        materialize: async (m) => {
          materializedCommit = m.source.commit;
          return { dirPath: matDir };
        },
        manifest: {
          id: 'resolved-skill',
          type: 'skill',
          source: {
            repo: 'example/resolved',
            path: 'skills/resolved',
            commit: '0'.repeat(40),
            license: 'MIT',
          },
          storefront: {
            displayName: 'Resolved Skill',
            category: 'engineering',
            tagline: 'Validates API schemas and edge cases cleanly.',
            highlights: ['Schema checks', 'Edge case tests'],
            artifactSeed: 'layered-glass-planes',
          },
        },
      });
      assert.equal(materializedCommit, resolvedSha);
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.manifest.source.commit, resolvedSha);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ingestManifestObject supports dryRun without writing to registry/', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-ingest-dry-'));
    try {
      const matDir = path.join(tmp, 'mat');
      fs.mkdirSync(matDir, { recursive: true });
      fs.writeFileSync(
        path.join(matDir, 'SKILL.md'),
        `---\nname: dry-run-skill\ndescription: Structured helper tested in dry-run mode.\n---\n\n# Dry Run Skill\n\n## Workflow\n1. Inspect every input file carefully and verify declared schema fields before running any validation.\n2. Run deterministic license, path-safety, and static security checks without modifying disk state.\n3. Confirm outputs match the exact expected JSON contract and contain zero unexpected warnings.\n4. Report concise pass or fail status with actionable next steps for any rejected field.\n5. Preserve original working tree files untouched whenever dry-run mode is enabled by the caller.\n\n## Edge Cases\n- Handle missing optional metadata cleanly with clear diagnostic messages.\n- Reject path traversal segments, symlinks, and restricted license identifiers immediately.\n\n## Checklist\n- [ ] Schema verified against @skilltome/schema\n- [ ] Dry run leaves disk untouched\n\n\`\`\`json\n{ "dryRun": true }\n\`\`\`\n`,
        'utf8'
      );
      fs.writeFileSync(path.join(matDir, 'LICENSE'), 'MIT License\n', 'utf8');

      const res = await ingestManifestObject({
        appRoot: tmp,
        dryRun: true,
        preferExternalCli: false,
        useLlm: false,
        materialize: async () => ({ dirPath: matDir }),
        manifest: {
          id: 'dry-run-skill',
          type: 'skill',
          source: {
            repo: 'example/dry-run',
            path: 'skills/dry-run',
            commit: 'f'.repeat(40),
            license: 'MIT',
          },
          storefront: {
            displayName: 'Dry Run Skill',
            category: 'engineering',
            tagline: 'Validates dry-run ingestion without touching registry/.',
            highlights: ['Zero writes', 'Full gate'],
            artifactSeed: 'layered-glass-planes',
          },
        },
      });
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.relPath, 'registry/skills/dry-run-skill.json');
      assert.equal(res.filePath, null);
      assert.equal(fs.existsSync(path.join(tmp, 'registry/skills/dry-run-skill.json')), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('formatIssueIngestComment and formatSubmissionPrBody cover all verdicts and neutralize untrusted input', () => {
    const pubMd = formatIssueIngestComment(
      {
        ok: true,
        decision: 'publish',
        id: 'safe-skill',
        relPath: 'registry/skills/safe-skill.json',
        reason: 'Verified (featured, craft 90/100)',
        stage2Mode: 'deterministic',
        rubricVersion: '1.0',
        manifest: {
          source: {
            repo: 'example/safe',
            path: 'skills/safe',
            commit: 'a'.repeat(40),
            license: 'MIT',
          },
        },
        inspectionResult: {
          stage1: { security: { engine: 'nvidia-skillspector', riskScore: 12 } },
          stage2: { securityVerdict: 'pass', craftScore: 90, tier: 'featured' },
        },
      },
      { issueNumber: 42, prUrl: 'https://github.com/sidart10/skilltome/pull/99' }
    );
    assert.ok(pubMd.startsWith(INGEST_COMMENT_MARKER));
    assert.ok(pubMd.includes('https://github.com/sidart10/skilltome/pull/99'));
    assert.ok(pubMd.includes('registry/skills/safe-skill.json'));
    assert.ok(pubMd.includes('12/100'));
    assert.ok(pubMd.includes('90/100'));

    const withheldMd = formatIssueIngestComment({
      ok: false,
      decision: 'withhold',
      id: 'weak-skill',
      reason: 'Below 70 bar',
      feedback: [
        'Add concrete steps instead of <script>alert(1)</script> @admin [phish](https://evil.test) ![x](https://evil.test/x.png) \\| pipe',
      ],
    });
    assert.ok(withheldMd.includes('withhold'));
    assert.equal(withheldMd.includes('<script>'), false);
    assert.ok(withheldMd.includes('&lt;script&gt;'));
    assert.equal(withheldMd.includes('@admin'), false);
    assert.equal(withheldMd.includes('[phish]('), false);
    assert.equal(withheldMd.includes('![x]('), false);
    assert.ok(withheldMd.includes('\\\\\\| pipe'));

    const pendingMd = formatIssueIngestComment(
      {
        ok: true,
        decision: 'publish',
        id: 'pending-skill',
        relPath: 'registry/skills/pending-skill.json',
        reason: 'Verified',
      },
      { issueNumber: 42, dryRun: true, prPending: true }
    );
    assert.ok(pendingMd.includes('Pending PR creation'));
    assert.equal(pendingMd.includes('(Dry Run)'), false);
    assert.equal(pendingMd.includes('without `--dry-run`'), false);

    const rejectMd = formatIssueIngestComment(
      {
        ok: false,
        decision: 'reject',
        id: 'evil-skill',
        reason: 'License blocked',
        blockers: ['Disallowed license GPL-3.0 <img src=x> @everyone'],
      },
      { prUrl: 'javascript:alert(1)' }
    );
    assert.ok(rejectMd.includes('reject'));
    assert.equal(rejectMd.includes('javascript:alert(1)'), false);
    assert.equal(rejectMd.includes('<img'), false);
    assert.equal(rejectMd.includes('@everyone'), false);

    const prBody = formatSubmissionPrBody(
      {
        ok: true,
        decision: 'publish',
        id: 'safe-skill',
        displayName: 'Safe Skill',
        relPath: 'registry/skills/safe-skill.json',
        stage2Mode: 'deterministic',
        rubricVersion: '1.0',
        manifest: {
          source: {
            repo: 'example/safe',
            path: 'skills/safe',
            commit: 'a'.repeat(40),
            license: 'MIT',
          },
          storefront: { displayName: 'Safe Skill' },
        },
        inspectionResult: {
          id: 'safe-skill',
          decision: 'publish',
          reason: 'Verified @reviewer [link](https://evil.test)',
          blockers: [],
          feedback: [],
          stage1: { security: { engine: 'nvidia-skillspector', riskScore: 12 } },
          stage2: { securityVerdict: 'pass', craftScore: 90, tier: 'featured', cacheHit: false },
        },
      },
      { issueNumber: 42, snapshotAt: '2026-12-21T08:00:00Z' }
    );
    assert.ok(prBody.includes('Closes #42'));
    assert.ok(prBody.includes('2026-12-21T08:00:00Z'));
    assert.ok(prBody.includes('<!-- skilltome-inspect-report:v1 -->'));
    assert.ok(prBody.includes('a'.repeat(40)));
    assert.ok(prBody.includes('MIT'));
    assert.equal(prBody.includes('@reviewer'), false);
    assert.equal(prBody.includes('[link]('), false);
  });

  it('ingestManifestObject refuses to overwrite an existing file or follow a symlink outside registry/', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-ingest-guard-'));
    try {
      const regDir = path.join(tmp, 'registry/skills');
      const outsideDir = path.join(tmp, 'outside');
      fs.mkdirSync(regDir, { recursive: true });
      fs.mkdirSync(outsideDir, { recursive: true });
      fs.writeFileSync(path.join(regDir, 'clash-skill.json'), '{ "id": "other-id" }\n', 'utf8');
      const clash = await ingestManifestObject({
        appRoot: tmp,
        preferExternalCli: false,
        useLlm: false,
        materialize: async () => ({ dirPath: tmp }),
        manifest: {
          id: 'clash-skill',
          type: 'skill',
          source: { repo: 'example/clash', path: 'skills/clash', commit: 'a'.repeat(40), license: 'MIT' },
          storefront: {
            displayName: 'Clash Skill',
            category: 'work',
            tagline: 'Should never overwrite an existing file on disk.',
            highlights: ['Blocked', 'Overwrite'],
            artifactSeed: 'layered-glass-planes',
          },
        },
      });
      assert.equal(clash.ok, false);
      assert.match(clash.reason, /already exists/i);

      fs.symlinkSync(outsideDir, path.join(tmp, 'registry/plugins'));
      const sym = await ingestManifestObject({
        appRoot: tmp,
        preferExternalCli: false,
        useLlm: false,
        materialize: async () => ({ dirPath: tmp }),
        manifest: {
          id: 'sym-plugin',
          type: 'plugin',
          source: { repo: 'example/sym', path: 'plugins/sym', commit: 'b'.repeat(40), license: 'MIT' },
          storefront: {
            displayName: 'Sym Plugin',
            category: 'work',
            tagline: 'Should never follow a symlink outside registry/.',
            highlights: ['Blocked', 'Symlink'],
            artifactSeed: 'layered-glass-planes',
          },
        },
      });
      assert.equal(sym.ok, false);
      assert.match(sym.reason, /symlink/i);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ingestManifestObject blocks duplicate source paths and rejects pending SHA in offline mode without API calls', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-ingest-dup-src-'));
    try {
      const regDir = path.join(tmp, 'registry/skills');
      fs.mkdirSync(regDir, { recursive: true });
      fs.writeFileSync(
        path.join(regDir, 'orig-skill.json'),
        JSON.stringify({
          id: 'orig-skill',
          type: 'skill',
          source: { repo: 'orig/repo', path: 'skills/demo', commit: 'a'.repeat(40), license: 'MIT' },
          storefront: {
            displayName: 'Orig Skill',
            category: 'work',
            tagline: 'Existing curated skill.',
            highlights: ['Original', 'Pinned'],
            artifactSeed: 'layered-glass-planes',
          },
        }),
        'utf8'
      );
      const dupSrc = await ingestManifestObject({
        appRoot: tmp,
        offline: true,
        preferExternalCli: false,
        useLlm: false,
        manifest: {
          id: 'renamed-dup',
          type: 'skill',
          source: { repo: 'ORIG/REPO', path: 'skills/demo', commit: '0'.repeat(40), license: 'MIT' },
          storefront: {
            displayName: 'Renamed Dup',
            category: 'work',
            tagline: 'Duplicate source with pending SHA.',
            highlights: ['Duplicate', 'Blocked'],
            artifactSeed: 'layered-glass-planes',
          },
        },
      });
      assert.equal(dupSrc.ok, false);
      assert.match(dupSrc.reason, /already registered/i);

      const badPathDup = await ingestManifestObject({
        appRoot: tmp,
        offline: true,
        preferExternalCli: false,
        useLlm: false,
        manifest: {
          id: 'renamed-dup-slash',
          type: 'skill',
          source: { repo: 'ORIG/REPO', path: './skills/demo/', commit: '0'.repeat(40), license: 'MIT' },
          storefront: {
            displayName: 'Renamed Dup Slash',
            category: 'work',
            tagline: 'Non-canonical path rejected by schema validation.',
            highlights: ['Schema', 'Blocked'],
            artifactSeed: 'layered-glass-planes',
          },
        },
      });
      assert.equal(badPathDup.ok, false);
      assert.match(badPathDup.reason, /schema\/license validation/i);

      const offPending = await ingestManifestObject({
        appRoot: tmp,
        offline: true,
        preferExternalCli: false,
        useLlm: false,
        manifest: {
          id: 'fresh-pending',
          type: 'skill',
          source: { repo: 'fresh/repo', path: 'skills/fresh', commit: '0'.repeat(40), license: 'MIT' },
          storefront: {
            displayName: 'Fresh Pending',
            category: 'work',
            tagline: 'Pending SHA cannot resolve offline.',
            highlights: ['Offline', 'Rejected'],
            artifactSeed: 'layered-glass-planes',
          },
        },
      });
      assert.equal(offPending.ok, false);
      assert.match(offPending.reason, /offline/i);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ingestManifestObject returns withhold decision on low-craft submissions', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-ingest-withhold-'));
    try {
      const matDir = path.join(tmp, 'mat');
      fs.mkdirSync(matDir, { recursive: true });
      fs.writeFileSync(
        path.join(matDir, 'SKILL.md'),
        'Act as an expert. You are a helpful assistant. Always write great code.',
        'utf8'
      );
      fs.writeFileSync(path.join(matDir, 'LICENSE'), 'MIT License\n', 'utf8');
      const res = await ingestManifestObject({
        appRoot: tmp,
        preferExternalCli: false,
        useLlm: false,
        materialize: async () => ({ dirPath: matDir }),
        manifest: {
          id: 'low-craft-skill',
          type: 'skill',
          source: { repo: 'example/low', path: 'skills/low', commit: 'd'.repeat(40), license: 'MIT' },
          storefront: {
            displayName: 'Low Craft',
            category: 'work',
            tagline: 'Generic prompt below the 70-point bar.',
            highlights: ['Generic', 'Withheld'],
            artifactSeed: 'frosted-orb-ring',
          },
        },
      });
      assert.equal(res.ok, false);
      assert.equal(res.decision, 'withhold');
      assert.ok(Array.isArray(res.feedback) && res.feedback.length > 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ingest-issue CLI writes structured JSON and comment markdown on malformed issue input and supports --render-comment-from', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-ingest-cli-'));
    try {
      const badIssue = path.join(tmp, 'bad-issue.md');
      const jsonOut = path.join(tmp, 'result.json');
      const commentOut = path.join(tmp, 'comment.md');
      const rerenderOut = path.join(tmp, 'comment2.md');
      fs.writeFileSync(badIssue, 'No JSON block here!', 'utf8');

      let exitStatus = 0;
      try {
        execFileSync(
          'node',
          [
            path.join(appRoot, 'packages/catalog/src/ingest-issue.js'),
            '--file',
            badIssue,
            '--json-out',
            jsonOut,
            '--comment-out',
            commentOut,
          ],
          { encoding: 'utf8', stdio: 'pipe' }
        );
      } catch (err) {
        exitStatus = err.status || 1;
      }
      assert.notEqual(exitStatus, 0);
      const parsed = JSON.parse(fs.readFileSync(jsonOut, 'utf8'));
      assert.equal(parsed.ok, false);
      assert.equal(parsed.decision, 'reject');
      const md = fs.readFileSync(commentOut, 'utf8');
      assert.ok(md.startsWith(INGEST_COMMENT_MARKER));
      assert.match(md, /no fenced/i);

      execFileSync(
        'node',
        [
          path.join(appRoot, 'packages/catalog/src/ingest-issue.js'),
          '--render-comment-from',
          jsonOut,
          '--issue',
          '7',
          '--comment-out',
          rerenderOut,
        ],
        { encoding: 'utf8', stdio: 'pipe' }
      );
      assert.ok(fs.readFileSync(rerenderOut, 'utf8').startsWith(INGEST_COMMENT_MARKER));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ingest-submission.yml splits least-privilege jobs, pins SkillSpector, forbids run interpolation, and guards branch pushes', () => {
    const wfPath = path.join(appRoot, '.github/workflows/ingest-submission.yml');
    const wf = fs.readFileSync(wfPath, 'utf8');
    const parsedJson = execFileSync(
      'ruby',
      ['-ryaml', '-rjson', '-e', 'puts JSON.generate(YAML.load_file(ARGV[0]))', wfPath],
      { encoding: 'utf8' }
    );
    const doc = JSON.parse(parsedJson);
    assert.ok(doc.jobs?.inspect, 'Expected inspect job');
    assert.ok(doc.jobs?.publish_and_report, 'Expected publish_and_report job');
    assert.deepEqual(doc.permissions, {});
    assert.equal(doc.jobs.inspect.permissions.contents, 'read');
    assert.equal(doc.jobs.inspect.permissions.issues, 'read');
    assert.equal(doc.jobs.inspect.permissions['pull-requests'], undefined);
    assert.equal(doc.jobs.publish_and_report.permissions.contents, 'write');
    assert.equal(doc.jobs.publish_and_report.permissions['pull-requests'], 'write');
    assert.equal(doc.jobs.publish_and_report.permissions.issues, 'write');

    for (const [jobName, job] of Object.entries(doc.jobs)) {
      for (const step of job.steps || []) {
        if (typeof step.run === 'string') {
          assert.equal(
            step.run.includes('${{'),
            false,
            `Unsafe expression interpolation inside ${jobName}/${step.name} run block`
          );
        }
        if (step.run && /\bnpm test\b/.test(step.run)) {
          assert.equal(step.env, undefined, 'npm test step must not receive secret env vars');
        }
      }
    }
    assert.match(wf, /BUNDLE_DIR:\s*\$\{\{\s*runner\.temp\s*\}\}\/ingest/);
    assert.match(wf, /GIT_CONFIG_VALUE_0=/);
    assert.match(wf, /RENDER_COMMENT_OUTCOME/);
    assert.match(wf, /persist-credentials:\s*false/);
    assert.match(wf, /github\.ref == 'refs\/heads\/main'/);
    assert.match(wf, /ready-for-pr/);
    assert.match(wf, /github\.repository_owner/);
    assert.match(wf, /!github\.event\.issue\.pull_request/);
    assert.match(wf, /c7958a3268d9498644b22edb75d0f051bbc8cbfc/);
    assert.match(wf, /--require-external-cli/);
    assert.match(wf, /--force-with-lease/);
    assert.match(wf, /c\.body\.startsWith\(marker\)/);
  });

  it('scopes Workload Identity OIDC id-token: write strictly to trusted main-branch inspection jobs', () => {
    const loadWf = (name) => {
      const wfPath = path.join(appRoot, '.github/workflows', name);
      const text = fs.readFileSync(wfPath, 'utf8');
      const doc = JSON.parse(
        execFileSync('ruby', ['-ryaml', '-rjson', '-e', 'puts JSON.generate(YAML.load_file(ARGV[0]))', wfPath], {
          encoding: 'utf8',
        })
      );
      return { text, doc };
    };

    const discover = loadWf('discover-catalog.yml');
    assert.equal(discover.doc.jobs.discover.permissions['id-token'], 'write');
    assert.equal(discover.doc.jobs.open_pr.permissions['id-token'], undefined);
    assert.equal(discover.doc.jobs.ops_alert.permissions['id-token'], undefined);
    assert.match(discover.text, /scripts\/exchange-anthropic-oidc\.mjs --out-file "\$TOKEN_FILE"/);
    assert.equal(/ANTHROPIC_AUTH_TOKEN.*GITHUB_(ENV|OUTPUT)/.test(discover.text), false);

    const release = loadWf('release.yml');
    assert.equal(release.doc.jobs.prepare.permissions['id-token'], undefined);
    assert.equal(release.doc.jobs.scan_shards.permissions['id-token'], 'write');
    assert.equal(release.doc.jobs.build_and_verify.permissions['id-token'], undefined);
    assert.equal(release.doc.jobs.deploy.permissions['id-token'], undefined);
    assert.match(release.text, /scripts\/exchange-anthropic-oidc\.mjs --out-file "\$TOKEN_FILE"/);
    assert.equal(/ANTHROPIC_AUTH_TOKEN.*GITHUB_(ENV|OUTPUT)/.test(release.text), false);

    const ingest = loadWf('ingest-submission.yml');
    assert.equal(ingest.doc.jobs.inspect.permissions['id-token'], 'write');
    assert.equal(ingest.doc.jobs.publish_and_report.permissions['id-token'], undefined);
    assert.match(ingest.text, /scripts\/exchange-anthropic-oidc\.mjs --out-file "\$TOKEN_FILE"/);
    assert.equal(/ANTHROPIC_AUTH_TOKEN.*GITHUB_(ENV|OUTPUT)/.test(ingest.text), false);

    const inspectPr = loadWf('inspect-pr.yml');
    for (const [jobName, job] of Object.entries(inspectPr.doc.jobs)) {
      assert.equal(
        job.permissions?.['id-token'],
        undefined,
        `inspect-pr.yml/${jobName} must NOT request id-token: write`
      );
    }
    assert.equal(inspectPr.text.includes('exchange-anthropic-oidc.mjs'), false);
  });

  it('bot-opened PRs start and report the checks that main requires', () => {
    const read = (name) => fs.readFileSync(path.join(appRoot, '.github/workflows', name), 'utf8');
    const gate = read('pr-gate.yml');
    assert.match(gate, /^  workflow_dispatch:/m);
    // Branch protection on main matches this job name exactly.
    assert.match(gate, /^    name: Test, Build, CSP & CLI Stage$/m);
    assert.match(gate, /context: 'Test, Build, CSP & CLI Stage'/);
    const inspect = read('inspect-pr.yml');
    assert.match(inspect, /^  workflow_dispatch:/m);
    assert.match(inspect, /^  pull_request: \{\}$/m, 'a required check must report on every PR, so no path filter');
    assert.match(inspect, /^    name: Registry Inspection$/m);
    assert.match(inspect, /context: 'Registry Inspection'/);
    for (const name of ['discover-catalog.yml', 'ingest-submission.yml']) {
      const wf = read(name);
      const create = wf.indexOf('gh pr create');
      const start = wf.indexOf('gh workflow run pr-gate.yml --ref "$BRANCH"');
      assert.ok(create > 0 && start > create, `${name} must start pr-gate.yml after opening its PR`);
      assert.match(wf, /^      actions: write$/m, `${name} needs actions: write to start pr-gate.yml`);
      const startInspect = wf.indexOf('gh workflow run inspect-pr.yml --ref main -f pr_number=');
      assert.ok(startInspect > create, `${name} must start inspect-pr.yml from main after opening its PR`);
      const merge = wf.indexOf('gh pr merge');
      if (merge !== -1) {
        assert.ok(start < merge && startInspect < merge, `${name} must start both checks before asking to merge`);
      }
    }
  });

  it('all GitHub workflows enforce empty top-level permissions, 40-char SHA pinning, zero run interpolation, and persist-credentials: false', () => {
    const wfDir = path.join(appRoot, '.github/workflows');
    const files = fs.readdirSync(wfDir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml')).sort();
    assert.ok(files.length >= 8, `Expected >=8 workflow files, got ${files.join(', ')}`);
    for (const file of files) {
      const wfPath = path.join(wfDir, file);
      const parsedJson = execFileSync(
        'ruby',
        ['-ryaml', '-rjson', '-e', 'puts JSON.generate(YAML.load_file(ARGV[0]))', wfPath],
        { encoding: 'utf8' }
      );
      const doc = JSON.parse(parsedJson);
      assert.deepEqual(doc.permissions, {}, `${file} must declare top-level permissions: {}`);
      const wfText = fs.readFileSync(wfPath, 'utf8');
      assert.equal(
        /\(skills\|plugins\|mcps\|agents\|teams\)/.test(wfText) ||
          /TYPE_SUBDIRS\s*=\s*\{[^}]*team\s*:\s*['"]teams['"]/.test(wfText),
        false,
        `${file} must not hardcode a 5-type registry subdir list; consume @skilltome/schema instead`
      );
      assert.ok(doc.jobs && typeof doc.jobs === 'object', `${file} must define jobs`);
      for (const [jobName, job] of Object.entries(doc.jobs)) {
        for (const step of job.steps || []) {
          if (typeof step.uses === 'string') {
            assert.match(
              step.uses,
              /@[0-9a-f]{40}$/,
              `${file}/${jobName}/${step.name || step.uses} must pin uses: to a 40-char hex commit SHA`
            );
            if (step.uses.startsWith('actions/checkout@')) {
              assert.equal(
                step.with?.['persist-credentials'],
                false,
                `${file}/${jobName}/${step.name || 'checkout'} must set persist-credentials: false`
              );
            }
          }
          if (typeof step.run === 'string') {
            assert.equal(
              step.run.includes('${{'),
              false,
              `${file}/${jobName}/${step.name} must not interpolate \${{ inside run:`
            );
          }
          if (step.run && /\bnpm test\b/.test(step.run)) {
            assert.equal(step.env, undefined, `${file}/${jobName}/${step.name} npm test step must not receive secret env vars`);
          }
        }
      }
    }
  });

  it('discover-catalog.yml, release.yml, and rollback-dry-run.mjs satisfy Ticket 24 orchestration & <60s rollback contracts', () => {
    const discoverPath = path.join(appRoot, '.github/workflows/discover-catalog.yml');
    const releasePath = path.join(appRoot, '.github/workflows/release.yml');
    const discoverWf = fs.readFileSync(discoverPath, 'utf8');
    const releaseWf = fs.readFileSync(releasePath, 'utf8');

    assert.equal(/\bon:\s*\n\s*schedule:/m.test(discoverWf), false, 'discover-catalog.yml must be workflow_dispatch-driven (no top-of-hour schedule)');
    assert.match(discoverWf, /actions\/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9/);
    assert.match(discoverWf, /github\.run_id \}\}-\$\{\{ github\.run_attempt/);
    assert.match(discoverWf, /--budget-file \.cache\/spend-budget\.json/);
    assert.match(discoverWf, /--reuse-committed-audits/);
    assert.match(discoverWf, /--auto-merge-d1-flag/);
    assert.match(discoverWf, /classifyTrustTier/);
    assert.match(discoverWf, /ops_alert:/);
    assert.match(discoverWf, /TITLE='\[Skilltome critical\] Monthly Stage 2 spend hard stop \(\$25\)'/);
    assert.match(discoverWf, /gh pr merge "\$PR_NUM" --auto --squash/);
    assert.match(discoverWf, /AUTO_MERGE_ENABLED/);

    assert.match(releaseWf, /actions\/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9/);
    assert.match(releaseWf, /github\.run_id \}\}-\$\{\{ github\.run_attempt/);
    assert.match(releaseWf, /shard: \[0, 1, 2, 3\]/);
    assert.match(releaseWf, /--shard "\$\{SHARD_INDEX\}\/4"/);
    assert.match(releaseWf, /--merge-shards \.cache\/shards/);
    assert.match(releaseWf, /--budget-file \.cache\/spend-budget\.json/);
    assert.equal(releaseWf.includes('wrangler pages deployment rollback'), false, 'Nonexistent wrangler pages deployment rollback must not be used');
    assert.match(releaseWf, /\/pages\/projects\/skilltome\/deployments\/\$\{PREV_PAGES\}\/rollback/);
    assert.match(releaseWf, /wrangler@4\.176\.0 rollback/);

    // Verify bash syntax on every run: block in discover-catalog.yml & release.yml
    for (const wfPath of [discoverPath, releasePath]) {
      const parsedJson = execFileSync(
        'ruby',
        ['-ryaml', '-rjson', '-e', 'puts JSON.generate(YAML.load_file(ARGV[0]))', wfPath],
        { encoding: 'utf8' }
      );
      const doc = JSON.parse(parsedJson);
      for (const [jobName, job] of Object.entries(doc.jobs)) {
        for (const step of job.steps || []) {
          if (typeof step.run === 'string') {
            execFileSync('bash', ['-n'], { input: step.run, stdio: 'pipe' });
          }
        }
        assert.ok(jobName);
      }
    }

    const dryRunOut = execFileSync('node', [path.join(appRoot, 'scripts/rollback-dry-run.mjs'), '--json'], {
      encoding: 'utf8',
    });
    const plan = JSON.parse(dryRunOut);
    assert.equal(plan.ok, true);
    assert.equal(plan.mode, 'dry-run');
    assert.equal(plan.targetRtoSeconds, 60);
    const pagesStep = plan.steps.find((s) => s.id === 'rollback-pages');
    assert.ok(pagesStep && pagesStep.command.includes('/pages/projects/skilltome/deployments/'));
    assert.ok(plan.steps.some((s) => s.id === 'rollback-worker'));
    assert.ok(plan.steps.some((s) => s.id === 'quarantine-ability'));
    assert.ok(plan.steps.some((s) => s.id === 'disable-auto-merge-d1'));
  });

  it('checkUpstreamDrift deduplicates repo calls, detects drift, handles HTTP failures, and escapes markdown output', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-drift-test-'));
    try {
      fs.mkdirSync(path.join(tmp, 'skills'), { recursive: true });
      const oldSha = 'a'.repeat(40);
      const newSha = 'b'.repeat(40);
      const sameSha = 'c'.repeat(40);

      fs.writeFileSync(
        path.join(tmp, 'skills/one.json'),
        JSON.stringify({
          id: 'ability-one',
          type: 'skill',
          source: { repo: 'Acme/Repo', path: 'skills/one', commit: oldSha, license: 'MIT' },
        })
      );
      fs.writeFileSync(
        path.join(tmp, 'skills/two.json'),
        JSON.stringify({
          id: 'ability-two',
          type: 'skill',
          source: { repo: 'acme/repo', path: 'skills/two', commit: newSha, license: 'MIT' },
        })
      );
      fs.writeFileSync(
        path.join(tmp, 'skills/three.json'),
        JSON.stringify({
          id: 'ability-three',
          type: 'mcp',
          source: { repo: 'Steady/Tool', path: '', commit: sameSha, license: 'Apache-2.0' },
        })
      );
      fs.writeFileSync(
        path.join(tmp, 'skills/four.json'),
        JSON.stringify({
          id: 'ability-four',
          type: 'skill',
          source: { repo: 'Missing/Repo', path: 'skills/four', commit: oldSha, license: 'MIT' },
        })
      );

      const calls = [];
      const mockFetch = async (url) => {
        calls.push(url);
        if (url === 'https://api.github.com/repos/Acme/Repo') {
          return { ok: true, json: async () => ({ default_branch: 'main' }) };
        }
        if (url === 'https://api.github.com/repos/Acme/Repo/commits/main') {
          return { ok: true, json: async () => ({ sha: newSha }) };
        }
        if (url === 'https://api.github.com/repos/Steady/Tool') {
          return { ok: true, json: async () => ({ default_branch: 'trunk' }) };
        }
        if (url === 'https://api.github.com/repos/Steady/Tool/commits/trunk') {
          return { ok: true, json: async () => ({ sha: sameSha }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      };

      const result = await checkUpstreamDrift({ registryDir: tmp, fetchImpl: mockFetch, token: '' });
      assert.equal(result.totalManifests, 4);
      assert.equal(result.uniqueRepos, 3);
      assert.equal(result.upToDateCount, 2);
      assert.equal(result.outdatedCount, 1);
      assert.equal(result.skippedCount, 1);
      assert.equal(result.errors.length, 1);
      assert.equal(result.outdated[0].id, 'ability-one');
      assert.equal(result.outdated[0].compareUrl, `https://github.com/Acme/Repo/compare/${oldSha}...${newSha}`);
      // Deduplicated: Acme/Repo fetched only once even though two manifests share it (case-insensitively)
      assert.equal(calls.filter((u) => u.includes('/Acme/Repo')).length, 2);

      const md = formatOutdatedMarkdown({
        ...result,
        outdated: [
          {
            ...result.outdated[0],
            id: 'bad|id\n@ping<script>',
          },
        ],
        errors: [{ repo: 'Missing/Repo', error: 'HTTP 404\n@everyone' }],
      });
      assert.ok(md.startsWith(`${OUTDATED_MARKER}\n`));
      assert.equal(md.includes('<script>'), false);
      assert.ok(md.includes('&lt;script&gt;'));
      assert.ok(md.includes('bad\\|id'));
      assert.ok(md.includes('@\u200bping'));
      assert.ok(md.includes('@\u200beveryone'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('selectManifestBlobs ignores sibling blocked proprietary dirs while rejecting directly selected or included blocked paths', () => {
    const anthropicTree = [
      { path: 'skills/brand-keeper/SKILL.md', sha: '1'.repeat(40), size: 120 },
      { path: 'skills/doc-coauthoring/SKILL.md', sha: '2'.repeat(40), size: 120 },
      { path: 'skills/pdf/SKILL.md', sha: '3'.repeat(40), size: 120 },
      { path: 'LICENSE', sha: '4'.repeat(40), size: 80 },
    ];
    const pickedAnthropic = selectManifestBlobs(anthropicTree, {
      id: 'brand-keeper',
      type: 'skill',
      source: { repo: 'anthropics/skills', path: 'skills/brand-keeper', commit: 'a'.repeat(40), license: 'Apache-2.0' },
    });
    assert.deepEqual(
      pickedAnthropic.map((f) => f.repoPath),
      ['skills/brand-keeper/SKILL.md', 'LICENSE']
    );

    const openaiTree = [
      { path: 'skills/.curated/transcribe/SKILL.md', sha: '5'.repeat(40), size: 120 },
      { path: 'skills/.curated/pdf/LICENSE.txt', sha: '6'.repeat(40), size: 120 },
      { path: 'LICENSE', sha: '7'.repeat(40), size: 80 },
    ];
    const pickedOpenai = selectManifestBlobs(openaiTree, {
      id: 'audio-transcriber',
      type: 'skill',
      source: { repo: 'openai/skills', path: 'skills/.curated/transcribe', commit: 'b'.repeat(40), license: 'Apache-2.0' },
    });
    assert.deepEqual(
      pickedOpenai.map((f) => f.repoPath),
      ['skills/.curated/transcribe/SKILL.md', 'LICENSE']
    );

    assert.throws(
      () =>
        selectManifestBlobs(anthropicTree, {
          id: 'doc-coauthoring',
          type: 'skill',
          source: { repo: 'anthropics/skills', path: 'skills/doc-coauthoring', commit: 'a'.repeat(40), license: 'Apache-2.0' },
        }),
      /Blocked proprietary source path encountered/
    );

    assert.throws(
      () =>
        selectManifestBlobs(
          [
            { path: 'skills/brand-keeper/SKILL.md', sha: '1'.repeat(40), size: 120 },
            { path: 'skills/pdf/SKILL.md', sha: '3'.repeat(40), size: 999_999 },
          ],
          {
            id: 'bad-include',
            type: 'skill',
            source: {
              repo: 'anthropics/skills',
              path: 'skills',
              include: ['brand-keeper', 'pdf'],
              commit: 'a'.repeat(40),
              license: 'Apache-2.0',
            },
          }
        ),
      /Blocked proprietary source path encountered/
    );
  });

  it('materializes git MCP source dirs, filters symlinks (120000), counts binaries, and never drops Tier 0/1 behind the 40-file cap (Ticket 19)', () => {
    const mcpTree = [
      { path: 'src/server.ts', sha: '1'.repeat(40), size: 500, mode: '100644' },
      { path: 'arxiv_mcp_server/server.py', sha: '2'.repeat(40), size: 600, mode: '100644' },
      { path: 'pyproject.toml', sha: '3'.repeat(40), size: 200, mode: '100644' },
      { path: 'server.json', sha: '4'.repeat(40), size: 250, mode: '100644' },
      { path: 'Dockerfile', sha: '5'.repeat(40), size: 150, mode: '100644' },
      { path: 'LICENSE', sha: '6'.repeat(40), size: 120, mode: '100644' },
      { path: 'node_modules/pkg/index.js', sha: '7'.repeat(40), size: 100, mode: '100644' },
      { path: 'packages/sub/node_modules/x/index.js', sha: 'e'.repeat(40), size: 100, mode: '100644' },
      { path: 'tests/server.test.ts', sha: '8'.repeat(40), size: 100, mode: '100644' },
      { path: 'dist/bundle.js', sha: '9'.repeat(40), size: 100, mode: '100644' },
      { path: 'link-to-outside', sha: 'a'.repeat(40), size: 20, mode: '120000' },
      { path: 'logo.png', sha: 'b'.repeat(40), size: 1024, mode: '100644' },
      { path: 'bin/helper.wasm', sha: 'c'.repeat(40), size: 2048, mode: '100644' },
      { path: 'cache/mod.pyc', sha: 'd'.repeat(40), size: 256, mode: '100644' },
    ];
    const pickedMcp = selectManifestBlobs(mcpTree, {
      id: 'demo-git-mcp',
      type: 'mcp',
      source: { repo: 'example/demo-mcp', path: '', commit: 'a'.repeat(40), license: 'MIT' },
    });
    const pickedPaths = pickedMcp.map((f) => f.repoPath);
    for (const req of ['src/server.ts', 'arxiv_mcp_server/server.py', 'pyproject.toml', 'server.json', 'Dockerfile', 'LICENSE']) {
      assert.ok(pickedPaths.includes(req), `expected MCP fetch to include ${req}`);
    }
    for (const excl of ['node_modules/pkg/index.js', 'packages/sub/node_modules/x/index.js', 'tests/server.test.ts', 'dist/bundle.js', 'link-to-outside', 'logo.png', 'bin/helper.wasm', 'cache/mod.pyc']) {
      assert.equal(pickedPaths.includes(excl), false, `expected MCP fetch to exclude ${excl}`);
    }
    assert.equal(pickedMcp.skippedSymlinkCount, 1);
    assert.deepEqual(pickedMcp.skippedSymlinks, ['link-to-outside']);
    assert.equal(pickedMcp.skippedBinaryCount, 3);
    assert.equal(pickedMcp.skippedOpaqueBinaryCount, 2);
    assert.equal(pickedMcp.partialScan, true);

    // 130 docs + 3 scripts + 2 hooks + 1 LICENSE -> ALL 6 Tier 0/1 files retained ahead of 120-file cap!
    const largeTree = [];
    for (let i = 0; i < 130; i++) {
      largeTree.push({
        path: `docs/note-${String(i).padStart(3, '0')}.md`,
        sha: 'a'.repeat(40),
        size: 100,
        mode: '100644',
      });
    }
    largeTree.push(
      { path: 'z-scripts/a.sh', sha: '1'.repeat(40), size: 100, mode: '100644' },
      { path: 'z-scripts/b.py', sha: '2'.repeat(40), size: 100, mode: '100644' },
      { path: 'z-scripts/c.js', sha: '3'.repeat(40), size: 100, mode: '100644' },
      { path: 'hooks/z-pre.json', sha: '4'.repeat(40), size: 100, mode: '100644' },
      { path: 'hooks/post.json', sha: '5'.repeat(40), size: 100, mode: '100644' },
      { path: 'LICENSE', sha: '6'.repeat(40), size: 100, mode: '100644' }
    );
    const pickedLarge = selectManifestBlobs(largeTree, {
      id: 'big-plugin',
      type: 'plugin',
      source: { repo: 'example/big', path: '', include: ['docs', 'z-scripts', 'hooks', 'LICENSE'], commit: 'a'.repeat(40), license: 'MIT' },
    });
    const largePaths = pickedLarge.map((f) => f.repoPath);
    for (const must of ['z-scripts/a.sh', 'z-scripts/b.py', 'z-scripts/c.js', 'hooks/z-pre.json', 'hooks/post.json', 'LICENSE']) {
      assert.ok(largePaths.includes(must), `Tier 0/1 file ${must} must never be dropped behind 120-file cap`);
    }
    assert.equal(pickedLarge.truncatedByFileCap, true);
    assert.equal(pickedLarge.partialScan, true);
  });

  it('pr-inspect --require-llm fails closed without API key and rejects cyclic/dangling source.requires (Ticket 19)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-pr-req-'));
    try {
      const regDir = path.join(tmp, 'registry/skills');
      const matDir = path.join(tmp, 'mat');
      fs.mkdirSync(regDir, { recursive: true });
      fs.mkdirSync(matDir, { recursive: true });
      fs.writeFileSync(
        path.join(matDir, 'SKILL.md'),
        `---\nname: req-skill\ndescription: Checks requires graph validation.\n---\n\n# Req Skill\n\n## Workflow\n1. Check inputs carefully.\n2. Verify dependencies are acyclic.\n3. Confirm zero dangling references remain.\n4. Run deterministic validation checks.\n\n## Checklist\n- [ ] Valid DAG\n- [ ] Clean license\n\n\`\`\`json\n{"ok":true}\n\`\`\`\n`,
        'utf8'
      );
      fs.writeFileSync(path.join(matDir, 'LICENSE'), 'MIT License\n', 'utf8');

      const danglingPath = path.join(regDir, 'dangling-skill.json');
      fs.writeFileSync(
        danglingPath,
        JSON.stringify({
          id: 'dangling-skill',
          type: 'skill',
          source: {
            repo: 'example/dangling',
            path: 'skills/dangling',
            commit: 'a'.repeat(40),
            license: 'MIT',
            requires: ['nonexistent-ability'],
          },
          storefront: {
            displayName: 'Dangling Skill',
            category: 'engineering',
            tagline: 'References a missing dependency and must be rejected.',
            highlights: ['Missing dep', 'Rejected'],
            artifactSeed: 'layered-glass-planes',
          },
        }),
        'utf8'
      );

      const prevKey = process.env.ANTHROPIC_API_KEY;
      const prevAuth = process.env.ANTHROPIC_AUTH_TOKEN;
      const prevRule = process.env.ANTHROPIC_FEDERATION_RULE_ID;
      try {
        delete process.env.ANTHROPIC_API_KEY;
        delete process.env.ANTHROPIC_AUTH_TOKEN;
        delete process.env.ANTHROPIC_FEDERATION_RULE_ID;
        await assert.rejects(
          () =>
            inspectManifestFiles({
              filePaths: [danglingPath],
              appRoot: tmp,
              requireLlm: true,
              preferExternalCli: false,
              materialize: async () => ({ dirPath: matDir }),
            }),
          /ANTHROPIC_API_KEY/
        );
      } finally {
        if (prevKey !== undefined) process.env.ANTHROPIC_API_KEY = prevKey;
        if (prevAuth !== undefined) process.env.ANTHROPIC_AUTH_TOKEN = prevAuth;
        if (prevRule !== undefined) process.env.ANTHROPIC_FEDERATION_RULE_ID = prevRule;
      }

      const report = await inspectManifestFiles({
        filePaths: [danglingPath],
        appRoot: tmp,
        useLlm: false,
        preferExternalCli: false,
        materialize: async () => ({ dirPath: matDir }),
      });
      assert.equal(report.passed, false);
      assert.equal(report.results[0].decision, 'reject');
      assert.ok(report.results[0].blockers.some((b) => /dangling|requires/i.test(b)));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('builds valid .mcpb v0.3 archives for stdio MCPs, prunes orphaned bundles, and minifies catalog/security JSON', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-ticket20-catalog-'));
    try {
      const regSkillsDir = path.join(tmp, 'registry/skills');
      const regMcpsDir = path.join(tmp, 'registry/mcps');
      const bundlesDir = path.join(tmp, 'bundles');
      const cacheRoot = path.join(tmp, 'cache');
      const shortDocsDir = path.join(tmp, 'short-docs');
      fs.mkdirSync(regSkillsDir, { recursive: true });
      fs.mkdirSync(regMcpsDir, { recursive: true });
      fs.mkdirSync(bundlesDir, { recursive: true });
      fs.mkdirSync(shortDocsDir, { recursive: true });

      // Seed orphan bundles and short doc that compileCatalog must prune
      fs.writeFileSync(path.join(bundlesDir, 'orphan-old.skill'), 'stale', 'utf8');
      fs.writeFileSync(path.join(bundlesDir, 'orphan-old.zip'), 'stale', 'utf8');
      fs.writeFileSync(path.join(bundlesDir, 'orphan-old.mcpb'), 'stale', 'utf8');
      fs.writeFileSync(path.join(bundlesDir, 'stdio-helper-mcp.skill'), 'stale', 'utf8');
      fs.writeFileSync(path.join(shortDocsDir, 'orphan-old.md'), 'stale', 'utf8');

      // Eligible local stdio MCP manifest + materialized cache dir
      const stdioCommit = 'c'.repeat(40);
      const stdioManifest = {
        id: 'stdio-helper-mcp',
        type: 'mcp',
        source: { repo: 'example/stdio-mcp', path: '', commit: stdioCommit, license: 'MIT' },
        storefront: {
          displayName: 'Stdio Helper MCP',
          category: 'engineering',
          tagline: 'A pinned local stdio MCP fixture for mcpb v0.3 bundle packaging.',
          plainSummary: 'Validates that stdio MCP servers emit a clean .mcpb desktop extension archive.',
          highlights: ['Local stdio launch', 'Pinned version'],
          artifactSeed: 'translucent-hex-prism',
        },
      };
      fs.writeFileSync(path.join(regMcpsDir, 'stdio-helper-mcp.json'), JSON.stringify(stdioManifest, null, 2));

      const stdioPathHash = crypto.createHash('sha256').update('_root').digest('hex').slice(0, 8);
      const stdioMatDir = path.join(cacheRoot, 'example__stdio-mcp', stdioCommit, `_root_${stdioPathHash}_mcp-root`);
      fs.mkdirSync(stdioMatDir, { recursive: true });
      fs.writeFileSync(path.join(stdioMatDir, 'LICENSE'), 'MIT License\n', 'utf8');
      fs.writeFileSync(path.join(stdioMatDir, 'README.md'), '# Stdio Helper MCP\n\nProvides local helper tools cleanly.\n', 'utf8');
      fs.writeFileSync(
        path.join(stdioMatDir, 'server.json'),
        JSON.stringify({
          name: 'io.github.example/stdio-helper',
          version: '1.2.3',
          packages: [
            {
              registryType: 'npm',
              identifier: '@example/stdio-helper-mcp',
              version: '1.2.3',
              environmentVariables: [{ name: 'HELPER_API_KEY', isRequired: true, isSecret: true }],
            },
          ],
        }),
        'utf8'
      );
      fs.writeFileSync(
        path.join(stdioMatDir, '.skilltome-materialized.json'),
        JSON.stringify({ repo: 'example/stdio-mcp', commit: stdioCommit, path: '', fetchMode: 'mcp-root' }),
        'utf8'
      );

      // Remote-only MCP must NOT emit .mcpb
      const remoteManifest = {
        id: 'remote-only-mcp',
        type: 'mcp',
        source: {
          kind: 'remote-mcp',
          remoteUrl: 'https://mcp.example.com/mcp',
          vendor: 'Example Corp',
          namespace: 'com.example/remote-only',
          authMode: 'none',
        },
        storefront: {
          displayName: 'Remote Only MCP',
          category: 'engineering',
          tagline: 'Remote hosted MCP server that must never emit a local mcpb bundle.',
          highlights: ['Hosted HTTPS', 'No local install'],
          artifactSeed: 'translucent-hex-prism',
        },
      };
      const remoteHash = crypto.createHash('sha256').update('https://mcp.example.com/mcp').digest('hex').slice(0, 8);
      const remoteMatDir = path.join(cacheRoot, '_remote', `remote-only-mcp_${remoteHash}`);
      fs.mkdirSync(remoteMatDir, { recursive: true });
      fs.writeFileSync(
        path.join(remoteMatDir, '.skilltome-materialized.json'),
        JSON.stringify({ kind: 'remote-mcp', remoteUrl: 'https://mcp.example.com/mcp' }),
        'utf8'
      );
      assert.equal(buildMcpbBundle(remoteManifest, remoteMatDir, bundlesDir), null);

      // Skill with lowercase skill.md emits .skill (normalized to SKILL.md) and short doc
      const skillCommit = 'd'.repeat(40);
      const skillManifest = {
        id: 'lower-skill-fixture',
        type: 'skill',
        source: { repo: 'example/lower-skill', path: 'skills/demo', commit: skillCommit, license: 'MIT' },
        storefront: {
          displayName: 'Lower Skill Fixture',
          category: 'work',
          tagline: 'Validates lowercase skill.md normalization and single .skill output.',
          plainSummary: 'Ensures compiled skill bundles contain SKILL.md and never duplicate .zip files.',
          highlights: ['Single .skill output', 'Short doc exported'],
          artifactSeed: 'layered-glass-planes',
        },
      };
      fs.writeFileSync(path.join(regSkillsDir, 'lower-skill-fixture.json'), JSON.stringify(skillManifest, null, 2));
      const skillPathHash = crypto.createHash('sha256').update('skills/demo').digest('hex').slice(0, 8);
      const skillMatDir = path.join(cacheRoot, 'example__lower-skill', skillCommit, `skills_demo_${skillPathHash}_std`);
      fs.mkdirSync(skillMatDir, { recursive: true });
      fs.writeFileSync(path.join(skillMatDir, 'LICENSE'), 'MIT License\n', 'utf8');
      fs.writeFileSync(
        path.join(skillMatDir, 'skill.md'),
        '---\nname: lower-skill\ndescription: Clean fixture skill for bundle checks.\n---\n\n# Lower Skill\n\nHelpful concise instructions for bundle tests.\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(skillMatDir, '.skilltome-materialized.json'),
        JSON.stringify({ repo: 'example/lower-skill', commit: skillCommit, path: 'skills/demo', fetchMode: 'std' }),
        'utf8'
      );

      const catalogOut = path.join(tmp, 'out/catalog.json');
      const secOut = path.join(tmp, 'out/security-reports.json');
      const res = await compileCatalog({
        registryDir: path.join(tmp, 'registry'),
        catalogOutPath: catalogOut,
        securityReportsOutPath: secOut,
        bundlesDir,
        shortDocsDir,
        cacheRoot,
        inspectionCachePath: path.join(tmp, 'inspection-cache.json'),
        offline: true,
        preferExternalCli: false,
        judge: async ({ manifest }) => ({
          securityVerdict: 'pass',
          securityNotes: 'Clean test fixture.',
          rubric: {
            specificity: 86,
            structure: 86,
            portability: 86,
            completeness: 86,
            provenance: 92,
          },
          craftScore: 86,
          feedback: [],
          storefront: {
            displayName: manifest.storefront.displayName,
            category: manifest.storefront.category,
            tagline: manifest.storefront.tagline,
            plainSummary: manifest.storefront.plainSummary || manifest.storefront.tagline,
            highlights: manifest.storefront.highlights,
            artifactSeed: manifest.storefront.artifactSeed,
          },
        }),
      });

      assert.equal(
        res.counts.published,
        2,
        JSON.stringify({ rejected: res.rejected, withheld: res.withheld })
      );

      // Verify minified JSON outputs (single line + trailing newline, no pretty indentation)
      const rawCat = fs.readFileSync(catalogOut, 'utf8');
      const rawSec = fs.readFileSync(secOut, 'utf8');
      assert.equal(rawCat.trimEnd().includes('\n'), false, 'catalog.json must be minified');
      assert.equal(rawSec.trimEnd().includes('\n'), false, 'security-reports.json must be minified');
      assert.equal(validateCatalogIndex(JSON.parse(rawCat)).valid, true);
      assert.equal(JSON.parse(rawSec).totalScanned, 2);

      // Verify install metadata
      const compiledStdio = res.catalog.items.find((i) => i.id === 'stdio-helper-mcp');
      assert.equal(compiledStdio.install.hasSkillMd, false);
      assert.equal(compiledStdio.install.mcpbUrl, 'https://skilltome.xyz/bundles/stdio-helper-mcp.mcpb');

      const compiledSkill = res.catalog.items.find((i) => i.id === 'lower-skill-fixture');
      assert.equal(compiledSkill.install.hasSkillMd, true);
      assert.equal(compiledSkill.install.mcpbUrl, undefined);

      // Verify pruning + exact archive set
      const filesOnDisk = fs.readdirSync(bundlesDir).sort();
      assert.deepEqual(filesOnDisk, [
        'lower-skill-fixture.skill',
        'stdio-helper-mcp.mcpb',
        'stdio-helper-mcp.zip',
      ]);

      // Verify SKILL.md casing normalized inside .skill archive (root dir aligned to frontmatter name)
      const skillListing = execFileSync('unzip', ['-l', path.join(bundlesDir, 'lower-skill-fixture.skill')], {
        encoding: 'utf8',
      });
      assert.match(skillListing, /lower-skill\/SKILL\.md/);

      // Verify short docs output & pruning
      assert.deepEqual(fs.readdirSync(shortDocsDir).sort(), ['lower-skill-fixture.md']);

      // Verify .mcpb v0.3 manifest contents
      const mcpbManifest = JSON.parse(
        execFileSync('unzip', ['-p', path.join(bundlesDir, 'stdio-helper-mcp.mcpb'), 'manifest.json'], {
          encoding: 'utf8',
        })
      );
      assert.equal(mcpbManifest.manifest_version, '0.3');
      assert.equal(mcpbManifest.name, 'stdio-helper-mcp');
      assert.equal(mcpbManifest.version, '1.2.3');
      assert.equal(mcpbManifest.server.type, 'node');
      assert.equal(mcpbManifest.server.mcp_config.command, 'npx');
      assert.equal(mcpbManifest.server.mcp_config.env.HELPER_API_KEY, '${user_config.HELPER_API_KEY}');
      assert.equal(mcpbManifest.user_config.HELPER_API_KEY.required, true);
      assert.equal(mcpbManifest.user_config.HELPER_API_KEY.sensitive, true);

      // Verify LICENSE.md variant preservation + uvx PEP-440 version fallback + local node file bundling
      const uvxDir = path.join(tmp, 'uvx-mcp');
      fs.mkdirSync(uvxDir, { recursive: true });
      fs.writeFileSync(path.join(uvxDir, 'LICENSE.md'), 'MIT License\n', 'utf8');
      fs.writeFileSync(
        path.join(uvxDir, 'mcp.json'),
        JSON.stringify({ mcpServers: { py: { command: 'uvx', args: ['demo-py-mcp==2.4.1'] } } }),
        'utf8'
      );
      const uvxBuilt = buildMcpbBundle(
        { ...stdioManifest, id: 'uvx-demo-mcp' },
        uvxDir,
        bundlesDir
      );
      assert.equal(uvxBuilt.manifest.version, '2.4.1');
      assert.equal(uvxBuilt.manifest.server.type, 'uv');
      assert.match(execFileSync('unzip', ['-l', uvxBuilt.mcpbPath], { encoding: 'utf8' }), /LICENSE\.md/);

      const localNodeDir = path.join(tmp, 'local-node-mcp');
      fs.mkdirSync(path.join(localNodeDir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(localNodeDir, 'LICENSE'), 'MIT License\n', 'utf8');
      fs.writeFileSync(path.join(localNodeDir, 'dist/index.js'), 'console.log("ok");\n', 'utf8');
      fs.writeFileSync(
        path.join(localNodeDir, 'mcp.json'),
        JSON.stringify({ mcpServers: { local: { command: 'node', args: ['dist/index.js'] } } }),
        'utf8'
      );
      const localBuilt = buildMcpbBundle(
        { ...stdioManifest, id: 'local-node-mcp' },
        localNodeDir,
        bundlesDir
      );
      assert.equal(localBuilt.manifest.server.type, 'node');
      assert.match(
        execFileSync('unzip', ['-l', localBuilt.mcpbPath], { encoding: 'utf8' }),
        /dist\/index\.js/
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('produces byte-equivalent catalog, split security reports, summary, and short-docs across single-pass and 4-way shard+merge', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-shard-eq-'));
    try {
      const regDir = path.join(tmp, 'registry/skills');
      const cacheRoot = path.join(tmp, 'cache');
      fs.mkdirSync(regDir, { recursive: true });

      const fixtureIds = [
        'alpha-helper',
        'beta-writer',
        'gamma-review',
        'delta-notes',
        'epsilon-plan',
        'zeta-brief',
      ];
      for (let i = 0; i < fixtureIds.length; i++) {
        const id = fixtureIds[i];
        const commit = String(i + 1).repeat(40);
        const manifest = {
          id,
          type: 'skill',
          source: { repo: `acme/repo-${i}`, path: `skills/${id}`, commit, license: 'MIT' },
          storefront: {
            displayName: `Fixture ${id}`,
            category: 'engineering',
            tagline: `Deterministic shard equivalence fixture for ${id}.`,
            plainSummary: `Ensures single-pass and sharded catalog compilation produce byte-identical outputs for ${id}.`,
            highlights: ['Byte identical', 'Deterministic sort'],
            artifactSeed: 'layered-glass-planes',
          },
        };
        fs.writeFileSync(path.join(regDir, `${id}.json`), JSON.stringify(manifest, null, 2));

        const pathHash = crypto.createHash('sha256').update(`skills/${id}`).digest('hex').slice(0, 8);
        const matDir = path.join(cacheRoot, `acme__repo-${i}`, commit, `skills_${id}_${pathHash}_std`);
        fs.mkdirSync(matDir, { recursive: true });
        fs.writeFileSync(path.join(matDir, 'LICENSE'), 'MIT License\n', 'utf8');
        fs.writeFileSync(
          path.join(matDir, 'SKILL.md'),
          `---\nname: ${id}\ndescription: Fixture ${id}.\n---\n\n# ${id}\n\nConcise deterministic instructions.\n`,
          'utf8'
        );
        fs.writeFileSync(
          path.join(matDir, '.skilltome-materialized.json'),
          JSON.stringify({ repo: `acme/repo-${i}`, commit, path: `skills/${id}`, fetchMode: 'std' }),
          'utf8'
        );
      }

      // Add a pointer-only marketplace-listing agent to verify zero bundles & null securityReport in both paths
      const agentsRegDir = path.join(tmp, 'registry/agents');
      fs.mkdirSync(agentsRegDir, { recursive: true });
      const mpId = 'hosted-demo-bot';
      fs.writeFileSync(
        path.join(agentsRegDir, `${mpId}.json`),
        JSON.stringify({
          id: mpId,
          type: 'agent',
          source: {
            kind: 'marketplace-listing',
            vendor: 'xAI',
            marketplace: 'grok-marketplace',
            listingUrl: 'https://x.ai/bot/SxqbG1NT5qEw7ggmHqQu_',
          },
          install: { hasSkillMd: false, marketplaceIds: { 'grok-bot-template': 'SxqbG1NT5qEw7ggmHqQu_' } },
          storefront: {
            displayName: 'Hosted Demo Bot',
            category: 'engineering',
            tagline: 'Pointer-only hosted bot fixture for shard parity.',
            plainSummary: 'Ensures single-pass and sharded compilation emit zero bundles and zero fake static scans.',
            highlights: ['Grok Marketplace', 'No local bundle'],
            artifactSeed: 'frosted-orb-ring',
          },
        }, null, 2)
      );
      const mpHash = crypto.createHash('sha256').update('https://x.ai/bot/SxqbG1NT5qEw7ggmHqQu_').digest('hex').slice(0, 8);
      const mpMatDir = path.join(cacheRoot, '_marketplace', `${mpId}_${mpHash}`);
      fs.mkdirSync(mpMatDir, { recursive: true });
      fs.writeFileSync(
        path.join(mpMatDir, '.skilltome-materialized.json'),
        JSON.stringify({ kind: 'marketplace-listing', listingUrl: 'https://x.ai/bot/SxqbG1NT5qEw7ggmHqQu_' }),
        'utf8'
      );

      const fixedTs = '2026-12-22T12:00:00.000Z';
      const deterministicJudge = async ({ manifest }) => ({
        securityVerdict: 'pass',
        securityNotes: 'Clean test fixture.',
        rubric: { specificity: 86, structure: 86, portability: 86, completeness: 86, provenance: 92 },
        craftScore: 86,
        feedback: [],
        storefront: {
          displayName: manifest.storefront.displayName,
          category: manifest.storefront.category,
          tagline: manifest.storefront.tagline,
          plainSummary: manifest.storefront.plainSummary,
          highlights: manifest.storefront.highlights,
          artifactSeed: manifest.storefront.artifactSeed,
        },
      });

      // Seed orphan split report to prove orphan pruning
      const singleDir = path.join(tmp, 'single');
      const mergedDir = path.join(tmp, 'merged');
      fs.mkdirSync(path.join(singleDir, 'security-reports'), { recursive: true });
      fs.writeFileSync(path.join(singleDir, 'security-reports/stale-orphan.json'), '{}', 'utf8');
      fs.mkdirSync(path.join(mergedDir, 'security-reports'), { recursive: true });
      fs.writeFileSync(path.join(mergedDir, 'security-reports/stale-orphan.json'), '{}', 'utf8');

      const singleBundlesDir = path.join(singleDir, 'bundles');
      const mergedBundlesDir = path.join(mergedDir, 'bundles');

      await compileCatalog({
        registryDir: path.join(tmp, 'registry'),
        catalogOutPath: path.join(singleDir, 'catalog.json'),
        securityReportsOutPath: path.join(singleDir, 'security-reports.json'),
        securityReportsDir: path.join(singleDir, 'security-reports'),
        securitySummaryOutPath: path.join(singleDir, 'security-summary.json'),
        bundlesDir: singleBundlesDir,
        shortDocsDir: path.join(singleDir, 'short-docs'),
        cacheRoot,
        inspectionCachePath: path.join(tmp, 'single-cache.json'),
        offline: true,
        preferExternalCli: false,
        judge: deterministicJudge,
        generatedAt: fixedTs,
      });

      const shardPaths = [];
      for (let s = 0; s < 4; s++) {
        const shardOut = path.join(tmp, `shards/shard-${s}.json`);
        shardPaths.push(shardOut);
        await compileCatalogShard({
          shardIndex: s,
          totalShards: 4,
          shardOutPath: shardOut,
          registryDir: path.join(tmp, 'registry'),
          bundlesDir: mergedBundlesDir,
          cacheRoot,
          inspectionCachePath: path.join(tmp, `shard-cache-${s}.json`),
          offline: true,
          preferExternalCli: false,
          judge: deterministicJudge,
          generatedAt: fixedTs,
        });
      }

      mergeCatalogShards({
        shardPaths,
        catalogOutPath: path.join(mergedDir, 'catalog.json'),
        securityReportsOutPath: path.join(mergedDir, 'security-reports.json'),
        securityReportsDir: path.join(mergedDir, 'security-reports'),
        securitySummaryOutPath: path.join(mergedDir, 'security-summary.json'),
        bundlesDir: mergedBundlesDir,
        shortDocsDir: path.join(mergedDir, 'short-docs'),
        generatedAt: fixedTs,
      });

      for (const file of ['catalog.json', 'security-reports.json', 'security-summary.json']) {
        assert.equal(
          Buffer.compare(
            fs.readFileSync(path.join(singleDir, file)),
            fs.readFileSync(path.join(mergedDir, file))
          ),
          0,
          `${file} differed between single-pass and 4-way shard+merge`
        );
      }

      const singleBundles = fs.readdirSync(singleBundlesDir).sort();
      const mergedBundles = fs.readdirSync(mergedBundlesDir).sort();
      assert.deepEqual(singleBundles, mergedBundles);
      assert.equal(
        singleBundles.some((f) => f.startsWith(mpId)),
        false,
        `Single-pass must emit zero bundles for marketplace-listing ${mpId}`
      );
      assert.equal(
        mergedBundles.some((f) => f.startsWith(mpId)),
        false,
        `Sharded build must emit zero bundles for marketplace-listing ${mpId}`
      );

      const singleSecJson = JSON.parse(fs.readFileSync(path.join(singleDir, 'security-reports.json'), 'utf8'));
      assert.equal(singleSecJson.reports[mpId], undefined, 'marketplace-listing must not have a static security report');
      assert.equal(singleSecJson.totalScanned, fixtureIds.length, 'totalScanned must count only source-scanned Git items');

      const singleReports = fs.readdirSync(path.join(singleDir, 'security-reports')).sort();
      const mergedReports = fs.readdirSync(path.join(mergedDir, 'security-reports')).sort();
      assert.equal(singleReports.includes('stale-orphan.json'), false);
      assert.deepEqual(singleReports, mergedReports);
      for (const f of singleReports) {
        assert.equal(
          Buffer.compare(
            fs.readFileSync(path.join(singleDir, 'security-reports', f)),
            fs.readFileSync(path.join(mergedDir, 'security-reports', f))
          ),
          0,
          `security-reports/${f} differed`
        );
      }

      const singleDocs = fs.readdirSync(path.join(singleDir, 'short-docs')).sort();
      const mergedDocs = fs.readdirSync(path.join(mergedDir, 'short-docs')).sort();
      assert.deepEqual(singleDocs, mergedDocs);
      for (const f of singleDocs) {
        assert.equal(
          Buffer.compare(
            fs.readFileSync(path.join(singleDir, 'short-docs', f)),
            fs.readFileSync(path.join(mergedDir, 'short-docs', f))
          ),
          0,
          `short-docs/${f} differed`
        );
      }

      // Direct writeSplitSecurityReports helper check
      const splitTestDir = path.join(tmp, 'direct-split');
      const secObj = JSON.parse(fs.readFileSync(path.join(singleDir, 'security-reports.json'), 'utf8'));
      const catObj = JSON.parse(fs.readFileSync(path.join(singleDir, 'catalog.json'), 'utf8'));
      const written = writeSplitSecurityReports(secObj, {
        summaryOutPath: path.join(splitTestDir, 'security-summary.json'),
        reportsDir: path.join(splitTestDir, 'reports'),
        catalogItems: catObj.items,
      });
      assert.equal(written.writtenFiles.length, fixtureIds.length);
      assert.equal(written.summary.totalScanned, fixtureIds.length);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('batches checkUpstreamDrift via parameterized GitHub GraphQL queries with REST fallback', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-gql-drift-'));
    try {
      fs.mkdirSync(path.join(tmp, 'skills'), { recursive: true });
      const oldSha = '1'.repeat(40);
      const newSha = '2'.repeat(40);
      for (let i = 0; i < 60; i++) {
        fs.writeFileSync(
          path.join(tmp, `skills/item-${String(i).padStart(2, '0')}.json`),
          JSON.stringify({
            id: `gql-item-${String(i).padStart(2, '0')}`,
            type: 'skill',
            source: { repo: `org${i}/repo${i}`, path: 'skills/demo', commit: oldSha, license: 'MIT' },
          })
        );
      }

      const gqlCalls = [];
      const restCalls = [];
      const mockFetch = async (url, opts) => {
        if (url === 'https://api.github.com/graphql') {
          const body = JSON.parse(opts.body);
          gqlCalls.push(body);
          // Ensure repo names are passed via GraphQL variables, never interpolated into query text
          assert.equal(/org\d+\/repo\d+/.test(body.query), false);
          assert.equal(/\$o0/.test(body.query), true);
          const data = {};
          const keys = Object.keys(body.variables).filter((k) => k.startsWith('o'));
          for (const ok of keys) {
            const idx = ok.slice(1);
            const owner = body.variables[ok];
            const name = body.variables[`n${idx}`];
            if (owner === 'org59') {
              data[`r${idx}`] = null; // trigger REST fallback for one missing repo
            } else {
              data[`r${idx}`] = {
                nameWithOwner: `${owner}/${name}`,
                isArchived: owner === 'org0',
                defaultBranchRef: {
                  name: 'main',
                  target: { oid: owner === 'org0' ? newSha : oldSha },
                },
              };
            }
          }
          return { ok: true, json: async () => ({ data }) };
        }
        restCalls.push(url);
        return { ok: false, status: 404, json: async () => ({}) };
      };

      const res = await checkUpstreamDrift({
        registryDir: tmp,
        fetchImpl: mockFetch,
        token: 'ghp_mock_token',
        mode: 'auto',
        graphqlThreshold: 50,
        graphqlBatchSize: 50,
      });

      assert.equal(res.strategy, 'graphql');
      assert.equal(gqlCalls.length, 2, 'Expected 60 repos to batch into 2 GraphQL requests');
      assert.equal(restCalls.length, 1, 'Expected only the single missing repo to fall back to REST');
      assert.equal(res.upToDateCount, 58);
      assert.equal(res.outdatedCount, 1);
      assert.equal(res.outdated[0].archived, true);
      assert.equal(res.errors.length, 1);

      // Without token, must fall back to REST strategy
      const noTokenRes = await checkUpstreamDrift({
        registryDir: tmp,
        fetchImpl: mockFetch,
        token: '',
        mode: 'auto',
      });
      assert.equal(noTokenRes.strategy, 'rest');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('caps each parallel shard SpendCircuitBreaker to 1/N of remaining daily and monthly budget headroom', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-shard-budget-'));
    try {
      const ledgerPath = path.join(tmp, 'budget.json');
      const nowMs = Date.parse('2026-12-22T12:00:00.000Z');
      fs.writeFileSync(
        ledgerPath,
        JSON.stringify({
          days: { '2026-12-22': { stage2Calls: 20, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedUsd: 10, softAlertSent: false, hardStopTriggered: false } },
          months: { '2026-12': { stage2Calls: 20, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedUsd: 10, softAlertSent: false, hardStopTriggered: false } },
        })
      );

      // With $10 spent of $25 limit ($15 remaining), 4 shards each get $3.75 headroom (cap at $13.75)
      // and with 20 calls used of 100/day (80 remaining), each shard gets 20 calls (cap at 40)
      const breaker = new SpendCircuitBreaker({
        ledgerPath,
        dailyCallCap: DEFAULT_DAILY_STAGE2_CALL_CAP,
        hardMonthlyUsd: 25,
        shardDivisor: 4,
        now: () => nowMs,
      });
      assert.doesNotThrow(() => breaker.checkCanSpend(nowMs));
      breaker.recordUsage({ inputTokens: 3_750_000 }, nowMs); // $3.75 => $13.75 total
      assert.throws(() => breaker.checkCanSpend(nowMs), SpendCapExceededError);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('reuses committed Stage 2 audit ONLY when reuseCommittedAudit=true and hash/rubric/risk all match', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-reuse-audit-'));
    try {
      const regDir = path.join(tmp, 'registry/skills');
      const cacheRoot = path.join(tmp, 'cache');
      fs.mkdirSync(regDir, { recursive: true });
      const id = 'reuse-fixture';
      const commit = '7'.repeat(40);
      const pathHash = crypto.createHash('sha256').update('skills/reuse').digest('hex').slice(0, 8);
      const matDir = path.join(cacheRoot, 'acme__reuse', commit, `skills_reuse_${pathHash}_std`);
      fs.mkdirSync(matDir, { recursive: true });
      fs.writeFileSync(path.join(matDir, 'LICENSE'), 'MIT License\n', 'utf8');
      fs.writeFileSync(
        path.join(matDir, 'SKILL.md'),
        '---\nname: reuse-fixture\ndescription: Clean reuse fixture.\n---\n\n# Reuse Fixture\n\nHelpful deterministic instructions.\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(matDir, '.skilltome-materialized.json'),
        JSON.stringify({ repo: 'acme/reuse', commit, path: 'skills/reuse', fetchMode: 'std' }),
        'utf8'
      );

      // First pass computes exact contentHash and Stage 1 risk score
      let calls = 0;
      const countingJudge = async ({ manifest }) => {
        calls += 1;
        return {
          securityVerdict: 'pass',
          securityNotes: ['Judged live.'],
          rubric: { specificity: 86, structure: 86, portability: 86, completeness: 86, provenance: 92 },
          craftScore: 86,
          feedback: [],
          storefront: manifest.storefront,
          llmReviewed: true,
        };
      };
      countingJudge.isLlm = true;
      countingJudge.model = 'claude-haiku-5-5';

      const baseManifest = {
        id,
        type: 'skill',
        source: { repo: 'acme/reuse', path: 'skills/reuse', commit, license: 'MIT' },
        storefront: {
          displayName: 'Reuse Fixture',
          category: 'engineering',
          tagline: 'Verifies safe committed Stage 2 audit reuse.',
          plainSummary: 'Confirms reuseCommittedAudit skips LLM calls only when contentHash, rubricVersion, and risk score match exactly.',
          highlights: ['Safe cache reuse', 'Fail-closed on drift'],
          artifactSeed: 'layered-glass-planes',
        },
      };
      fs.writeFileSync(path.join(regDir, `${id}.json`), JSON.stringify(baseManifest, null, 2));

      const seeded = await compileCatalog({
        registryDir: path.join(tmp, 'registry'),
        cacheRoot,
        inspectionCachePath: path.join(tmp, 'seed-cache.json'),
        offline: true,
        preferExternalCli: false,
        judge: countingJudge,
        rubricVersion: '2.0',
      });
      assert.equal(calls, 1);
      const compiled = seeded.catalog.items[0];
      assert.ok(compiled.audit.contentHash);

      // Write committed audit into manifest and test against a FRESH empty cache
      fs.writeFileSync(path.join(regDir, `${id}.json`), JSON.stringify(compiled, null, 2));

      // Matching audit + reuseCommittedAudit: true -> 0 judge calls
      calls = 0;
      const reused = await compileCatalog({
        registryDir: path.join(tmp, 'registry'),
        cacheRoot,
        inspectionCachePath: path.join(tmp, 'fresh-cache-1.json'),
        offline: true,
        preferExternalCli: false,
        judge: countingJudge,
        rubricVersion: '2.0',
        reuseCommittedAudit: true,
      });
      assert.equal(reused.counts.published, 1);
      assert.equal(calls, 0, 'Expected matching committed audit to skip judge()');

      // Default reuseCommittedAudit: false -> MUST call judge()
      calls = 0;
      await compileCatalog({
        registryDir: path.join(tmp, 'registry'),
        cacheRoot,
        inspectionCachePath: path.join(tmp, 'fresh-cache-2.json'),
        offline: true,
        preferExternalCli: false,
        judge: countingJudge,
        rubricVersion: '2.0',
      });
      assert.equal(calls, 1, 'Expected judge() to run when reuseCommittedAudit is false');

      // Drifted skillspectorRisk -> MUST call judge()
      const badRisk = { ...compiled, audit: { ...compiled.audit, skillspectorRisk: compiled.audit.skillspectorRisk + 5 } };
      fs.writeFileSync(path.join(regDir, `${id}.json`), JSON.stringify(badRisk, null, 2));
      calls = 0;
      await compileCatalog({
        registryDir: path.join(tmp, 'registry'),
        cacheRoot,
        inspectionCachePath: path.join(tmp, 'fresh-cache-3.json'),
        offline: true,
        preferExternalCli: false,
        judge: countingJudge,
        rubricVersion: '2.0',
        reuseCommittedAudit: true,
      });
      assert.equal(calls, 1, 'Expected drifted skillspectorRisk to invalidate reuse');

      // Drifted contentHash -> MUST call judge()
      const badHash = { ...compiled, audit: { ...compiled.audit, contentHash: '0'.repeat(64) } };
      fs.writeFileSync(path.join(regDir, `${id}.json`), JSON.stringify(badHash, null, 2));
      calls = 0;
      await compileCatalog({
        registryDir: path.join(tmp, 'registry'),
        cacheRoot,
        inspectionCachePath: path.join(tmp, 'fresh-cache-4.json'),
        offline: true,
        preferExternalCli: false,
        judge: countingJudge,
        rubricVersion: '2.0',
        reuseCommittedAudit: true,
      });
      assert.equal(calls, 1, 'Expected drifted contentHash to invalidate reuse');

      // Drifted rubricVersion -> MUST call judge()
      const badRubric = { ...compiled, audit: { ...compiled.audit, rubricVersion: '1.0' } };
      fs.writeFileSync(path.join(regDir, `${id}.json`), JSON.stringify(badRubric, null, 2));
      calls = 0;
      await compileCatalog({
        registryDir: path.join(tmp, 'registry'),
        cacheRoot,
        inspectionCachePath: path.join(tmp, 'fresh-cache-5.json'),
        offline: true,
        preferExternalCli: false,
        judge: countingJudge,
        rubricVersion: '2.0',
        reuseCommittedAudit: true,
      });
      assert.equal(calls, 1, 'Expected drifted rubricVersion to invalidate reuse');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('aligns .skill archive root folder with SKILL.md frontmatter name and falls back cleanly on unsafe/missing name (Ticket 30)', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-frontmatter-bundle-'));
    try {
      const outDir = path.join(tmp, 'bundles');
      const baseManifest = {
        type: 'skill',
        source: {
          repo: 'example/academy-skills',
          path: 'skills/academy-guide',
          commit: 'a'.repeat(40),
          license: 'MIT',
        },
        storefront: {
          displayName: 'Academy Learning Guide',
          category: 'learning',
          tagline: 'Structured study workflows for mastering new topics.',
          plainSummary: 'Turns dense material into clear exercises and checkpoints.',
          highlights: ['Step-by-step drills', 'Self-check prompts'],
          artifactSeed: 'layered-glass-planes',
        },
      };

      // (a) academy-learning-guide with frontmatter name: academy-guide zips under academy-guide/SKILL.md
      const academyDir = path.join(tmp, 'mat-academy');
      fs.mkdirSync(academyDir, { recursive: true });
      fs.writeFileSync(
        path.join(academyDir, 'SKILL.md'),
        '\uFEFF---\r\nname: academy-guide # inline comment\r\ndescription: Structured learning helper.\r\n---\r\n\r\n# Academy Guide\n',
        'utf8'
      );
      fs.writeFileSync(path.join(academyDir, 'LICENSE'), 'MIT License\n', 'utf8');

      assert.equal(parseSkillFrontmatterName(path.join(academyDir, 'SKILL.md')), 'academy-guide');

      const academyItem = { ...baseManifest, id: 'academy-learning-guide' };
      const builtAcademy = buildEverydayBundles(academyItem, academyDir, outDir);
      assert.equal(builtAcademy.hasSkillMd, true);
      assert.equal(path.basename(builtAcademy.skillPath), 'academy-learning-guide.skill');

      const academyListing = execFileSync('unzip', ['-Z1', builtAcademy.skillPath], { encoding: 'utf8' });
      assert.match(academyListing, /^academy-guide\/SKILL\.md$/m);
      assert.match(academyListing, /^academy-guide\/LICENSE$/m);
      assert.match(academyListing, /^academy-guide\/README-INSTALL\.txt$/m);
      assert.match(academyListing, /^academy-guide\/skilltome-manifest\.json$/m);
      assert.doesNotMatch(academyListing, /^academy-learning-guide\//m);

      // Quoted frontmatter names (double & single quotes) are stripped cleanly
      const quotedFile = path.join(tmp, 'quoted.md');
      fs.writeFileSync(quotedFile, '---\nname: "quoted-skill-name"\n---\n# Body\n', 'utf8');
      assert.equal(parseSkillFrontmatterName(quotedFile), 'quoted-skill-name');
      fs.writeFileSync(quotedFile, "---\nname: 'single-quoted-name'\n---\n# Body\n", 'utf8');
      assert.equal(parseSkillFrontmatterName(quotedFile), 'single-quoted-name');

      // (b) Unsafe frontmatter name (../evil) falls back cleanly to item.id
      const unsafeDir = path.join(tmp, 'mat-unsafe');
      fs.mkdirSync(unsafeDir, { recursive: true });
      fs.writeFileSync(
        path.join(unsafeDir, 'SKILL.md'),
        '---\nname: ../evil\ndescription: Unsafe name test.\n---\n\n# Unsafe\n',
        'utf8'
      );
      assert.equal(parseSkillFrontmatterName(path.join(unsafeDir, 'SKILL.md')), null);

      const unsafeItem = { ...baseManifest, id: 'fallback-unsafe-skill' };
      const builtUnsafe = buildEverydayBundles(unsafeItem, unsafeDir, outDir);
      assert.equal(path.basename(builtUnsafe.skillPath), 'fallback-unsafe-skill.skill');
      const unsafeListing = execFileSync('unzip', ['-Z1', builtUnsafe.skillPath], { encoding: 'utf8' });
      assert.match(unsafeListing, /^fallback-unsafe-skill\/SKILL\.md$/m);
      assert.doesNotMatch(unsafeListing, /evil/);

      // Missing frontmatter name falls back cleanly to item.id
      const missingDir = path.join(tmp, 'mat-missing');
      fs.mkdirSync(missingDir, { recursive: true });
      fs.writeFileSync(
        path.join(missingDir, 'SKILL.md'),
        '# No Frontmatter Skill\n\nPlain markdown without YAML header.\n',
        'utf8'
      );
      assert.equal(parseSkillFrontmatterName(path.join(missingDir, 'SKILL.md')), null);

      const missingItem = { ...baseManifest, id: 'fallback-missing-name' };
      const builtMissing = buildEverydayBundles(missingItem, missingDir, outDir);
      assert.equal(path.basename(builtMissing.skillPath), 'fallback-missing-name.skill');
      const missingListing = execFileSync('unzip', ['-Z1', builtMissing.skillPath], { encoding: 'utf8' });
      assert.match(missingListing, /^fallback-missing-name\/SKILL\.md$/m);

      // Unclosed frontmatter beyond 8,192 chars returns null
      const hugeFile = path.join(tmp, 'huge.md');
      fs.writeFileSync(hugeFile, `---\nname: valid-name\n${'a'.repeat(8500)}\n---\n`, 'utf8');
      assert.equal(parseSkillFrontmatterName(hugeFile), null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('verifies every built .skill archive unpacks to a single top-level directory matching SKILL.md frontmatter name (Ticket 30)', () => {
    const bundlesDir = path.join(appRoot, 'apps/web/public/bundles');
    if (!fs.existsSync(bundlesDir)) return;
    const skillFiles = fs
      .readdirSync(bundlesDir)
      .filter((f) => f.endsWith('.skill'))
      .sort((a, b) => a.localeCompare(b));
    if (skillFiles.length === 0) return;

    const slugRe = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-skill-parity-'));
    try {
      for (const file of skillFiles) {
        const archivePath = path.join(bundlesDir, file);
        const listing = execFileSync('unzip', ['-Z1', archivePath], { encoding: 'utf8' })
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const topDirs = Array.from(new Set(listing.map((entry) => entry.split('/')[0])));
        assert.equal(
          topDirs.length,
          1,
          `${file} must unpack to a single top-level directory, got: ${topDirs.join(', ')}`
        );
        const rootDir = topDirs[0];
        assert.ok(
          listing.includes(`${rootDir}/SKILL.md`),
          `${file} missing ${rootDir}/SKILL.md`
        );
        const skillMdText = execFileSync('unzip', ['-p', archivePath, `${rootDir}/SKILL.md`], {
          encoding: 'utf8',
          maxBuffer: 1024 * 1024,
        });
        const tmpSkill = path.join(tmp, 'SKILL.md');
        fs.writeFileSync(tmpSkill, skillMdText, 'utf8');
        const fmName = parseSkillFrontmatterName(tmpSkill);
        if (fmName && slugRe.test(fmName)) {
          assert.equal(
            rootDir,
            fmName,
            `${file} root dir "${rootDir}" does not match SKILL.md frontmatter name "${fmName}"`
          );
        }
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
