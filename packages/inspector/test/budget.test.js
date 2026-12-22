import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_DAILY_STAGE2_CALL_CAP,
  HARD_MONTHLY_USD_STOP,
  SOFT_MONTHLY_USD_ALERT,
  SpendCapExceededError,
  SpendCircuitBreaker,
  createAnthropicJudge,
  estimateAnthropicHaikuCostUsd,
  resolveStage2Judge,
} from '../src/index.js';

describe('Ticket 24 — Stage 2 spend circuit breakers', () => {
  it('estimates Haiku 5.5 cost including cached reads/writes and enforces daily call cap + UTC rollover', () => {
    const cost = estimateAnthropicHaikuCostUsd({
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 100_000,
    });
    assert.equal(cost, 1.725);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-budget-'));
    try {
      const ledgerPath = path.join(tmp, 'budget.json');
      let nowMs = Date.parse('2026-12-22T10:00:00Z');
      const breaker = new SpendCircuitBreaker({
        ledgerPath,
        dailyCallCap: 2,
        now: () => nowMs,
      });

      breaker.checkCanSpend();
      breaker.recordUsage({ inputTokens: 1000, outputTokens: 200 });
      breaker.checkCanSpend();
      breaker.recordUsage({ inputTokens: 1000, outputTokens: 200 });

      assert.throws(
        () => breaker.checkCanSpend(),
        (err) => err instanceof SpendCapExceededError && err.code === 'DAILY_CALL_CAP'
      );

      // Reload from disk and verify persistence
      const reloaded = new SpendCircuitBreaker({ ledgerPath, dailyCallCap: 2, now: () => nowMs });
      assert.equal(reloaded.getSnapshot().dailyCalls, 2);
      assert.equal(DEFAULT_DAILY_STAGE2_CALL_CAP, 100);

      // Rollover to next UTC day resets dailyCalls while preserving monthlyUsd
      nowMs = Date.parse('2026-12-23T00:01:00Z');
      assert.equal(reloaded.getSnapshot().dailyCalls, 0);
      assert.equal(reloaded.getSnapshot().monthlyCalls, 2);
      assert.doesNotThrow(() => reloaded.checkCanSpend());
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('fires $15 soft alert once and enforces $25 hard stop inside createAnthropicJudge before calling fetch', async () => {
    const softEvents = [];
    const hardEvents = [];
    const nowMs = Date.parse('2026-12-22T12:00:00Z');
    const breaker = new SpendCircuitBreaker({
      dailyCallCap: 100,
      softMonthlyUsd: SOFT_MONTHLY_USD_ALERT,
      hardMonthlyUsd: HARD_MONTHLY_USD_STOP,
      now: () => nowMs,
      onSoftAlert: (e) => softEvents.push(e),
      onHardStop: (e) => hardEvents.push(e),
    });

    // Cross $15 soft threshold once
    const r1 = breaker.recordUsage({ outputTokens: 3_100_000 }); // $15.50
    assert.equal(r1.softAlertTriggered, true);
    assert.equal(softEvents.length, 1);

    const r2 = breaker.recordUsage({ outputTokens: 100_000 }); // $16.00 (no repeat soft alert)
    assert.equal(r2.softAlertTriggered, false);
    assert.equal(softEvents.length, 1);

    // Cross $25 hard stop
    const r3 = breaker.recordUsage({ outputTokens: 2_000_000 }); // $26.00
    assert.equal(r3.hardStopTriggered, true);
    assert.equal(hardEvents.length, 1);

    let fetchCalls = 0;
    const judge = createAnthropicJudge({
      apiKey: 'test-key-never-used',
      budgetBreaker: breaker,
      fetchImpl: async () => {
        fetchCalls += 1;
        return { ok: true, json: async () => ({ content: [], usage: {} }) };
      },
    });

    await assert.rejects(
      () =>
        judge({
          manifest: { id: 'demo', type: 'skill', source: { repo: 'a/b', path: '', commit: 'a'.repeat(40), license: 'MIT' } },
          files: [{ path: 'SKILL.md', text: '# Demo' }],
          stage1: { security: { riskScore: 0, engine: 'builtin-static', findings: [] }, harness: { harnessCompat: {} } },
        }),
      (err) => err instanceof SpendCapExceededError && err.code === 'MONTHLY_HARD_STOP'
    );
    assert.equal(fetchCalls, 0);

    // resolveStage2Judge threads budgetBreaker cleanly and records usage from API response
    const freshBreaker = new SpendCircuitBreaker({ now: () => nowMs });
    const resolved = resolveStage2Judge({
      useLlm: true,
      apiKey: 'test-key',
      budgetBreaker: freshBreaker,
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          usage: {
            input_tokens: 2000,
            output_tokens: 400,
            cache_read_input_tokens: 1000,
            cache_creation_input_tokens: 500,
          },
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                securityVerdict: 'pass',
                securityNotes: [],
                rubric: { specificity: 80, structure: 80, portability: 80, completeness: 80, provenance: 80 },
                craftScore: 80,
                feedback: [],
                storefront: {
                  displayName: 'Demo Skill',
                  category: 'everyday',
                  tags: ['demo', 'everyday', 'workflow'],
                  tagline: 'A clean verified demo skill for testing budget tracking.',
                  plainSummary: 'Helps verify that Anthropic usage metadata updates the spend breaker cleanly.',
                  highlights: ['Verified', 'Budget tracked'],
                  artifactSeed: 'layered-glass-planes',
                },
              }),
            },
          ],
        }),
      }),
    });
    const out = await resolved.judge({
      manifest: { id: 'demo', type: 'skill', source: { repo: 'a/b', path: '', commit: 'a'.repeat(40), license: 'MIT' } },
      files: [{ path: 'SKILL.md', text: '# Demo' }],
      stage1: { security: { riskScore: 0, engine: 'builtin-static', findings: [] }, harness: { harnessCompat: {} } },
    });
    assert.equal(out.llmReviewed, true);
    assert.equal(freshBreaker.getSnapshot().dailyCalls, 1);
    assert.ok(freshBreaker.getSnapshot().monthlyUsd > 0);
  });

  it('fails closed on corrupt ledger, writes 0600 atomically, survives throwing callbacks, and bills malformed HTTP 200 JSON', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-budget-hard-'));
    try {
      const corruptPath = path.join(tmp, 'corrupt.json');
      fs.writeFileSync(corruptPath, '{not valid json', 'utf8');
      const corruptBreaker = new SpendCircuitBreaker({ ledgerPath: corruptPath });
      assert.throws(
        () => corruptBreaker.checkCanSpend(),
        (err) => err instanceof SpendCapExceededError && err.code === 'CORRUPT_LEDGER'
      );

      // Writes 0600 mode atomically
      const goodPath = path.join(tmp, 'good.json');
      const throwingBreaker = new SpendCircuitBreaker({
        ledgerPath: goodPath,
        softMonthlyUsd: 0.0001,
        hardMonthlyUsd: 0.001,
        onSoftAlert: () => {
          throw new Error('alert boom');
        },
        onHardStop: () => {
          throw new Error('hardstop boom');
        },
      });
      const rec = throwingBreaker.recordUsage({ inputTokens: 1000, outputTokens: 500 });
      assert.equal(rec.softAlertTriggered, true);
      assert.equal(rec.hardStopTriggered, true);
      assert.equal(fs.statSync(goodPath).mode & 0o777, 0o600);
      assert.throws(
        () => throwingBreaker.checkCanSpend(),
        (err) => err instanceof SpendCapExceededError && err.code === 'MONTHLY_HARD_STOP'
      );

      // Malformed HTTP 200 JSON still bills conservative prompt-sized fallback in finally
      const malformedBreaker = new SpendCircuitBreaker();
      const badJudge = createAnthropicJudge({
        apiKey: 'test-key',
        budgetBreaker: malformedBreaker,
        fetchImpl: async () => ({
          ok: true,
          json: async () => {
            throw new SyntaxError('Unexpected end of JSON input');
          },
        }),
      });
      await assert.rejects(
        () =>
          badJudge({
            manifest: { id: 'demo', type: 'skill', source: { repo: 'a/b', path: '', commit: 'a'.repeat(40), license: 'MIT' } },
            files: [{ path: 'SKILL.md', text: '# Demo ' + 'word '.repeat(500) }],
            stage1: { security: { riskScore: 0, engine: 'builtin-static', findings: [] }, harness: { harnessCompat: {} } },
          }),
        SyntaxError
      );
      const snap = malformedBreaker.getSnapshot();
      assert.equal(snap.dailyCalls, 1);
      assert.ok(snap.dailyUsd > 0.006, `Expected conservative prompt-sized estimate, got $${snap.dailyUsd}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
