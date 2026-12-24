import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { loadRegistryManifests } from '@skilltome/catalog';
import { detectPermissiveLicenseFromText, formatDiscoveryPrBody, runDiscovery } from '../src/crawler.js';
import { fetchOfficialMcpRegistryCandidates } from '../src/mcp-registry.js';

function writeHighCraftSkill(dir, name) {
  fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    [
      '---',
      `name: ${name}`,
      'description: Concrete, structured workflow for repeatable everyday output.',
      '---',
      '',
      `# ${name}`,
      '',
      '## When to use',
      'Use when turning unstructured notes into a verified visual deliverable.',
      '',
      '## Step-by-step workflow',
      '1. Inspect the source inputs and confirm target constraints.',
      '2. Build a concise outline with concrete sections and edge cases.',
      '3. Verify every section against the checklist below before finishing.',
      '',
      '## Checklist',
      '- [ ] Clear visual hierarchy and readable spacing',
      '- [ ] Concrete examples included instead of vague advice',
      '- [ ] Verified output works across light and dark themes',
      '- [ ] Zero unverified claims or placeholder text left behind',
      '',
      '```md',
      'Example output block with deterministic structure and clear takeaways.',
      '```',
      '',
      'Additional guidance: keep every deliverable concise, verifiable, and grounded in the real project context so collaborators can adopt it immediately without manual cleanup. Confirm accessibility, responsive breakpoints, and plain-English labels across every screen before handing off.',
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(path.join(dir, 'LICENSE'), 'MIT License\nPermission is hereby granted, free of charge.\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'references/guide.md'), '# Reference Guide\nConcrete checklist details.\n', 'utf8');
}

function writeLowCraftSlop(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    'Act as an expert. You are a helpful assistant. Always do your best and write clean maintainable code.',
    'utf8'
  );
}

describe('@skilltome/crawler discovery pipeline', () => {
  it('detects upstream SHA updates and new high-craft skills without duplicating existing manifests, and rejects slop & proprietary paths', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-crawler-test-'));
    try {
      const registryDir = path.join(tmp, 'registry');
      const fixturesDir = path.join(tmp, 'fixtures');
      fs.mkdirSync(path.join(registryDir, 'skills'), { recursive: true });

      const OLD_SHA = '1'.repeat(40);
      const NEW_SHA = '2'.repeat(40);

      // Existing pinned manifest (older commit)
      const existingManifest = {
        id: 'existing-studio',
        type: 'skill',
        source: {
          repo: 'example/skills',
          path: 'skills/existing-studio',
          commit: OLD_SHA,
          license: 'MIT',
        },
        storefront: {
          displayName: 'Existing Studio',
          category: 'design',
          tagline: 'Existing verified design workflow ready for updates.',
          highlights: ['Clean layouts', 'Verified'],
          artifactSeed: 'layered-glass-planes',
        },
      };
      fs.writeFileSync(
        path.join(registryDir, 'skills/existing-studio.json'),
        JSON.stringify(existingManifest, null, 2),
        'utf8'
      );

      // Prepare materialized fixture directories
      const existingUpdatedDir = path.join(fixturesDir, 'existing-studio');
      const newGoodDir = path.join(fixturesDir, 'fresh-video-editor');
      const newSlopDir = path.join(fixturesDir, 'generic-slop');
      writeHighCraftSkill(existingUpdatedDir, 'existing-studio');
      writeHighCraftSkill(newGoodDir, 'fresh-video-editor');
      writeLowCraftSlop(newSlopDir);

      const mockGithub = {
        async getHeadCommit(repo) {
          if (repo === 'example/skills') return { sha: NEW_SHA, branch: 'main', license: 'MIT' };
          if (repo === 'anthropics/skills') return { sha: NEW_SHA, branch: 'main', license: 'Apache-2.0' };
          throw new Error(`Unexpected repo ${repo}`);
        },
        async listSubdirs(repo) {
          if (repo === 'example/skills') {
            return [
              'skills/existing-studio', // already registered -> must NOT duplicate
              'skills/fresh-video-editor', // new high-craft -> should add
              'skills/generic-slop', // <70 craft -> should withhold/skip
            ];
          }
          if (repo === 'anthropics/skills') {
            return ['skills/docx']; // proprietary -> must block
          }
          return [];
        },
      };

      const mockMaterialize = async (manifest) => {
        if (manifest.source.path === 'skills/existing-studio') return { dirPath: existingUpdatedDir };
        if (manifest.source.path === 'skills/fresh-video-editor') return { dirPath: newGoodDir };
        if (manifest.source.path === 'skills/generic-slop') return { dirPath: newSlopDir };
        throw new Error(`Unexpected path ${manifest.source.path}`);
      };

      const sourcesConfig = {
        sources: [
          { repo: 'example/skills', defaultLicense: 'MIT', type: 'skill', scanDir: 'skills', excludePaths: [] },
          { repo: 'anthropics/skills', defaultLicense: 'Apache-2.0', type: 'skill', scanDir: 'skills', excludePaths: [] },
        ],
      };

      // Dry-run mode: detects update + addition without writing files
      const dryReport = await runDiscovery({
        registryDir,
        sourcesConfig,
        github: mockGithub,
        materialize: mockMaterialize,
        cacheRoot: path.join(tmp, 'cache'),
        preferExternalCli: false,
        dryRun: true,
      });

      assert.equal(dryReport.dryRun, true);
      assert.equal(dryReport.hasChanges, true);
      assert.equal(dryReport.updates.length, 1);
      assert.equal(dryReport.updates[0].id, 'existing-studio');
      assert.equal(dryReport.updates[0].nextCommit, NEW_SHA);

      assert.equal(dryReport.additions.length, 1);
      assert.equal(dryReport.additions[0].id, 'fresh-video-editor');

      // Slop and proprietary docx should be skipped
      assert.ok(dryReport.skipped.some((s) => s.id === 'generic-slop'));
      assert.ok(dryReport.skipped.some((s) => s.id === 'skills/docx' && /proprietary/i.test(s.reason)));

      // Dry run must NOT write the new manifest to disk
      assert.equal(fs.existsSync(path.join(registryDir, 'skills/fresh-video-editor.json')), false);

      const prBody = formatDiscoveryPrBody(dryReport);
      assert.match(prBody, /Skilltome Scheduled Discovery Report/);
      assert.match(prBody, /existing-studio/);
      assert.match(prBody, /fresh-video-editor/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('discovers permissive GitHub MCP servers from Official MCP Registry while skipping non-GitHub or GPL repos', async () => {
    const mockFetch = async () => ({
      ok: true,
      json: async () => ({
        servers: [
          {
            server: {
              name: 'io.example/good-mcp',
              title: 'Good MCP',
              description: 'Helpful read-only calendar server for everyday users.',
              repository: { url: 'https://github.com/example/good-mcp.git' },
            },
            _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } },
          },
          {
            server: {
              name: 'io.example/no-gh',
              description: 'Closed remote service without GitHub source.',
              repository: { url: 'https://gitlab.com/example/closed-mcp' },
            },
            _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } },
          },
          {
            server: {
              name: 'io.example/gpl-mcp',
              description: 'GPL server that must be excluded.',
              repository: { url: 'https://github.com/example/gpl-mcp' },
            },
            _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } },
          },
          {
            server: {
              name: 'io.example/old-good',
              description: 'Older version should be skipped.',
              repository: { url: 'https://github.com/example/old-mcp' },
            },
            _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: false } },
          },
        ],
      }),
    });

    const parsed = await fetchOfficialMcpRegistryCandidates({ fetchImpl: mockFetch, maxCandidates: 10 });
    assert.equal(parsed.length, 2);
    assert.deepEqual(
      parsed.map((c) => c.repo),
      ['example/good-mcp', 'example/gpl-mcp']
    );

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-mcp-reg-'));
    try {
      const registryDir = path.join(tmp, 'registry');
      const goodDir = path.join(tmp, 'good-mcp');
      fs.mkdirSync(registryDir, { recursive: true });
      writeHighCraftSkill(goodDir, 'good-mcp');
      fs.writeFileSync(
        path.join(goodDir, 'server.json'),
        JSON.stringify(
          {
            name: 'io.example/good-mcp',
            version: '1.0.0',
            packages: [{ registryType: 'npm', identifier: '@example/good-mcp', version: '1.0.0' }],
          },
          null,
          2
        ),
        'utf8'
      );

      const report = await runDiscovery({
        registryDir,
        sourcesConfig: { mcpRegistry: { enabled: true, maxCandidates: 10 }, sources: [] },
        mcpRegistryFetcher: async () => parsed,
        github: {
          async getHeadCommit(repo) {
            if (repo === 'example/good-mcp') return { sha: '3'.repeat(40), branch: 'main', license: 'MIT' };
            return { sha: '4'.repeat(40), branch: 'main', license: 'GPL-3.0' };
          },
          async listSubdirs() {
            return [];
          },
        },
        materialize: async () => ({ dirPath: goodDir }),
        cacheRoot: path.join(tmp, 'cache'),
        preferExternalCli: false,
        dryRun: true,
      });

      assert.equal(report.additions.length, 1);
      assert.equal(report.additions[0].repo, 'example/good-mcp');
      assert.ok(report.skipped.some((s) => s.id === 'gpl-mcp' && /license/i.test(s.reason)));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('detects standard zlib license text as Zlib and returns null for copyleft/proprietary text', () => {
    const zlibText = [
      'zlib License',
      '(C) 2026 Contributors',
      "This software is provided 'as-is', without any express or implied",
      'warranty. In no event will the authors be held liable for any damages',
    ].join('\n');
    assert.equal(detectPermissiveLicenseFromText(zlibText), 'Zlib');
    assert.equal(detectPermissiveLicenseFromText('GNU General Public License v3.0'), null);
    assert.equal(detectPermissiveLicenseFromText('All rights reserved. Proprietary.'), null);
  });

  it('skips remote-mcp updates, untouched monorepo subdirs, and halts cleanly at maxEvaluations', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-crawler-bounds-'));
    try {
      const registryDir = path.join(tmp, 'registry');
      const fixturesDir = path.join(tmp, 'fixtures');
      fs.mkdirSync(path.join(registryDir, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(registryDir, 'mcps'), { recursive: true });
      const goodDir = path.join(fixturesDir, 'good');
      writeHighCraftSkill(goodDir, 'good');

      fs.writeFileSync(
        path.join(registryDir, 'mcps/hosted-demo.json'),
        JSON.stringify({
          id: 'hosted-demo',
          type: 'mcp',
          source: {
            kind: 'remote-mcp',
            vendor: 'Acme',
            namespace: 'com.acme/mcp',
            remoteUrl: 'https://mcp.acme.com/mcp',
            authMode: 'none',
          },
          storefront: {
            displayName: 'Hosted Demo',
            category: 'automation',
            tagline: 'Remote MCP entry that has no git repo to update.',
            highlights: ['Hosted', 'No install'],
            artifactSeed: 'frosted-orb-ring',
          },
        }),
        'utf8'
      );

      fs.writeFileSync(
        path.join(registryDir, 'skills/untouched-skill.json'),
        JSON.stringify({
          id: 'untouched-skill',
          type: 'skill',
          source: { repo: 'example/mono', path: 'skills/untouched', commit: '1'.repeat(40), license: 'MIT' },
          storefront: {
            displayName: 'Untouched Skill',
            category: 'everyday',
            tagline: 'Should be skipped when only an unrelated subdir changed.',
            highlights: ['Clean', 'Pinned'],
            artifactSeed: 'layered-glass-planes',
          },
        }),
        'utf8'
      );

      let materializeCalls = 0;
      let judgeCalls = 0;
      let compareCalls = 0;

      const report = await runDiscovery({
        registryDir,
        sourcesConfig: {
          sources: [{ repo: 'example/mono', defaultLicense: 'MIT', type: 'skill', scanDir: 'skills', excludePaths: [] }],
        },
        github: {
          async getHeadCommit() {
            return { sha: '2'.repeat(40), branch: 'main', license: 'MIT' };
          },
          async listSubdirs() {
            return ['skills/new-one', 'skills/new-two'];
          },
          async compareCommits() {
            compareCalls += 1;
            return { files: [{ filename: 'skills/unrelated/SKILL.md' }], status: 'ahead', truncated: false };
          },
        },
        materialize: async () => {
          materializeCalls += 1;
          return { dirPath: goodDir };
        },
        judge: async ({ manifest }) => {
          judgeCalls += 1;
          return {
            securityVerdict: 'pass',
            rubric: { specificity: 80, structure: 80, portability: 80, completeness: 80, provenance: 80 },
            craftScore: 80,
            storefront: manifest.storefront,
          };
        },
        cacheRoot: path.join(tmp, 'cache'),
        preferExternalCli: false,
        maxEvaluations: 1,
        dryRun: true,
      });

      assert.equal(compareCalls, 1);
      assert.equal(materializeCalls, 1, 'Untouched subdir must not materialize; only 1 new candidate should run before maxEvaluations=1');
      assert.equal(judgeCalls, 1);
      assert.equal(report.evaluations, 1);
      assert.equal(report.runtimeHalted, true);
      assert.ok(report.skipped.some((s) => s.id === 'untouched-skill' && /untouched/i.test(s.reason)));
      assert.ok(report.skipped.some((s) => s.kind === 'runtime' && /maxEvaluations/i.test(s.reason)));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('never re-adds listings in removedListings from any git channel, while sibling paths stay discoverable', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-crawler-removed-'));
    try {
      const registryDir = path.join(tmp, 'registry');
      fs.mkdirSync(path.join(registryDir, 'skills'), { recursive: true });
      const skillDir = path.join(tmp, 'fixture');
      writeHighCraftSkill(skillDir, 'good-skill');
      const SHA = '3'.repeat(40);
      const removed = (id, repo, p) => ({ id, repo, path: p, removedOn: '2026-12-24', reason: 'Below the bar' });

      const run = (removedListings) =>
        runDiscovery({
          registryDir,
          github: {
            getHeadCommit: async () => ({ sha: SHA, branch: 'main', license: 'MIT' }),
            listSubdirs: async () => ['skills/dropped', 'skills/dropped-sibling'],
          },
          sourcesConfig: {
            removedListings,
            mcpRegistry: { enabled: true },
            marketplaces: [{}],
            viralScouts: {},
            sources: [{ repo: 'example/skills', defaultLicense: 'MIT', type: 'skill', scanDir: 'skills' }],
          },
          mcpRegistryFetcher: async () => [{ id: 'mcp-dropped', repo: 'acme/mcp', path: '' }],
          marketplaceFetcher: async () => [
            { id: 'plugin-dropped', type: 'plugin', repo: 'Acme/Plugins', path: 'plugins/dropped', commit: SHA, license: 'MIT' },
          ],
          viralScoutRunner: async () => [
            { id: 'viral-dropped', type: 'skill', repo: 'acme/viral', path: '', license: 'MIT', velocity7d: 9, stars: 90 },
          ],
          materialize: async () => ({ dirPath: skillDir }),
          cacheRoot: path.join(tmp, 'cache'),
          preferExternalCli: false,
          mode: 'all',
          dryRun: true,
        });
      const sources = (r) => r.additions.map((a) => `${a.repo}:${a.path}`.toLowerCase()).sort();

      const before = await run([]);
      assert.deepEqual(sources(before), [
        'acme/plugins:plugins/dropped',
        'acme/viral:',
        'example/skills:skills/dropped',
        'example/skills:skills/dropped-sibling',
      ]);
      // The fixture is not an MCP server, so this one reaches inspection and is rejected there.
      assert.match(before.skipped.find((s) => s.id === 'mcp-dropped').reason, /^reject/);

      const after = await run([
        removed('dropped', 'Example/Skills', 'skills/dropped'),
        removed('mcp-dropped', 'acme/mcp', ''),
        removed('plugin-dropped', 'acme/plugins', 'plugins/dropped'),
        removed('viral-dropped', 'acme/viral', ''),
      ]);
      assert.deepEqual(sources(after), ['example/skills:skills/dropped-sibling']);
      assert.deepEqual(
        after.skipped.filter((s) => s.kind === 'removed').map((s) => s.id).sort(),
        ['dropped', 'mcp-dropped', 'plugin-dropped', 'viral-dropped']
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('keeps removedListings well-formed and out of the registry', () => {
    const root = path.resolve(import.meta.dirname, '../../..');
    const { removedListings } = JSON.parse(
      fs.readFileSync(path.join(root, 'packages/crawler/src/sources.json'), 'utf8')
    );
    const key = (repo, p) => `${repo.toLowerCase()}::${p || ''}`;
    const published = new Set(
      loadRegistryManifests(path.join(root, 'registry'))
        .filter((e) => e.manifest.source?.repo)
        .map((e) => key(e.manifest.source.repo, e.manifest.source.path))
    );
    assert.ok(removedListings.length > 0);
    for (const r of removedListings) {
      assert.match(r.repo, /^[\w.-]+\/[\w.-]+$/);
      assert.equal(typeof r.path, 'string');
      assert.ok(r.id && r.reason);
      assert.match(r.removedOn, /^\d{4}-\d{2}-\d{2}$/);
      assert.equal(published.has(key(r.repo, r.path)), false, `${r.id} is both listed and in removedListings`);
    }
  });

  it('loads the PR validation modules without installed packages', () => {
    // The discovery open_pr job runs these from a bare checkout, with no node_modules.
    const root = path.resolve(import.meta.dirname, '../../..');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-open-pr-'));
    try {
      const workflow = fs.readFileSync(path.join(root, '.github/workflows/discover-catalog.yml'), 'utf8');
      const openPr = workflow.slice(workflow.indexOf('\n  open_pr:'), workflow.indexOf('\n  ops_alert:'));
      const modules = [...openPr.matchAll(/from "(\.\/packages\/[^"]+)"/g)].map((m) => m[1]);
      assert.ok(modules.length >= 3, `Expected the open_pr imports, got ${modules.join(', ')}`);
      fs.copyFileSync(path.join(root, 'package.json'), path.join(tmp, 'package.json'));
      for (const pkg of ['schema', 'crawler']) {
        fs.cpSync(path.join(root, 'packages', pkg, 'src'), path.join(tmp, 'packages', pkg, 'src'), { recursive: true });
        fs.copyFileSync(path.join(root, 'packages', pkg, 'package.json'), path.join(tmp, 'packages', pkg, 'package.json'));
      }
      const script = modules.map((m) => `await import(${JSON.stringify(m)});`).join('\n');
      execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: tmp, stdio: 'pipe' });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
