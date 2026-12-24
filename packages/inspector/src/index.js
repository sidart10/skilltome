import { MIN_LISTED_CRAFT_SCORE } from '@skilltome/schema';
import {
  DEFAULT_DAILY_STAGE2_CALL_CAP,
  HAIKU_55_PRICING,
  HARD_MONTHLY_USD_STOP,
  SOFT_MONTHLY_USD_ALERT,
  SpendCapExceededError,
  SpendCircuitBreaker,
  estimateAnthropicHaikuCostUsd,
} from './budget.js';
import { readMaterializedDirectory } from './materialize.js';
import { verifyMcpPackageRegistry, verifyRemoteMcp } from './mcp-verify.js';
import {
  DEFAULT_ANTHROPIC_OIDC_AUDIENCE,
  DEFAULT_ANTHROPIC_TOKEN_ENDPOINT,
  createOidcTokenProvider,
  exchangeAnthropicOidcToken,
  hasOidcEnv,
} from './oidc.js';
import { extractCodeSnippet, runStage1 } from './stage1.js';
import {
  CANONICAL_VERTICAL_CATEGORIES,
  DEFAULT_ANTHROPIC_MODEL,
  HAIKU_RUBRIC_VERSION,
  HOSTED_RUBRIC_VERSION,
  INSPECTOR_RUBRIC_VERSION,
  InspectionCache,
  STATIC_STAGE2_RUBRIC_PROMPT,
  createAnthropicJudge,
  defaultDeterministicJudge,
  isHostedPointer,
  resolveStage2Judge,
  runStage2,
  sanitizeStage2Output,
} from './stage2.js';

export {
  CANONICAL_VERTICAL_CATEGORIES,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_ANTHROPIC_OIDC_AUDIENCE,
  DEFAULT_ANTHROPIC_TOKEN_ENDPOINT,
  DEFAULT_DAILY_STAGE2_CALL_CAP,
  HAIKU_55_PRICING,
  HAIKU_RUBRIC_VERSION,
  HARD_MONTHLY_USD_STOP,
  HOSTED_RUBRIC_VERSION,
  INSPECTOR_RUBRIC_VERSION,
  InspectionCache,
  SOFT_MONTHLY_USD_ALERT,
  STATIC_STAGE2_RUBRIC_PROMPT,
  SpendCapExceededError,
  SpendCircuitBreaker,
  createAnthropicJudge,
  createOidcTokenProvider,
  defaultDeterministicJudge,
  estimateAnthropicHaikuCostUsd,
  exchangeAnthropicOidcToken,
  hasOidcEnv,
  isHostedPointer,
  readMaterializedDirectory,
  resolveStage2Judge,
  runStage2,
  sanitizeStage2Output,
  verifyMcpPackageRegistry,
  verifyRemoteMcp,
};
export { computeGitBlobSha, verifyTreeBlobShas } from './materialize.js';
export {
  checkLicenseCompliance,
  evaluateSkillEvaluatorReport,
  extractCodeSnippet,
  parseSkillEvaluatorOutput,
  parseSkillSpectorOutput,
  runHarnessCheck,
  runSkillSpectorStatic,
  runStage1,
  stageDirForSkillSpector,
} from './stage1.js';

const SEVERITY_RANK = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

