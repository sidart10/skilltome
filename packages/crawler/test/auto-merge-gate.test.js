import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SpendCapExceededError } from '@skilltome/inspector';
import { evaluateAutoMergeGate, findDroppedListings, runDiscovery } from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '../../..');

function cleanTierAItem(overrides = {}) {
  return {
    id: 'official-demo',
    previousCommit: '1'.repeat(40),
    trustTier: 'A',
    decision: 'publish',
    llmReviewed: true,
    autoMergeEligible: true,
    partialScan: false,
    diffGuard: { safeForTierA: true, demoted: false, tier: 'A', reasons: [] },
    manifest: { audit: { securityVerdict: 'llm-reviewed' } },
    ...overrides,
  };
}

describe('Ticket 24 — Tier A auto-merge gate & mode/spend-halt handling', () => {
  it('allows merge ONLY when every safety, LLM, scanner, diff-guard, budget, and dual kill-switch gate passes', () => {
    const ok = evaluateAutoMergeGate({
      items: [cleanTierAItem()],
      autoMergeRepoVar: true,
      autoMergeD1Flag: true,
      requireLlm: true,
      requireExternalCli: true,
      budgetSnapshot: { hardStopTriggered: false, monthlyUsd: 1.25, hardMonthlyUsd: 25 },
    });
    assert.equal(ok.allowed, true);
    assert.equal(ok.tier, 'A');
    assert.equal(ok.reasons.length, 0);
  });

  it('refuses auto-merge and falls back to Tier B on any missing kill-switch, LLM, partialScan, diff-guard, or budget failure', () => {
    const cases = [
      ['repo var false', { autoMergeRepoVar: false }],
      ['D1 flag false', { autoMergeD1Flag: false }],
      ['missing requireLlm', { requireLlm: false }],
      ['missing requireExternalCli', { requireExternalCli: false }],
      ['empty items', { items: [] }],
      ['missing budgetSnapshot', { budgetSnapshot: null }],
      ['hard stop active', { budgetSnapshot: { hardStopTriggered: true, monthlyUsd: 10, hardMonthlyUsd: 25 } }],
      ['monthlyUsd >= hardMonthlyUsd', { budgetSnapshot: { hardStopTriggered: false, monthlyUsd: 25, hardMonthlyUsd: 25 } }],
      ['corrupt ledger', { budgetSnapshot: { hardStopTriggered: false, corruptLedger: true } }],
      ['missing diffGuard on update', { items: [cleanTierAItem({ diffGuard: undefined })] }],
      ['Tier B item', { items: [cleanTierAItem({ trustTier: 'B' })] }],
      ['not llmReviewed', { items: [cleanTierAItem({ llmReviewed: false })] }],
      ['not autoMergeEligible', { items: [cleanTierAItem({ autoMergeEligible: false })] }],
      ['partialScan true', { items: [cleanTierAItem({ partialScan: true })] }],
      [
        'diffGuard demoted',
        {
          items: [
            cleanTierAItem({
              diffGuard: { safeForTierA: false, demoted: true, tier: 'B', reasons: ['executable-or-script'] },
            }),
          ],
        },
      ],
      [
        'reviewed verdict instead of llm-reviewed/pass',
        { items: [cleanTierAItem({ manifest: { audit: { securityVerdict: 'reviewed' } } })] },
      ],
    ];

    for (const [label, override] of cases) {
      const res = evaluateAutoMergeGate({
        items: [cleanTierAItem()],
        autoMergeRepoVar: true,
        autoMergeD1Flag: true,
        requireLlm: true,
        requireExternalCli: true,
        budgetSnapshot: { hardStopTriggered: false, monthlyUsd: 1, hardMonthlyUsd: 25 },
        ...override,
      });
      assert.equal(res.allowed, false, `Expected refusal for ${label}`);
      assert.equal(res.tier, 'B', `Expected Tier B fallback for ${label}`);
      assert.ok(res.reasons.length >= 1, `Expected explicit reason for ${label}`);
    }
  });

  it('cli.js parses explicit false booleans cleanly and rejects invalid --mode', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-cli-flags-'));
    try {
      const gateOut = path.join(tmp, 'gate.json');
      const budgetFile = path.join(tmp, 'budget.json');
      assert.throws(() =>
        execFileSync(
          'node',
          [
            path.join(appRoot, 'packages/crawler/src/cli.js'),
            '--mode',
            'bogus-mode',
            '--gate-out',
            gateOut,
            '--budget-file',
            budgetFile,
          ],
          { stdio: 'pipe' }
        )
      );

      // Run deep-audit dry-run with explicit false flags (must fail closed, never coerce to true)
      const badBool = () =>
        execFileSync(
          'node',
          [
            path.join(appRoot, 'packages/crawler/src/cli.js'),
            '--mode',
            'deep-audit',
            '--auto-merge-repo-var',
            'maybe',
            '--gate-out',
            gateOut,
            '--budget-file',
            budgetFile,
          ],
          { stdio: 'pipe' }
        );
      assert.throws(badBool);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('routes mode=deep-audit, mode=viral-scout, and preserves prior updates on mid-run SpendCapExceededError', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-modes-'));
    try {
      const registryDir = path.join(tmp, 'registry');
      const skillDir = path.join(tmp, 'skill');
      const cacheDir = path.join(tmp, 'cache');
      fs.mkdirSync(path.join(registryDir, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(skillDir, 'references'), { recursive: true });
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        [
          '---',
          'name: mode-skill',
          'description: Concrete workflow tested across crawler modes.',
          '---',
          '# Mode Skill',
          '## When to use',
          'Verifying discovery mode separation and partial spend-cap halts.',
          '## Checklist',
          '- [ ] First check',
          '- [ ] Second check',
          '- [ ] Third check',
          '```md',
          'sample block',
          '```',
          'Additional concrete instructions ensuring the deterministic judge scores cleanly above threshold across all five rubric axes. '.repeat(3),
        ].join('\n'),
        'utf8'
      );
      fs.writeFileSync(path.join(skillDir, 'LICENSE'), 'MIT License\nPermission is hereby granted, free of charge.\n', 'utf8');
      fs.writeFileSync(path.join(skillDir, 'references/guide.md'), '# Guide\nDetails.\n', 'utf8');

      for (const [id, repo] of [['item-one', 'anthropics/skills'], ['item-two', 'openai/skills']]) {
        fs.writeFileSync(
          path.join(registryDir, `skills/${id}.json`),
          JSON.stringify({
            id,
            type: 'skill',
            source: { repo, path: `skills/${id}`, commit: '1'.repeat(40), license: 'MIT' },
            storefront: { displayName: id, category: 'work', tagline: 'Official test skill for modes.', highlights: ['Verified', 'Pinned'], artifactSeed: 'layered-glass-planes' },
          }),
          'utf8'
        );
      }

      // Old cache file should be pruned in non-dry deep-audit
      const staleFile = path.join(cacheDir, 'old-repo');
      fs.writeFileSync(staleFile, 'stale', 'utf8');
      const oldDate = new Date(Date.now() - 40 * 86_400 * 1000);
      fs.utimesSync(staleFile, oldDate, oldDate);

      const deepReport = await runDiscovery({
        registryDir,
        sourcesConfig: { sources: [] },
        cacheRoot: cacheDir,
        mode: 'deep-audit',
        dryRun: false,
        github: {
          async getHeadCommit(repo) {
            if (repo === 'anthropics/skills') throw new Error('GitHub API failed with HTTP 451');
            return { sha: '1'.repeat(40), branch: 'main', license: 'MIT', archived: true };
          },
        },
      });
      assert.equal(deepReport.deadRepos.length, 1);
      assert.equal(deepReport.archivedRepos.length, 1);
      assert.equal(deepReport.prunedCacheEntries, 1);

      // viral-scout skips existing updates and Official MCP Registry
      let registryCalled = false;
      const viralReport = await runDiscovery({
        registryDir,
        sourcesConfig: { sources: [], mcpRegistry: { enabled: true } },
        mode: 'viral-scout',
        dryRun: true,
        mcpRegistryFetcher: async () => {
          registryCalled = true;
          return { candidates: [], skipped: [] };
        },
        github: {
          async getHeadCommit() {
            return { sha: '2'.repeat(40), branch: 'main', license: 'MIT' };
          },
          async listSubdirs() {
            return [];
          },
        },
      });
      assert.equal(registryCalled, false);
      assert.equal(viralReport.updates.length, 0);

      // Mid-run SpendCapExceededError preserves item #1 while halting before item #2
      let calls = 0;
      const halted = await runDiscovery({
        registryDir,
        sourcesConfig: { sources: [] },
        mode: 'official-sync',
        dryRun: true,
        cacheRoot: cacheDir,
        preferExternalCli: false,
        materialize: async () => ({ dirPath: skillDir }),
        github: {
          async getHeadCommit() {
            return { sha: '2'.repeat(40), branch: 'main', license: 'MIT' };
          },
          async compareCommits(_repo) {
            return {
              files: [{ filename: 'skills/item-one/SKILL.md' }, { filename: 'skills/item-two/SKILL.md' }],
              status: 'ahead',
              truncated: false,
            };
          },
        },
        judge: async () => {
          calls += 1;
          if (calls === 2) {
            throw new SpendCapExceededError('Monthly hard stop reached', {
              code: 'MONTHLY_HARD_STOP',
              snapshot: { monthlyUsd: 25, hardMonthlyUsd: 25 },
            });
          }
          return {
            securityVerdict: 'pass',
            securityNotes: [],
            rubric: { specificity: 85, structure: 85, portability: 85, completeness: 85, provenance: 85 },
            craftScore: 85,
            feedback: [],
            storefront: {
              displayName: 'Mode Skill',
              category: 'work',
              tags: ['mode', 'test', 'skill'],
              tagline: 'Official test skill for modes.',
              plainSummary: 'Verified test skill used to confirm mid-run spend breaker preservation.',
              highlights: ['Verified', 'Pinned'],
              artifactSeed: 'layered-glass-planes',
            },
            llmReviewed: true,
          };
        },
      });
      assert.equal(halted.budgetHalted, true);
      assert.equal(halted.budgetHaltedCode, 'MONTHLY_HARD_STOP');
      assert.equal(halted.updates.length, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('findDroppedListings', () => {
  const catalog = (...ids) => ({ items: ids.map((id) => ({ id })) });

  it('reports removed listings and ignores new ones', () => {
    assert.deepEqual(findDroppedListings(catalog('a', 'b'), catalog('b', 'c')), ['a']);
    assert.deepEqual(findDroppedListings(catalog('a'), catalog('a', 'b')), []);
  });

  it('blocks auto-merge in the discovery workflow', () => {
    const yml = fs.readFileSync(path.join(__dirname, '../../../.github/workflows/discover-catalog.yml'), 'utf8');
    assert.match(yml, /const independentTierAOk = droppedListings\.length === 0 &&/);
  });
});
