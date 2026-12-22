import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateAutoMergeGate } from '../src/index.js';

function cleanTierAItem(overrides = {}) {
  return {
    id: 'official-demo',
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

describe('Ticket 24 — Tier A auto-merge gate', () => {
  it('allows merge ONLY when every safety, LLM, scanner, diff-guard, budget, and dual kill-switch gate passes', () => {
    const ok = evaluateAutoMergeGate({
      items: [cleanTierAItem()],
      autoMergeRepoVar: true,
      autoMergeD1Flag: true,
      requireLlm: true,
      requireExternalCli: true,
      budgetSnapshot: { hardStopTriggered: false },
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
      ['hard stop active', { budgetSnapshot: { hardStopTriggered: true } }],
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
        budgetSnapshot: { hardStopTriggered: false },
        ...override,
      });
      assert.equal(res.allowed, false, `Expected refusal for ${label}`);
      assert.equal(res.tier, 'B', `Expected Tier B fallback for ${label}`);
      assert.ok(res.reasons.length >= 1, `Expected explicit reason for ${label}`);
    }
  });
});
