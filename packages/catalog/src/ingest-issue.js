#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  InspectionCache,
  formatPrReviewComment,
  inspectComponent,
  resolveStage2Judge,
} from '@skilltome/inspector';
import { COMPONENT_TYPE_SUBDIRS, validateManifest } from '@skilltome/schema';
import { loadRegistryManifests } from './compile.js';
import { materializeManifest } from './fetch-upstream.js';

const GITHUB_REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const PLACEHOLDER_SHA40 = '0'.repeat(40);
const SHA40_RE = /^[0-9a-f]{40}$/;
const SAFE_ID_RE = /^[a-z0-9-]+$/;
const VALID_PR_URL_RE =
  /^https:\/\/github\.com\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}\/)[A-Za-z0-9._-]{1,100}\/pull\/[1-9]\d*$/;
const VALID_DECISIONS = new Set(['publish', 'withhold', 'reject']);

export const INGEST_COMMENT_MARKER = '<!-- skilltome-ingest-report:v1 -->';

function getGitHubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  try {
    return execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return '';
  }
}

function normalizeText(value, maxLen) {
  return String(value ?? '')
    .replace(/[\r\n\t\x00-\x1f\x7f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function escapeSafeMd(value, maxLen = 400) {
  return normalizeText(value, maxLen)
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/`/g, '\\`')
    .replace(/\|/g, '\\|')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/!/g, '\\!')
    .replace(/\*/g, '\\*')
    .replace(/_/g, '\\_')
    .replace(/@(?=[A-Za-z0-9_])/g, '@\u200b');
}

function escapeSafeCode(value, maxLen = 200) {
  return normalizeText(value, maxLen)
    .replace(/[`\\]/g, ' ')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/@(?=[A-Za-z0-9_])/g, '@\u200b')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeSourceSubpath(rawPath) {
  return String(rawPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/\/+/g, '/')
    .replace(/\/+$/, '');
}

function normalizePositiveIssueNumber(issueNumber) {
  if (issueNumber === null || issueNumber === undefined || issueNumber === '') return null;
  const s = String(issueNumber).trim();
  return /^[1-9]\d*$/.test(s) ? s : null;
}

function safePrUrl(prUrl) {
  if (typeof prUrl !== 'string') return null;
  const trimmed = prUrl.trim();
  return VALID_PR_URL_RE.test(trimmed) ? trimmed : null;
}

/**
 * Resolves the current HEAD commit SHA of a GitHub repository's default branch.
 * Used when a web `/submit` issue leaves commit SHA blank (`0000...0000`).
 */
export async function resolveRepoHeadCommit(repo, { fetchImpl = globalThis.fetch, token = getGitHubToken() } = {}) {
  if (!GITHUB_REPO_RE.test(repo)) {
    throw new Error(`Invalid GitHub repo identifier: "${repo}"`);
  }
  const headers = {
    'User-Agent': 'skilltome-issue-ingester/1.0',
    Accept: 'application/vnd.github+json',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const repoRes = await fetchImpl(`https://api.github.com/repos/${repo}`, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (!repoRes.ok) {
    throw new Error(`GitHub repo lookup failed for ${repo}: HTTP ${repoRes.status}`);
  }
  const repoInfo = await repoRes.json();
  const branch = repoInfo?.default_branch || 'main';
  const commitRes = await fetchImpl(
    `https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`,
    {
      headers,
      signal: AbortSignal.timeout(15_000),
    }
  );
  if (!commitRes.ok) {
    throw new Error(`GitHub HEAD commit lookup failed for ${repo}@${branch}: HTTP ${commitRes.status}`);
  }
  const commitData = await commitRes.json();
  if (typeof commitData?.sha !== 'string' || !SHA40_RE.test(commitData.sha)) {
    throw new Error(`GitHub returned invalid HEAD SHA for ${repo}@${branch}`);
  }
  return commitData.sha;
}

/**
 * Extracts a JSON manifest object from a fenced ```json code block inside a GitHub issue body.
 */
export function extractManifestFromIssueBody(body) {
  if (typeof body !== 'string' || !body.trim()) {
    throw new Error('Issue body is empty');
  }
  const match = body.match(/```json[ \t]*\r?\n([\s\S]*?)\r?\n```/i);
  if (!match) {
    throw new Error('No fenced ```json manifest block found in issue body');
  }
  const parsed = JSON.parse(match[1]);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Extracted manifest JSON must be an object');
  }
  return parsed;
}

function makeRejectResult({
  id = 'unknown-submission',
  displayName = null,
  reason,
  blockers = [],
  feedback = [],
  stage1 = null,
  stage2 = null,
  stage2Mode = null,
  rubricVersion = null,
  manifest = null,
  inspectionResult = null,
}) {
  const safeBlockers = Array.isArray(blockers) ? blockers.map((b) => String(b)) : [];
  const safeFeedback = Array.isArray(feedback) ? feedback.map((f) => String(f)) : [];
  const fallbackInspection = inspectionResult || {
    id,
    decision: 'reject',
    reason,
    blockers: safeBlockers,
    feedback: safeFeedback,
    stage1,
    stage2,
    compiledManifest: null,
  };
  return {
    ok: false,
    decision: 'reject',
    id,
    displayName,
    reason,
    blockers: safeBlockers,
    feedback: safeFeedback,
    filePath: null,
    relPath: null,
    manifest,
    stage2Mode,
    rubricVersion,
    inspectionResult: fallbackInspection,
  };
}

/**
 * Formats an idempotent Markdown report comment posted back to the originating GitHub submission issue.
 */
export function formatIssueIngestComment(
  result,
  { issueNumber = null, prUrl = null, dryRun = false, prPending = false } = {}
) {
  const safeNum = normalizePositiveIssueNumber(issueNumber);
  const validPrUrl = safePrUrl(prUrl);
  const decision = VALID_DECISIONS.has(result?.decision) ? result.decision : 'reject';
  const idLabel = escapeSafeCode(result?.id || 'unknown-submission', 80);
  const reason = escapeSafeMd(result?.reason || 'Inspection completed.', 300);
  const lines = [
    INGEST_COMMENT_MARKER,
    `## Skilltome Auto-PR Verification Report${dryRun && !prPending ? ' (Dry Run)' : ''}`,
    '',
  ];

  if (decision === 'publish') {
    const manifest = result?.manifest || null;
    const insp = result?.inspectionResult || null;
    const risk = insp?.stage1?.security?.riskScore;
    const craft = insp?.stage2?.craftScore;
    const tier = insp?.stage2?.tier;
    const secEngine =
      insp?.stage1?.security?.engine === 'nvidia-skillspector' ? 'NVIDIA SkillSpector' : 'Static';

    lines.push(`**Decision:** \`publish\` for \`${idLabel}\``);
    if (safeNum) lines.push(`**Issue:** #${safeNum}`);
    if (validPrUrl) lines.push(`**Pull Request:** [Review PR](${validPrUrl})`);
    else if (prPending) lines.push('**Pull Request:** Pending PR creation');
    else if (dryRun) lines.push('**Pull Request:** Skipped (dry run)');
    if (result?.relPath) lines.push(`**Manifest Path:** \`${escapeSafeCode(result.relPath, 160)}\``);
    if (manifest?.source?.repo && manifest?.source?.commit) {
      lines.push(
        `**Pinned Source:** \`${escapeSafeCode(manifest.source.repo, 140)}@${escapeSafeCode(manifest.source.commit, 40)}\``
      );
    }
    if (manifest?.source?.path) {
      lines.push(`**Subfolder:** \`${escapeSafeCode(manifest.source.path, 200)}\``);
    }
    if (manifest?.source?.license) {
      lines.push(`**SPDX License:** \`${escapeSafeCode(manifest.source.license, 40)}\``);
    }
    if (Number.isFinite(risk)) {
      lines.push(
        `**Security:** ${secEngine} risk **${risk}/100** (\`${escapeSafeCode(insp?.stage2?.securityVerdict || 'pass', 24)}\`)`
      );
    }
    if (Number.isFinite(craft)) {
      lines.push(`**Craft Score:** **${craft}/100**${tier ? ` (${escapeSafeMd(tier, 32)})` : ''}`);
    }
    lines.push('', '### Next steps');
    if (validPrUrl) {
      lines.push(
        `1. Review and merge ${validPrUrl}.\n2. Run the **Skilltome Release** workflow (\`release.yml\`) to publish updated bundles and pages to \`skilltome.xyz\`.`
      );
    } else if (prPending) {
      lines.push(
        '1. Automated PR creation is running in the publish job.\n2. Once opened, review the PR diff, merge into `main`, and run `release.yml`.'
      );
    } else {
      lines.push(
        '1. Review the staged manifest output above.\n2. Run without `--dry-run` (or apply `ready-for-pr`) to open the PR, merge it, and run `release.yml`.'
      );
    }
  } else if (decision === 'withhold') {
    lines.push(
      `**Decision:** \`withhold\` for \`${idLabel}\``,
      '',
      `Security passed, but this submission was held below the craftsmanship bar: ${reason}`
    );
    const fb = Array.isArray(result?.feedback) ? result.feedback : [];
    if (fb.length > 0) {
      lines.push('', '### Actionable feedback');
      for (const item of fb.slice(0, 12)) {
        lines.push(`- ${escapeSafeMd(item, 320)}`);
      }
    }
    lines.push(
      '',
      'Update the upstream repository or manifest block in this issue, then re-apply the `ready-for-pr` label to re-run inspection.'
    );
  } else {
    lines.push(
      `**Decision:** \`reject\` for \`${idLabel}\``,
      '',
      `**Reason:** ${reason}`
    );
    const blockers = Array.isArray(result?.blockers) ? result.blockers : [];
    if (blockers.length > 0) {
      lines.push('', '### Blockers');
      for (const item of blockers.slice(0, 15)) {
        lines.push(`- ${escapeSafeMd(item, 320)}`);
      }
    }
    lines.push(
      '',
      'Fix the blockers above (permissive SPDX license, valid schema, non-duplicate source/ID, and clean security scan) and re-apply `ready-for-pr` to re-run.'
    );
  }

  if (result?.stage2Mode) {
    lines.push(
      '',
      `_Stage 2 mode: \`${escapeSafeCode(result.stage2Mode, 32)}\`${result.rubricVersion ? ` · rubric \`${escapeSafeCode(result.rubricVersion, 32)}\`` : ''}_`
    );
  }

  return lines.join('\n');
}

/**
 * Formats the Pull Request body for an accepted submission manifest, embedding the full
 * SkillSpector + Craft Score report so PR reviewers see it even when GITHUB_TOKEN does
 * not trigger `pull_request` workflows automatically.
 */
export function formatSubmissionPrBody(result, { issueNumber = null, snapshotAt = null } = {}) {
  const safeNum = normalizePositiveIssueNumber(issueNumber);
  const manifest = result?.manifest || {};
  const idLabel = escapeSafeCode(result?.id || manifest.id || 'ability', 80);
  const relPath = escapeSafeCode(result?.relPath || '', 160);
  const repo = escapeSafeCode(manifest?.source?.repo || '', 140);
  const commit = escapeSafeCode(manifest?.source?.commit || '', 40);
  const subPath = escapeSafeCode(manifest?.source?.path || '', 200);
  const license = escapeSafeCode(manifest?.source?.license || '', 40);

  const lines = [
    safeNum ? `Closes #${safeNum}` : 'Automated verified submission PR.',
    '',
    `Adds SHA-pinned pointer manifest \`${relPath}\` for **${escapeSafeMd(result?.displayName || manifest?.storefront?.displayName || idLabel, 80)}** (\`${idLabel}\`).`,
    '',
    '### Provenance',
    `- **Repository:** \`${repo}\``,
    `- **Subfolder:** ${subPath ? `\`${subPath}\`` : '_(repository root)_'}`,
    `- **Pinned commit SHA:** \`${commit}\``,
    `- **SPDX license:** \`${license}\``,
    `- **Target file:** \`${relPath}\``,
  ];
  if (snapshotAt) {
    lines.push(`- **Issue snapshot (` + 'updated_at' + `):** \`${escapeSafeCode(snapshotAt, 40)}\``);
  }
  lines.push('');

  if (result?.inspectionResult) {
    lines.push(
      formatPrReviewComment([result.inspectionResult], {
        stage2Mode: result.stage2Mode,
        rubricVersion: result.rubricVersion,
      }),
      ''
    );
  }

  lines.push(
    '### Merge & Deploy Checklist',
    '- [ ] Confirm upstream repo, license, and plain-English storefront copy look accurate.',
    '- [ ] Merge PR into `main` (only the single pointer manifest file is modified).',
    '- [ ] Run **Skilltome Release** (`release.yml`) to compile bundles and deploy to `skilltome.xyz`.'
  );

  return lines.join('\n');
}

function assertSafeTargetLocation(appRoot, subdir, id) {
  if (!SAFE_ID_RE.test(id)) {
    return { ok: false, error: `Unsafe manifest id "${id}"` };
  }
  const relPath = `registry/${subdir}/${id}.json`;
  const registryRoot = path.resolve(appRoot, 'registry');
  const subdirPath = path.resolve(registryRoot, subdir);
  const filePath = path.resolve(subdirPath, `${id}.json`);

  if (!filePath.startsWith(subdirPath + path.sep)) {
    return { ok: false, error: `Unsafe output path: ${relPath}` };
  }

  if (fs.existsSync(registryRoot)) {
    const realRegRoot = fs.realpathSync(registryRoot);
    let subdirStat = null;
    try {
      subdirStat = fs.lstatSync(subdirPath);
    } catch (err) {
      if (err && err.code !== 'ENOENT') {
        return { ok: false, error: `Cannot inspect registry subdir ${subdir}: ${err.message}` };
      }
    }
    if (subdirStat) {
      if (subdirStat.isSymbolicLink()) {
        return { ok: false, error: `Registry subdir symlink escapes registry/: ${subdir}` };
      }
      const realSubdir = fs.realpathSync(subdirPath);
      if (!realSubdir.startsWith(realRegRoot + path.sep)) {
        return { ok: false, error: `Registry subdir symlink escapes registry/: ${subdir}` };
      }
    }
  }

  try {
    fs.lstatSync(filePath);
    return { ok: false, error: `Target manifest file already exists: ${relPath}` };
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      return { ok: false, error: `Cannot inspect target path ${relPath}: ${err.message}` };
    }
  }

  return { ok: true, relPath, subdirPath, filePath };
}

