import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { formatDiscoveryPrBody, runDiscovery } from '../src/crawler.js';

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
});
