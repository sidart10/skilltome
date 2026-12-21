import {
  ALLOWED_SPDX_LICENSES,
  ARTIFACT_SEEDS,
  COMPONENT_TYPES,
  isAllowedLicense,
  isBlockedProprietarySource,
  isSafeRelativePath,
  validateManifest,
} from '@skilltome/schema';

export const DEFAULT_SUBMISSION_REPO = 'sidart10/skilltome';
export const PLACEHOLDER_PENDING_COMMIT = '0'.repeat(40);

const GITHUB_OWNER_REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

function sanitizeIssueInline(val, maxLen = 120) {
  return String(val || '')
    .replace(/[\r\n\t\x00-\x1f\x7f`]/g, ' ')
    .replace(/@(?=[A-Za-z0-9_])/g, '@\u200b')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}
const SHA40_RE = /^[0-9a-f]{40}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const CATEGORY_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

/**
 * Turns arbitrary text into a clean lowercase kebab-case slug (3-64 chars).
 * @param {string} raw
 */
export function slugifyId(raw) {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 64)
    .replace(/-+$/g, '');
  if (cleaned.length >= 3) return cleaned;
  return cleaned ? `${cleaned}-ability` : '';
}

/**
 * Parses a GitHub repository URL or `owner/repo` shorthand.
 * Accepts:
 * - `https://github.com/owner/repo`
 * - `https://github.com/owner/repo.git`
 * - `https://github.com/owner/repo/tree/<ref>/<subpath>`
 * - `https://github.com/owner/repo/blob/<ref>/<subpath>`
 * - `owner/repo`
 * Rejects non-GitHub hosts, malformed repos, or traversal in embedded subpaths.
 * @param {unknown} rawInput
 */
export function parseGitHubRepoUrl(rawInput) {
  if (typeof rawInput !== 'string' || rawInput.trim().length === 0) {
    return { valid: false, error: 'GitHub repository URL is required.' };
  }

  const trimmed = rawInput.trim();

  // Shorthand owner/repo
  if (!trimmed.includes('://') && !trimmed.startsWith('github.com/')) {
    const withoutGit = trimmed.replace(/\.git$/i, '');
    if (GITHUB_OWNER_REPO_RE.test(withoutGit)) {
      return {
        valid: true,
        repo: withoutGit,
        extractedPath: '',
        extractedRef: '',
      };
    }
    return {
      valid: false,
      error: 'Enter a valid GitHub URL (https://github.com/owner/repo) or owner/repo shorthand.',
    };
  }

  const normalizedUrl = trimmed.startsWith('github.com/') ? `https://${trimmed}` : trimmed;

  let parsed;
  try {
    parsed = new URL(normalizedUrl);
  } catch {
    return {
      valid: false,
      error: 'Enter a valid GitHub URL (https://github.com/owner/repo).',
    };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, error: 'Repository URL must use https://github.com/owner/repo.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') {
    return { valid: false, error: 'Only public GitHub repositories (github.com) are supported.' };
  }

  // Inspect raw pathname before URL normalization could hide ".." if encoded
  let decodedPathname;
  try {
    decodedPathname = decodeURIComponent(parsed.pathname);
  } catch {
    return { valid: false, error: 'Repository URL contains invalid URL encoding.' };
  }

  if (decodedPathname.includes('..') || decodedPathname.includes('\\')) {
    return { valid: false, error: 'Repository URL path cannot contain path traversal segments.' };
  }

  const segments = decodedPathname.split('/').filter(Boolean);
  if (segments.length < 2) {
    return { valid: false, error: 'GitHub URL must include both owner and repository name.' };
  }

  const owner = segments[0];
  const repoName = segments[1].replace(/\.git$/i, '');
  const repo = `${owner}/${repoName}`;

  if (!GITHUB_OWNER_REPO_RE.test(repo)) {
    return { valid: false, error: 'GitHub repository owner/name contains invalid characters.' };
  }

  let extractedRef = '';
  let extractedPath = '';

  if (segments.length >= 4 && (segments[2] === 'tree' || segments[2] === 'blob')) {
    extractedRef = segments[3];
    extractedPath = segments.slice(4).join('/');
    if (!isSafeRelativePath(extractedPath)) {
      return { valid: false, error: 'Subfolder path inside the GitHub URL is not a safe relative path.' };
    }
  } else if (segments.length > 2) {
    return {
      valid: false,
      error: 'Use the repository root URL or a /tree/<branch>/<subfolder> URL.',
    };
  }

  return {
    valid: true,
    repo,
    extractedPath,
    extractedRef,
  };
}

/**
 * Normalizes highlights from either an array or comma-separated string.
 * @param {string | string[] | undefined} rawHighlights
 */
export function normalizeHighlights(rawHighlights) {
  if (Array.isArray(rawHighlights)) {
    return rawHighlights.map((h) => String(h).trim()).filter(Boolean);
  }
  if (typeof rawHighlights === 'string') {
    return rawHighlights
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * Validates submission form inputs, builds a pointer-manifest preview conforming to
 * @skilltome/schema, and generates a pre-filled GitHub Issue URL targeting the Stage 1 + Stage 2 gate.
 * @param {object} input
 * @param {{ targetRepo?: string }} [options]
 */
export function buildSubmissionPayload(input, options = {}) {
  const errors = [];
  const data = input && typeof input === 'object' ? input : {};
  const targetRepo = options.targetRepo || DEFAULT_SUBMISSION_REPO;

  const repoParsed = parseGitHubRepoUrl(data.repoUrl);
  if (!repoParsed.valid) {
    errors.push(repoParsed.error);
  }

  const rawPath =
    typeof data.path === 'string' && data.path.trim().length > 0
      ? data.path.trim()
      : repoParsed.valid
        ? repoParsed.extractedPath
        : '';

  if (!isSafeRelativePath(rawPath)) {
    errors.push(
      'Subfolder path must be a safe relative path (no leading/trailing slashes, backslashes, or "..").'
    );
  }

  const rawCommit = typeof data.commit === 'string' ? data.commit.trim().toLowerCase() : '';
  const needsCommitPinning = rawCommit.length === 0;
  if (!needsCommitPinning && !SHA40_RE.test(rawCommit)) {
    errors.push('Commit SHA must be a 40-character lowercase hex git SHA (or leave blank for CI pinning).');
  }

  const type = typeof data.type === 'string' ? data.type.trim().toLowerCase() : 'skill';
  if (!COMPONENT_TYPES.includes(type)) {
    errors.push(`Component type must be one of: ${COMPONENT_TYPES.join(', ')}.`);
  }

  const category = typeof data.category === 'string' ? data.category.trim().toLowerCase() : '';
  if (!CATEGORY_SLUG_RE.test(category)) {
    errors.push('Category must be a lowercase kebab-case slug (3-32 chars, e.g. "writing", "design").');
  }

  const license = typeof data.license === 'string' ? data.license.trim() : '';
  if (!isAllowedLicense(license)) {
    errors.push(
      `Only permissive SPDX licenses are accepted (${ALLOWED_SPDX_LICENSES.join(', ')}). Proprietary and copyleft licenses cannot be listed.`
    );
  }

  if (repoParsed.valid && isSafeRelativePath(rawPath) && isBlockedProprietarySource(repoParsed.repo, rawPath)) {
    errors.push(
      'This upstream path points to a blocked proprietary no-redistribution skill and cannot be submitted.'
    );
  }

  const displayName = typeof data.displayName === 'string' ? data.displayName.trim() : '';
  if (displayName.length < 2 || displayName.length > 48) {
    errors.push('Display name must be 2-48 characters.');
  }

  const tagline = typeof data.tagline === 'string' ? data.tagline.trim() : '';
  if (tagline.length < 10 || tagline.length > 120) {
    errors.push('Tagline must be a concise plain-English sentence (10-120 characters).');
  }

  const plainSummary = typeof data.plainSummary === 'string' ? data.plainSummary.trim() : '';
  if (plainSummary.length > 0 && (plainSummary.length < 20 || plainSummary.length > 360)) {
    errors.push('Plain-English summary, when provided, must be 20-360 characters.');
  }

  const highlights = normalizeHighlights(data.highlights);
  if (highlights.length < 2 || highlights.length > 4) {
    errors.push('Provide 2-4 short plain-English highlights (comma-separated).');
  } else if (!highlights.every((h) => h.length >= 2 && h.length <= 32)) {
    errors.push('Each highlight must be 2-32 characters.');
  }

  const artifactSeed =
    typeof data.artifactSeed === 'string' && ARTIFACT_SEEDS.includes(data.artifactSeed)
      ? data.artifactSeed
      : ARTIFACT_SEEDS[0];

  const derivedId =
    typeof data.id === 'string' && data.id.trim().length > 0
      ? data.id.trim().toLowerCase()
      : slugifyId(
          displayName ||
            (rawPath ? rawPath.split('/').pop() : '') ||
            (repoParsed.valid ? repoParsed.repo.split('/')[1] : '')
        );

  if (!SLUG_RE.test(derivedId)) {
    errors.push('Ability id must be a lowercase kebab-case slug (3-64 characters).');
  }

  if (errors.length > 0) {
    return {
      valid: false,
      errors,
      normalized: null,
      manifestPreview: null,
      needsCommitPinning,
      issueTitle: '',
      issueBody: '',
      githubIssueUrl: '',
    };
  }

  const manifestPreview = {
    id: derivedId,
    type,
    source: {
      repo: repoParsed.repo,
      path: rawPath,
      commit: needsCommitPinning ? PLACEHOLDER_PENDING_COMMIT : rawCommit,
      license,
    },
    storefront: {
      displayName,
      category,
      tagline,
      ...(plainSummary ? { plainSummary } : {}),
      highlights,
      artifactSeed,
    },
  };

  const schemaCheck = validateManifest(manifestPreview, {
    allowPlaceholderCommit: needsCommitPinning,
  });
  if (!schemaCheck.valid) {
    return {
      valid: false,
      errors: schemaCheck.errors,
      normalized: null,
      manifestPreview: null,
      needsCommitPinning,
      issueTitle: '',
      issueBody: '',
      githubIssueUrl: '',
    };
  }

  const safeName = sanitizeIssueInline(displayName, 80);
  const safePath = sanitizeIssueInline(rawPath, 200);
  const issueTitle = `[Ability Submission] ${safeName} (${repoParsed.repo})`;
  const commitNote = needsCommitPinning
    ? '_Not provided — Stage 1 CI will resolve and pin the exact 40-character HEAD commit SHA._'
    : `\`${rawCommit}\``;

  const issueBody = [
    '## Upstream Repository',
    `- **Repository:** \`${repoParsed.repo}\``,
    `- **Subfolder path:** ${safePath ? `\`${safePath}\`` : '_(repository root)_'}`,
    `- **Pinned commit SHA:** ${commitNote}`,
    `- **Component type:** \`${type}\``,
    `- **Category:** \`${category}\``,
    `- **Permissive SPDX license:** \`${license}\``,
    '',
    '## Proposed Pointer Manifest',
    '```json',
    JSON.stringify(manifestPreview, null, 2),
    '```',
    '',
    '## Automated Inspection Gate Checklist',
    '- [ ] **Stage 1:** SPDX permissive license allowlist, 40-char commit SHA pinning, NVIDIA SkillSpector static checks, and 6-agent compatibility matrix',
    '- [ ] **Stage 2:** Agentic security audit and 5-axis Anti-Slop Quality Judge (>= 70 Listed, >= 85 Featured)',
  ].join('\n');

  const params = new URLSearchParams({
    title: issueTitle,
    labels: 'ability-submission,stage-1-gate',
    body: issueBody,
  });

  const githubIssueUrl = `https://github.com/${targetRepo}/issues/new?${params.toString()}`;

  return {
    valid: true,
    errors: [],
    normalized: {
      id: derivedId,
      repo: repoParsed.repo,
      path: rawPath,
      commit: rawCommit || null,
      type,
      category,
      license,
      displayName,
      tagline,
      plainSummary: plainSummary || null,
      highlights,
      artifactSeed,
    },
    manifestPreview,
    needsCommitPinning,
    issueTitle,
    issueBody,
    githubIssueUrl,
  };
}