/**
 * Validates, materializes, inspects, and (only if `publish` and `!dryRun`) stages a submitted
 * manifest from a GitHub issue body into `registry/<subdir>/<id>.json`.
 */
export async function ingestManifestObject({
  manifest,
  appRoot,
  cacheRoot = path.join(appRoot, '.cache/upstream'),
  inspectionCachePath = path.join(appRoot, '.cache/inspection-cache.json'),
  offline = false,
  dryRun = false,
  preferExternalCli = true,
  requireExternalCli = false,
  requireLlm = false,
  verifyMcpRegistry = false,
  useLlm = 'auto',
  materialize = materializeManifest,
  resolveHeadCommit = null,
  judge: customJudge = null,
  rubricVersion: customRubricVersion = undefined,
}) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return makeRejectResult({
      reason: 'Submission manifest must be a JSON object',
      blockers: ['Expected a JSON object manifest'],
    });
  }

  const rawCandidate = { ...manifest };
  delete rawCandidate.audit;
  const candidateId =
    typeof rawCandidate.id === 'string' && rawCandidate.id.trim()
      ? rawCandidate.id.trim()
      : 'unknown-submission';
  const displayName =
    typeof rawCandidate?.storefront?.displayName === 'string' && rawCandidate.storefront.displayName.trim()
      ? rawCandidate.storefront.displayName.trim()
      : null;

  const needsHeadResolution =
    Boolean(rawCandidate.source && typeof rawCandidate.source === 'object' && rawCandidate.source.commit === PLACEHOLDER_SHA40);

  // Pre-validate schema, license, proprietary blocks, type subdir, and duplicates BEFORE any GitHub API call
  const preCheck = validateManifest(rawCandidate, { allowPlaceholderCommit: needsHeadResolution });
  if (!preCheck.valid) {
    return makeRejectResult({
      id: candidateId,
      displayName,
      manifest: rawCandidate,
      reason: 'Manifest failed schema/license validation',
      blockers: preCheck.errors,
    });
  }

  if (!SAFE_ID_RE.test(rawCandidate.id)) {
    return makeRejectResult({
      id: candidateId,
      displayName,
      manifest: rawCandidate,
      reason: `Unsafe manifest id "${rawCandidate.id}"`,
      blockers: [`Manifest id must match ${SAFE_ID_RE}`],
    });
  }

  const subdir = Object.prototype.hasOwnProperty.call(COMPONENT_TYPE_SUBDIRS, rawCandidate.type)
    ? COMPONENT_TYPE_SUBDIRS[rawCandidate.type]
    : null;
  if (!subdir) {
    return makeRejectResult({
      id: rawCandidate.id,
      displayName,
      manifest: rawCandidate,
      reason: `Unsupported component type "${rawCandidate.type}"`,
      blockers: [`Expected one of: ${Object.keys(COMPONENT_TYPE_SUBDIRS).join(', ')}`],
    });
  }

  const targetPrecheck = assertSafeTargetLocation(appRoot, subdir, rawCandidate.id);
  if (!targetPrecheck.ok) {
    return makeRejectResult({
      id: rawCandidate.id,
      displayName,
      manifest: rawCandidate,
      reason: targetPrecheck.error,
      blockers: [targetPrecheck.error],
    });
  }

  // Prevent overwriting/hijacking existing curated manifests or creating duplicate IDs/sources across subdirs
  const registryDir = path.join(appRoot, 'registry');
  const existing = loadRegistryManifests(registryDir);
  const candidateIdLower = rawCandidate.id.toLowerCase();
  if (existing.some((e) => e.manifest.id.toLowerCase() === candidateIdLower)) {
    return makeRejectResult({
      id: rawCandidate.id,
      displayName,
      manifest: rawCandidate,
      reason: `Manifest id "${rawCandidate.id}" already exists in registry/`,
      blockers: [`Duplicate manifest id: ${rawCandidate.id}`],
    });
  }
  const sourceKey = `${rawCandidate.source.repo.toLowerCase()}::${normalizeSourceSubpath(rawCandidate.source.path)}`;
  if (
    existing.some(
      (e) =>
        `${e.manifest.source.repo.toLowerCase()}::${normalizeSourceSubpath(e.manifest.source.path)}` ===
        sourceKey
    )
  ) {
    return makeRejectResult({
      id: rawCandidate.id,
      displayName,
      manifest: rawCandidate,
      reason: `Source "${rawCandidate.source.repo}/${rawCandidate.source.path || ''}" is already registered`,
      blockers: [`Duplicate upstream source: ${sourceKey}`],
    });
  }

  if (needsHeadResolution) {
    if (offline && !resolveHeadCommit) {
      return makeRejectResult({
        id: rawCandidate.id,
        displayName,
        manifest: rawCandidate,
        reason: 'Pending all-zero commit SHA cannot be resolved in --offline mode',
        blockers: ['Provide a 40-character pinned commit SHA or run online so HEAD can be resolved.'],
      });
    }
    try {
      const resolver = resolveHeadCommit || resolveRepoHeadCommit;
      const resolvedSha = await resolver(rawCandidate.source.repo);
      if (typeof resolvedSha !== 'string' || !SHA40_RE.test(resolvedSha)) {
        throw new Error(`Resolved commit SHA is invalid: "${String(resolvedSha)}"`);
      }
      rawCandidate.source = { ...rawCandidate.source, commit: resolvedSha };
    } catch (err) {
      return makeRejectResult({
        id: rawCandidate.id,
        displayName,
        manifest: rawCandidate,
        reason: `Failed to resolve pending upstream HEAD commit: ${err.message}`,
        blockers: [err.message],
      });
    }
    const postShaCheck = validateManifest(rawCandidate);
    if (!postShaCheck.valid) {
      return makeRejectResult({
        id: rawCandidate.id,
        displayName,
        manifest: rawCandidate,
        reason: 'Manifest failed schema validation after HEAD resolution',
        blockers: postShaCheck.errors,
      });
    }
  }

  const resolved = customJudge
    ? { judge: customJudge, rubricVersion: customRubricVersion, mode: 'custom' }
    : resolveStage2Judge({ useLlm, requireLlm });
  const cache = new InspectionCache(inspectionCachePath);

  let dirPath;
  try {
    const mat = await materialize(rawCandidate, { cacheRoot, offline });
    dirPath = mat.dirPath;
  } catch (err) {
    return makeRejectResult({
      id: rawCandidate.id,
      displayName,
      manifest: rawCandidate,
      stage2Mode: resolved.mode,
      rubricVersion: resolved.rubricVersion || null,
      reason: `Failed to materialize upstream source: ${err.message}`,
      blockers: [err.message],
    });
  }

  let res;
  try {
    res = await inspectComponent({
      dirPath,
      manifest: rawCandidate,
      cache,
      judge: resolved.judge,
      preferExternalCli,
      requireExternalCli,
      verifyMcpRegistry: Boolean(verifyMcpRegistry && !offline),
      verifyRemoteMcpLive: !offline,
      registryManifests: existing.map((e) => e.manifest),
      ...(resolved.rubricVersion ? { rubricVersion: resolved.rubricVersion } : {}),
    });
  } catch (err) {
    return makeRejectResult({
      id: rawCandidate.id,
      displayName,
      manifest: rawCandidate,
      stage2Mode: resolved.mode,
      rubricVersion: resolved.rubricVersion || null,
      reason: `Inspection threw an unexpected error: ${err.message}`,
      blockers: [err.message],
    });
  }

  if (res.decision !== 'publish') {
    return {
      ok: false,
      decision: res.decision,
      id: rawCandidate.id,
      displayName,
      reason: res.reason,
      blockers: res.blockers || [],
      feedback: res.feedback || [],
      filePath: null,
      relPath: null,
      manifest: rawCandidate,
      stage2Mode: resolved.mode,
      rubricVersion: resolved.rubricVersion || null,
      inspectionResult: res,
    };
  }

  const outCheck = validateManifest(res.compiledManifest);
  if (!outCheck.valid) {
    return makeRejectResult({
      id: rawCandidate.id,
      displayName,
      manifest: rawCandidate,
      stage2Mode: resolved.mode,
      rubricVersion: resolved.rubricVersion || null,
      reason: 'Compiled manifest failed schema validation',
      blockers: outCheck.errors,
      inspectionResult: res,
    });
  }

  if (
    res.compiledManifest.id !== rawCandidate.id ||
    res.compiledManifest.type !== rawCandidate.type
  ) {
    return makeRejectResult({
      id: rawCandidate.id,
      displayName,
      manifest: rawCandidate,
      stage2Mode: resolved.mode,
      rubricVersion: resolved.rubricVersion || null,
      reason: 'Compiled manifest changed id or type unexpectedly',
      blockers: ['id/type mismatch after inspection'],
      inspectionResult: res,
    });
  }

  const target = assertSafeTargetLocation(appRoot, subdir, rawCandidate.id);
  if (!target.ok) {
    return makeRejectResult({
      id: rawCandidate.id,
      displayName,
      manifest: rawCandidate,
      stage2Mode: resolved.mode,
      rubricVersion: resolved.rubricVersion || null,
      reason: target.error,
      blockers: [target.error],
      inspectionResult: res,
    });
  }

  if (!dryRun) {
    fs.mkdirSync(target.subdirPath, { recursive: true });
    const realRegRoot = fs.realpathSync(path.resolve(appRoot, 'registry'));
    const realSubdir = fs.realpathSync(target.subdirPath);
    if (!realSubdir.startsWith(realRegRoot + path.sep)) {
      return makeRejectResult({
        id: rawCandidate.id,
        displayName,
        manifest: rawCandidate,
        stage2Mode: resolved.mode,
        rubricVersion: resolved.rubricVersion || null,
        reason: `Registry subdir symlink escapes registry/: ${subdir}`,
        blockers: [`Unsafe symlink target for ${subdir}`],
        inspectionResult: res,
      });
    }
    try {
      fs.writeFileSync(target.filePath, JSON.stringify(res.compiledManifest, null, 2) + '\n', {
        encoding: 'utf8',
        flag: 'wx',
      });
    } catch (err) {
      return makeRejectResult({
        id: rawCandidate.id,
        displayName,
        manifest: rawCandidate,
        stage2Mode: resolved.mode,
        rubricVersion: resolved.rubricVersion || null,
        reason: `Refused to overwrite or write manifest file: ${err.message}`,
        blockers: [err.message],
        inspectionResult: res,
      });
    }
  }

  return {
    ok: true,
    decision: 'publish',
    id: rawCandidate.id,
    displayName: res.compiledManifest?.storefront?.displayName || displayName,
    reason: res.reason,
    blockers: [],
    feedback: res.feedback || [],
    filePath: dryRun ? null : target.filePath,
    relPath: target.relPath,
    manifest: res.compiledManifest,
    stage2Mode: resolved.mode,
    rubricVersion: resolved.rubricVersion || null,
    inspectionResult: res,
  };
}

