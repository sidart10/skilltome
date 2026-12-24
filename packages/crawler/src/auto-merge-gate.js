/**
 * Strict Tier A auto-merge gate evaluator.
 * Fails closed to Tier B PR review unless EVERY safety, LLM, scanner, diff-guard,
 * budget, and dual kill-switch invariant passes.
 */
export function evaluateAutoMergeGate({
  items = [],
  autoMergeRepoVar = false,
  autoMergeD1Flag = false,
  requireLlm = false,
  requireExternalCli = false,
  budgetSnapshot = null,
} = {}) {
  const reasons = [];

  if (autoMergeRepoVar !== true) {
    reasons.push('AUTO_MERGE_ENABLED repository variable is not true');
  }
  if (autoMergeD1Flag !== true) {
    reasons.push('D1 runtime_config auto_merge_enabled flag is not enabled');
  }
  if (requireLlm !== true) {
    reasons.push('Discovery run did not enforce --require-llm');
  }
  if (requireExternalCli !== true) {
    reasons.push('Discovery run did not enforce --require-external-cli');
  }
  if (!budgetSnapshot || typeof budgetSnapshot !== 'object') {
    reasons.push('Missing spend budget snapshot (failing closed)');
  } else {
    if (budgetSnapshot.hardStopTriggered === true || budgetSnapshot.corruptLedger === true) {
      reasons.push('Monthly Stage 2 spend hard stop is active');
    }
    if (
      Number.isFinite(budgetSnapshot.monthlyUsd) &&
      Number.isFinite(budgetSnapshot.hardMonthlyUsd) &&
      budgetSnapshot.monthlyUsd >= budgetSnapshot.hardMonthlyUsd
    ) {
      reasons.push('Monthly Stage 2 spend meets or exceeds hard ceiling');
    }
  }
  if (!Array.isArray(items) || items.length === 0) {
    reasons.push('No staged items eligible for auto-merge');
  } else {
    for (const item of items) {
      const id = item?.id || 'unknown';
      const verdict = item?.manifest?.audit?.securityVerdict ?? item?.securityVerdict ?? null;
      const isUpdate = Boolean(item?.previousCommit);
      if (item?.trustTier !== 'A') {
        reasons.push(`${id}: trustTier is "${item?.trustTier ?? 'unknown'}" (must be "A")`);
      }
      if (item?.decision !== 'publish') {
        reasons.push(`${id}: decision is "${item?.decision ?? 'unknown'}" (must be "publish")`);
      }
      if (item?.llmReviewed !== true) {
        reasons.push(`${id}: missing live LLM review (llmReviewed !== true)`);
      }
      if (item?.autoMergeEligible !== true) {
        reasons.push(`${id}: item is not marked autoMergeEligible`);
      }
      if (item?.partialScan === true) {
        reasons.push(`${id}: partialScan is true (incomplete scan cannot auto-merge)`);
      }
      if (isUpdate) {
        if (!item?.diffGuard || item.diffGuard.safeForTierA !== true || item.diffGuard.demoted === true) {
          const dgReasons = Array.isArray(item?.diffGuard?.reasons) && item.diffGuard.reasons.length > 0
            ? item.diffGuard.reasons.join(', ')
            : 'missing or flagged diff guard';
          reasons.push(`${id}: Tier A diff guard demoted (${dgReasons})`);
        }
      } else if (item?.diffGuard?.demoted === true || item?.diffGuard?.safeForTierA === false) {
        const dgReasons = Array.isArray(item?.diffGuard?.reasons) && item.diffGuard.reasons.length > 0
          ? item.diffGuard.reasons.join(', ')
          : 'flagged diff';
        reasons.push(`${id}: Tier A diff guard demoted (${dgReasons})`);
      }
      if (verdict !== 'llm-reviewed' && verdict !== 'pass') {
        reasons.push(`${id}: securityVerdict "${verdict ?? 'missing'}" is not auto-merge eligible`);
      }
    }
  }

  const allowed = reasons.length === 0;
  return {
    allowed,
    tier: allowed ? 'A' : 'B',
    itemCount: Array.isArray(items) ? items.length : 0,
    reasons,
    evaluatedAt: new Date().toISOString(),
  };
}

/** Ids published in `previous` but missing from `next`. Removing a listing always needs human review. */
export function findDroppedListings(previous, next) {
  const kept = new Set(next.items.map((item) => item.id));
  return previous.items.map((item) => item.id).filter((id) => !kept.has(id));
}
