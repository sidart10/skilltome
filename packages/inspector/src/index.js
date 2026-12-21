import { MIN_LISTED_CRAFT_SCORE } from '@skilltome/schema';
import { readMaterializedDirectory } from './materialize.js';
import { runStage1 } from './stage1.js';
import {
  INSPECTOR_RUBRIC_VERSION,
  InspectionCache,
  createAnthropicJudge,
  defaultDeterministicJudge,
  runStage2,
} from './stage2.js';

export {
  INSPECTOR_RUBRIC_VERSION,
  InspectionCache,
  createAnthropicJudge,
  defaultDeterministicJudge,
  readMaterializedDirectory,
};
export { computeGitBlobSha, verifyTreeBlobShas } from './materialize.js';
export { checkLicenseCompliance, runHarnessCheck, runSkillSpectorStatic, runStage1 } from './stage1.js';
export { runStage2 } from './stage2.js';

export const PR_COMMENT_MARKER = '<!-- skilltome-inspect-report:v1 -->';

/**
 * Runs the complete 2-stage Skilltome inspection pipeline on a materialized component directory.
 *
 * Returns a deterministic decision:
 *  - `decision: "publish"` -> cleared Stage 1 + Stage 2 security and >= 70 craft bar
 *  - `decision: "withhold"` -> passed security, below 70 craft bar (includes actionable PR feedback)
 *  - `decision: "reject"` -> failed Stage 1 schema/license/security or Stage 2 security audit
 */
export async function inspectComponent({
  dirPath,
  manifest,
  cache = new InspectionCache(),
  judge = defaultDeterministicJudge,
  preferExternalCli = true,
  rubricVersion = INSPECTOR_RUBRIC_VERSION,
}) {
  const { files, contentHash } = readMaterializedDirectory(dirPath);
  const stage1 = runStage1(dirPath, manifest, files, { preferExternalCli });

  if (!stage1.passed) {
    return {
      id: manifest.id,
      decision: 'reject',
      reason: 'Failed Stage 1 deterministic gate',
      blockers: stage1.blockers,
      contentHash,
      stage1,
      stage2: null,
      compiledManifest: null,
    };
  }

  const stage2 = await runStage2({
    manifest,
    files,
    contentHash,
    stage1,
    cache,
    judge,
    rubricVersion,
  });

  if (stage2.securityVerdict === 'reject') {
    return {
      id: manifest.id,
      decision: 'reject',
      reason: 'Rejected by Stage 2 Agentic Security Auditor',
      blockers: stage2.securityNotes.length
        ? stage2.securityNotes
        : ['Security auditor rejected submission'],
      contentHash,
      stage1,
      stage2,
      compiledManifest: null,
    };
  }

  if (stage2.craftScore < MIN_LISTED_CRAFT_SCORE) {
    return {
      id: manifest.id,
      decision: 'withhold',
      reason: `Craftsmanship score ${stage2.craftScore}/100 is below the ${MIN_LISTED_CRAFT_SCORE}-point catalog bar`,
      blockers: [],
      feedback: stage2.feedback,
      contentHash,
      stage1,
      stage2,
      compiledManifest: null,
    };
  }

  const compiledManifest = {
    ...manifest,
    storefront: stage2.storefront,
    audit: {
      contentHash,
      rubricVersion: stage2.rubricVersion,
      skillspectorRisk: stage1.security.riskScore,
      securityVerdict: stage2.securityVerdict,
      craftScore: stage2.craftScore,
      tier: stage2.tier,
      harnessCompat: stage1.harness.harnessCompat,
    },
  };

  return {
    id: manifest.id,
    decision: 'publish',
    reason: `Verified (${stage2.tier}, craft ${stage2.craftScore}/100)`,
    blockers: [],
    feedback: stage2.feedback,
    contentHash,
    stage1,
    stage2,
    compiledManifest,
  };
}

/**
 * Formats an idempotent Markdown PR review comment summarizing inspection results.
 * @param {Array<Awaited<ReturnType<typeof inspectComponent>>>} results
 */
export function formatPrReviewComment(results) {
  const lines = [
    PR_COMMENT_MARKER,
    '## Skilltome Inspection Report',
    '',
    '| Ability | Decision | Security | Craft Score | Cache | Notes |',
    '|---|---|---|---:|---|---|',
  ];

  for (const r of results) {
    const sec = r.stage1 ? `Risk ${r.stage1.security.riskScore}/100 (${r.stage2?.securityVerdict ?? 'blocked'})` : '—';
    const craft = r.stage2 ? `${r.stage2.craftScore}/100 (${r.stage2.tier})` : '—';
    const cacheLabel = r.stage2 ? (r.stage2.cacheHit ? 'hit' : 'fresh') : 'n/a';
    const notes = r.blockers?.length
      ? r.blockers.join('; ')
      : r.feedback?.length
        ? r.feedback.join(' ')
        : r.reason;
    lines.push(`| \`${r.id}\` | **${r.decision}** | ${sec} | ${craft} | ${cacheLabel} | ${notes} |`);
  }

  return lines.join('\n');
}
