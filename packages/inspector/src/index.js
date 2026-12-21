import { MIN_LISTED_CRAFT_SCORE } from '@skilltome/schema';
import { readMaterializedDirectory } from './materialize.js';
import { runStage1 } from './stage1.js';
import {
  CANONICAL_VERTICAL_CATEGORIES,
  HAIKU_RUBRIC_VERSION,
  INSPECTOR_RUBRIC_VERSION,
  InspectionCache,
  createAnthropicJudge,
  defaultDeterministicJudge,
  resolveStage2Judge,
  runStage2,
  sanitizeStage2Output,
} from './stage2.js';

export {
  CANONICAL_VERTICAL_CATEGORIES,
  HAIKU_RUBRIC_VERSION,
  INSPECTOR_RUBRIC_VERSION,
  InspectionCache,
  createAnthropicJudge,
  defaultDeterministicJudge,
  readMaterializedDirectory,
  resolveStage2Judge,
  sanitizeStage2Output,
};
export { computeGitBlobSha, verifyTreeBlobShas } from './materialize.js';
export {
  checkLicenseCompliance,
  extractCodeSnippet,
  parseSkillEvaluatorOutput,
  parseSkillSpectorOutput,
  runHarnessCheck,
  runSkillSpectorStatic,
  runStage1,
} from './stage1.js';
import { extractCodeSnippet } from './stage1.js';

function buildSecurityReport(security, files) {
  const findings = Array.isArray(security?.findings) ? security.findings : [];
  const categoryMap = new Map();
  for (const f of findings) {
    const cat = String(f.category || 'Security Check').trim();
    categoryMap.set(cat, (categoryMap.get(cat) ?? 0) + 1);
  }
  const categories = Array.from(categoryMap.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const observations = findings.slice(0, 12).map((f) => ({
    ruleId: f.ruleId,
    category: f.category || 'Security Check',
    title: f.title || f.ruleId,
    severity: f.severity || 'medium',
    file: f.file || '',
    line: f.line ?? null,
    message: f.message || '',
    ...(f.remediation ? { remediation: f.remediation } : {}),
    snippet: extractCodeSnippet(files, f.file || '', f.line ?? null, 2),
  }));

  return {
    engine: security?.engine || 'builtin-static',
    scannerVersion: security?.scannerVersion || '2.12.0',
    scannedAt: security?.scannedAt || new Date().toISOString().slice(0, 10),
    riskScore: security?.riskScore ?? 0,
    severity: security?.severity || (security?.riskScore === 0 ? 'NONE' : 'LOW'),
    recommendation: security?.recommendation || 'ALLOW',
    fileCount: security?.fileCount ?? files.length,
    observationCount: findings.length,
    categories,
    observations,
  };
}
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
  requireExternalCli = false,
  rubricVersion = INSPECTOR_RUBRIC_VERSION,
}) {
  const { files, contentHash } = readMaterializedDirectory(dirPath);
  const stage1 = runStage1(dirPath, manifest, files, { preferExternalCli, requireExternalCli });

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

  const securityReport = buildSecurityReport(stage1.security, files);

  return {
    id: manifest.id,
    decision: 'publish',
    reason: `Verified (${stage2.tier}, craft ${stage2.craftScore}/100)`,
    blockers: [],
    feedback: stage2.feedback,
    contentHash,
    stage1,
    stage2,
    securityReport,
    compiledManifest,
  };
}

function escapeMarkdownCell(value) {
  return String(value ?? '')
    .replace(/[\r\n\t\x00-\x1f\x7f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/!/g, '\\!')
    .replace(/\*/g, '\\*')
    .replace(/_/g, '\\_')
    .replace(/@(?=[A-Za-z0-9_])/g, '@\u200b')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeMarkdownCode(value) {
  return String(value ?? '')
    .replace(/[\r\n\t\x00-\x1f\x7f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069`\\]+/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/@(?=[A-Za-z0-9_])/g, '@\u200b')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Formats an idempotent Markdown PR review comment summarizing inspection results.
 * @param {Array<Awaited<ReturnType<typeof inspectComponent>>>} results
 * @param {{ stage2Mode?: string, rubricVersion?: string }} [meta]
 */
export function formatPrReviewComment(results, meta = {}) {
  const lines = [
    PR_COMMENT_MARKER,
    '## Skilltome Inspection Report',
    '',
  ];
  if (meta.stage2Mode || meta.rubricVersion) {
    const modeLabel = escapeMarkdownCell(meta.stage2Mode || 'default');
    const rubLabel = escapeMarkdownCode(meta.rubricVersion || 'default');
    lines.push(`Stage 2: **${modeLabel}** (rubric \`${rubLabel}\`)`, '');
  }
  lines.push(
    '| Ability | Decision | Security | Craft Score | Cache | Notes |',
    '|---|---|---|---:|---|---|'
  );

  for (const r of results) {
    let sec = '—';
    if (r.stage1) {
      const engine = r.stage1.security.engine;
      if (engine === 'nvidia-skillspector-error') {
        sec = 'SkillSpector ERROR (blocked)';
      } else {
        const label = engine === 'nvidia-skillspector' ? 'SkillSpector' : 'Static';
        sec = `${label} ${r.stage1.security.riskScore}/100 (${r.stage2?.securityVerdict ?? 'blocked'})`;
      }
    }
    const craft = r.stage2 ? `${r.stage2.craftScore}/100 (${r.stage2.tier})` : '—';
    const cacheLabel = r.stage2 ? (r.stage2.cacheHit ? 'hit' : 'fresh') : 'n/a';
    const notes = r.blockers?.length
      ? r.blockers.join('; ')
      : r.feedback?.length
        ? r.feedback.join(' ')
        : r.reason;
    lines.push(
      `| \`${escapeMarkdownCode(r.id)}\` | **${escapeMarkdownCell(r.decision)}** | ${escapeMarkdownCell(sec)} | ${escapeMarkdownCell(craft)} | ${escapeMarkdownCell(cacheLabel)} | ${escapeMarkdownCell(notes)} |`
    );
  }

  return lines.join('\n');
}