function getArgValue(argv, flag) {
  let value = null;
  let found = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === flag) {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
        throw new Error(`Missing value for ${flag}`);
      }
      value = argv[++i];
      found = true;
    } else if (arg.startsWith(`${flag}=`)) {
      value = arg.slice(flag.length + 1);
      found = true;
    }
  }
  return found ? value : null;
}

function writeFileEnsureDir(filePath, content) {
  const abs = path.resolve(filePath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
}

async function runCli() {
  const argv = process.argv.slice(2);
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const appRoot = path.resolve(__dirname, '../../..');

  const issueNum = getArgValue(argv, '--issue');
  const fileArg = getArgValue(argv, '--file');
  const repo = getArgValue(argv, '--repo') || 'sidart10/skilltome';
  const jsonOut = getArgValue(argv, '--json-out');
  const commentOut = getArgValue(argv, '--comment-out');
  const prBodyOut = getArgValue(argv, '--pr-body');
  const prUrl = getArgValue(argv, '--pr-url');
  const snapshotAt = getArgValue(argv, '--snapshot-at');
  const renderCommentFrom = getArgValue(argv, '--render-comment-from');
  const requireExternalCli = argv.includes('--require-external-cli');
  const requireLlm = argv.includes('--require-llm');
  const verifyMcpRegistry = argv.includes('--verify-mcp-registry');
  const offline = argv.includes('--offline');
  const dryRun = argv.includes('--dry-run');
  const prPending = argv.includes('--pr-pending');
  const useLlm = argv.includes('--no-llm') ? false : argv.includes('--llm') ? true : 'auto';

  if (renderCommentFrom) {
    const parsedResult = JSON.parse(fs.readFileSync(path.resolve(renderCommentFrom), 'utf8'));
    if (!parsedResult || typeof parsedResult !== 'object' || !VALID_DECISIONS.has(parsedResult.decision)) {
      throw new Error('Invalid result JSON passed to --render-comment-from');
    }
    const md = formatIssueIngestComment(parsedResult, { issueNumber: issueNum, prUrl, dryRun, prPending });
    if (commentOut) {
      writeFileEnsureDir(commentOut, md + '\n');
    } else {
      console.log(md);
    }
    return;
  }

  let result;
  let issueUpdatedAt = snapshotAt || null;
  try {
    let body = '';
    if (fileArg) {
      body = fs.readFileSync(path.resolve(fileArg), 'utf8');
    } else if (issueNum) {
      if (!/^[1-9]\d*$/.test(issueNum)) {
        throw new Error(`Invalid --issue number: "${issueNum}"`);
      }
      if (!GITHUB_REPO_RE.test(repo)) {
        throw new Error(`Invalid --repo identifier: "${repo}"`);
      }
      const raw = execFileSync(
        'gh',
        ['api', `repos/${repo}/issues/${issueNum}`],
        { encoding: 'utf8' }
      );
      const issueJson = JSON.parse(raw);
      if (issueJson && typeof issueJson === 'object' && 'pull_request' in issueJson) {
        throw new Error(`Target #${issueNum} is a pull request, not an issue`);
      }
      body = issueJson?.body || '';
      if (!issueUpdatedAt && typeof issueJson?.updated_at === 'string') {
        issueUpdatedAt = issueJson.updated_at;
      }
    } else {
      throw new Error('Provide either --issue <number> or --file <path>');
    }

    const manifest = extractManifestFromIssueBody(body);
    result = await ingestManifestObject({
      manifest,
      appRoot,
      offline,
      dryRun,
      requireExternalCli,
      requireLlm,
      verifyMcpRegistry,
      useLlm,
    });
  } catch (err) {
    result = makeRejectResult({
      reason: err instanceof Error ? err.message : String(err),
      blockers: [err instanceof Error ? err.message : String(err)],
    });
  }

  const commentMd = formatIssueIngestComment(result, {
    issueNumber: issueNum,
    prUrl,
    dryRun,
    prPending,
  });
  if (jsonOut) {
    writeFileEnsureDir(jsonOut, JSON.stringify(result, null, 2) + '\n');
  }
  if (commentOut) {
    writeFileEnsureDir(commentOut, commentMd + '\n');
  }
  if (prBodyOut && result.ok) {
    const prMd = formatSubmissionPrBody(result, { issueNumber: issueNum, snapshotAt: issueUpdatedAt });
    writeFileEnsureDir(prBodyOut, prMd + '\n');
  }

  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) {
    process.exitCode = 1;
  }
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
})();
if (isMain) {
  await runCli();
}
