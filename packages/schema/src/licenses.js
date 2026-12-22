/**
 * Permissive SPDX license policy for Skilltome's pointer-first registry.
 *
 * Locked invariant: only verified permissive licenses are eligible.
 * Proprietary, unlicensed, copyleft, and Anthropic's 13 no-redistribution
 * document-skills are strictly blocked from catalog ingestion.
 */

export const ALLOWED_SPDX_LICENSES = Object.freeze([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'Zlib',
  'CC0-1.0',
  'CC-BY-4.0',
]);

export const BLOCKED_PROPRIETARY_SOURCES = Object.freeze([
  { repo: 'anthropics/skills', pathPattern: /(^|\/)(document-skills\/)?(docx|pdf|pptx|xlsx|doc-coauthoring)(-official|-anthropic)?(\/|$)/i },
  { repo: 'openai/skills', pathPattern: /(^|\/)pdf(\/|$)/i },
  { repo: 'davila7/claude-code-templates', pathPattern: /(^|\/)(document-processing|document-skills)\/(docx|pdf|pptx|xlsx|doc-coauthoring)(-official|-anthropic)?(\/|$)/i },
]);

/**
 * Checks whether an SPDX identifier is allowed for Skilltome catalog listing.
 * @param {string} spdx
 */
export function isAllowedLicense(spdx) {
  return typeof spdx === 'string' && ALLOWED_SPDX_LICENSES.includes(spdx);
}

/**
 * Defense-in-depth check blocking known proprietary no-redistribution paths
 * even if someone mislabels their SPDX license in a PR.
 * @param {string} repo
 * @param {string} sourcePath
 */
export function isBlockedProprietarySource(repo, sourcePath = '') {
  if (typeof repo !== 'string') return false;
  const normalizedRepo = repo.toLowerCase();
  const normalizedPath = String(sourcePath || '');
  return BLOCKED_PROPRIETARY_SOURCES.some(
    (rule) => rule.repo === normalizedRepo && rule.pathPattern.test(normalizedPath)
  );
}

/**
 * Returns true when `repo` appears in BLOCKED_PROPRIETARY_SOURCES (meaning
 * parent directories such as `skills` must specify explicit safe `include` paths).
 * @param {string} repo
 */
export function hasBlockedProprietaryPaths(repo) {
  if (typeof repo !== 'string') return false;
  const normalizedRepo = repo.toLowerCase();
  return BLOCKED_PROPRIETARY_SOURCES.some((rule) => rule.repo === normalizedRepo);
}

/**
 * Returns true if `sourcePath` is a parent directory that could encompass a known
 * proprietary subdir inside a repo listed in BLOCKED_PROPRIETARY_SOURCES.
 * @param {string} repo
 * @param {string} sourcePath
 */
export function isParentOfBlockedProprietarySource(repo, sourcePath = '') {
  if (!hasBlockedProprietaryPaths(repo)) return false;
  const clean = String(sourcePath || '').replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!clean) return false;
  const repoLower = repo.toLowerCase();
  const probePathsByRepo = {
    'anthropics/skills': [
      'skills/docx',
      'skills/pdf',
      'skills/pptx',
      'skills/xlsx',
      'skills/doc-coauthoring',
      'document-skills/docx',
      'document-skills/pdf',
      'document-skills/pptx',
      'document-skills/xlsx',
      'document-skills/doc-coauthoring',
    ],
    'openai/skills': ['skills/.curated/pdf', 'skills/pdf', 'pdf'],
    'davila7/claude-code-templates': [
      'cli-tool/components/skills/document-processing/docx',
      'cli-tool/components/skills/document-processing/pdf',
      'cli-tool/components/skills/document-processing/pptx',
      'cli-tool/components/skills/document-processing/xlsx',
      'document-processing/docx',
      'document-skills/docx',
    ],
  };
  const probes = probePathsByRepo[repoLower] || [];
  return probes.some((probe) => probe.startsWith(`${clean}/`) || probe === clean);
}