export function buildSecurityReport(security, files, materializationMeta = null) {
  const findings = Array.isArray(security?.findings) ? security.findings : [];
  const categoryMap = new Map();
  for (const f of findings) {
    const cat = String(f.category || 'Security Check').trim();
    categoryMap.set(cat, (categoryMap.get(cat) ?? 0) + 1);
  }
  const categories = Array.from(categoryMap.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  // Always preserve critical/high findings ahead of medium/low/info when >12 exist
  const sortedFindings = [...findings].sort((a, b) => {
    const ra = SEVERITY_RANK[String(a?.severity ?? '').toLowerCase()] ?? 5;
    const rb = SEVERITY_RANK[String(b?.severity ?? '').toLowerCase()] ?? 5;
    return ra - rb;
  });

  const observations = sortedFindings.slice(0, 12).map((f) => ({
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

  const report = {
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

  if (materializationMeta && typeof materializationMeta === 'object') {
    const skippedOversizeCount = Number(materializationMeta.skippedOversizeCount || 0);
    const skippedBinaryCount = Number(materializationMeta.skippedBinaryCount || 0);
    const skippedOpaqueBinaryCount = Number(materializationMeta.skippedOpaqueBinaryCount || 0);
    const skippedSymlinkCount = Number(materializationMeta.skippedSymlinkCount || 0);
    const truncatedByFileCap = Boolean(materializationMeta.truncatedByFileCap);
    const partialScan = Boolean(
      materializationMeta.partialScan ||
        skippedOversizeCount > 0 ||
        skippedOpaqueBinaryCount > 0 ||
        skippedSymlinkCount > 0 ||
        truncatedByFileCap
    );
    report.skippedOversizeCount = skippedOversizeCount;
    report.skippedBinaryCount = skippedBinaryCount;
    report.skippedOpaqueBinaryCount = skippedOpaqueBinaryCount;
    report.skippedSymlinkCount = skippedSymlinkCount;
    report.truncatedByFileCap = truncatedByFileCap;
    if (partialScan) {
      report.partialScan = true;
      report.skippedFiles = skippedOversizeCount + skippedOpaqueBinaryCount + skippedSymlinkCount;
    }
  }

  return report;
}

export const PR_COMMENT_MARKER = '<!-- skilltome-inspect-report:v1 -->';

/**
 * Runs the complete 2-stage Skilltome inspection pipeline on a materialized component directory.
 *
 * Returns a deterministic decision:
 *  - `decision: "publish"` -> cleared Stage 1 + remote/registry checks + Stage 2 security and >= 70 craft bar
 *  - `decision: "withhold"` -> passed security, below 70 craft bar (includes actionable PR feedback)
 *  - `decision: "reject"` -> failed Stage 1 schema/license/materialization/MCP/security or Stage 2 security audit
 */
export async function inspectComponent({
  dirPath,
  manifest,
  cache = new InspectionCache(),
  judge = defaultDeterministicJudge,
  preferExternalCli = true,
  requireExternalCli = false,
  rubricVersion = INSPECTOR_RUBRIC_VERSION,
  allowPartialScan = false,
  verifyMcpRegistry = false,
  verifyRemoteMcpLive = true,
  registryManifests = null,
  fetchImpl = globalThis.fetch,
  model = undefined,
  reuseCommittedAudit = false,
}) {
  const { files, contentHash, materializationMeta } = readMaterializedDirectory(dirPath);
  const stage1 = runStage1(dirPath, manifest, files, {
    preferExternalCli,
    requireExternalCli,
    materializationMeta,
    allowPartialScan,
    registryManifests,
  });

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
      llmReviewed: false,
      autoMergeEligible: false,
    };
  }

  // Live probe for hosted remote-mcp endpoints (TLS, domain match, OAuth/headers, Streamable HTTP handshake)
  if (manifest?.source?.kind === 'remote-mcp' && verifyRemoteMcpLive) {
    const remoteCheck = await verifyRemoteMcp(manifest, { fetchImpl });
    if (!remoteCheck.valid) {
      return {
        id: manifest.id,
        decision: 'reject',
        reason: 'Failed remote MCP verification probe',
        blockers: remoteCheck.errors.map((e) => `Remote MCP: ${e}`),
        contentHash,
        stage1: { ...stage1, remoteCheck },
        stage2: null,
        compiledManifest: null,
        llmReviewed: false,
        autoMergeEligible: false,
      };
    }
    stage1.remoteCheck = remoteCheck;
  }

  // Optional npm/PyPI registry existence & repo-binding verification across ALL server.json files
  const pkgsToVerify = Array.isArray(stage1.serverJsonPackages) && stage1.serverJsonPackages.length > 0
    ? stage1.serverJsonPackages
    : (stage1.serverJsonCheck?.packages || []).map((pkg) => ({ pkg, serverJsonName: stage1.serverJsonName }));
  if (
    manifest?.type === 'mcp' &&
    (manifest?.source?.kind ?? 'git') === 'git' &&
    verifyMcpRegistry &&
    pkgsToVerify.length > 0
  ) {
    const registryErrors = [];
    for (const { pkg, serverJsonName } of pkgsToVerify) {
      if (pkg.registryType !== 'npm' && pkg.registryType !== 'pypi') continue;
      const pkgCheck = await verifyMcpPackageRegistry(pkg, {
        expectedRepo: manifest.source.repo,
        serverJsonName,
        fetchImpl,
      });
      if (!pkgCheck.valid) {
        registryErrors.push(...pkgCheck.errors.map((e) => `MCP registry: ${e}`));
      }
    }
    if (registryErrors.length > 0) {
      return {
        id: manifest.id,
        decision: 'reject',
        reason: 'Failed MCP package registry verification',
        blockers: registryErrors,
        contentHash,
        stage1,
        stage2: null,
        compiledManifest: null,
        llmReviewed: false,
        autoMergeEligible: false,
      };
    }
  }

  const stage2 = await runStage2({
    manifest,
    files,
    contentHash,
    stage1,
    cache,
    judge,
    rubricVersion,
    model,
    reuseCommittedAudit,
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
      llmReviewed: Boolean(stage2.llmReviewed),
      autoMergeEligible: false,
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
      llmReviewed: Boolean(stage2.llmReviewed),
      autoMergeEligible: false,
    };
  }

  const isMetadataOnlySource = isHostedPointer(manifest);
  const compiledManifest = {
    ...manifest,
    storefront: stage2.storefront,
    audit: {
      contentHash,
      rubricVersion: stage2.rubricVersion,
      skillspectorRisk: stage1.security.riskScore,
      securityVerdict: stage2.securityVerdict,
      ...(isMetadataOnlySource ? { sourceScanned: false } : {}),
      craftScore: stage2.craftScore,
      tier: stage2.tier,
      harnessCompat: stage1.harness.harnessCompat,
    },
  };

  const securityReport = isMetadataOnlySource
    ? null
    : buildSecurityReport(stage1.security, files, materializationMeta);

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
    llmReviewed: Boolean(stage2.llmReviewed),
    autoMergeEligible: Boolean(stage2.autoMergeEligible),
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
