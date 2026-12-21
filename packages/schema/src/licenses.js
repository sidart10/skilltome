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
