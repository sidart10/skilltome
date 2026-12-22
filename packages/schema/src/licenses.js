/**
 * Permissive SPDX license policy for Skilltome's pointer-first registry.
 *
 * Locked invariant: only verified permissive licenses are eligible.
 * Proprietary, unlicensed, copyleft, and Anthropic's 13 no-redistribution
 * document-skills are strictly blocked from catalog ingestion.
 *
 * Browser-safe module: zero `node:*` imports (see `./fingerprints.js` for Node SHA-256 helpers).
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
 * Canonical restricted/copyleft/proprietary license patterns covering full clauses
 * and short SPDX identifiers. Shared by schema, crawler, and Stage 1 inspector.
 */
export const RESTRICTED_LICENSE_PATTERNS = Object.freeze([
  /all rights reserved[\s\S]{0,400}(?:may not|not permitted)[\s\S]{0,300}(?:distribute|reproduce|copy|derivative)/i,
  /additional restrictions:[\s\S]{0,300}extract these materials/i,
  /\bGNU\s+(?:AFFERO\s+|LESSER\s+|LIBRARY\s+)?GENERAL\s+PUBLIC\s+LICENSE\b/i,
  /\bServer\s+Side\s+Public\s+License\b/i,
  /\bBusiness\s+Source\s+License\b/i,
  /\bFunctional\s+Source\s+License\b/i,
  /\bCreative\s+Commons[\s\S]{0,80}(?:NonCommercial|ShareAlike|NoDerivatives|NoDerivs)\b/i,
  /\bElastic\s+License\b/i,
  /\bMozilla\s+Public\s+License\b/i,
  /\bCommons\s+Clause\b/i,
  /\bPolyForm\b/i,
  /\bnon-commercial\s+use\s+only\b/i,
  /\bno\s+redistribution\b/i,
  /\b(?:A|L)?GPL(?:(?:v|-|\s)?[0-9]+(?:\.[0-9]+)*)?(?:-only|-or-later)?\b/i,
  /\bMPL(?:(?:v|-|\s)?[0-9]+(?:\.[0-9]+)*)\b/i,
  /\bSSPL(?:(?:v|-|\s)?[0-9]+(?:\.[0-9]+)*)?\b/i,
  /\bB(?:U)?SL(?:(?:v|-|\s)?[0-9]+(?:\.[0-9]+)*)?\b/i,
  /\bFSL(?:(?:v|-|\s)?[0-9]+(?:\.[0-9]+)*)?\b/i,
  /\bCC-BY-(?:NC|SA|ND)(?:-[0-9.]+)?\b/i,
  /\bEUPL(?:(?:v|-|\s)?[0-9]+(?:\.[0-9]+)*)?\b/i,
  /\bCDDL(?:(?:v|-|\s)?[0-9]+(?:\.[0-9]+)*)?\b/i,
  /\bEPL(?:(?:v|-|\s)?[0-9]+(?:\.[0-9]+)*)?\b/i,
]);

/**
 * SHA-256 content fingerprints (raw and normalized LF/trimmed) of Anthropic's
 * 13 proprietary document-skills and proprietary LICENSE.txt across both upstream
 * `anthropics/skills` and known redistributed mirror variants.
 * (xlsx and xlsx-official produce identical raw & normalized digests: 16 unique mirror hashes.)
 */
const _PROPRIETARY_FINGERPRINT_SET = new Set([
    // Proprietary Anthropic document-skill LICENSE.txt (normalized)
    'aeebbce5340433ffe11573d0dab76f753526b908183d7bb31a5fe551607a2f17',
    // Mirror variants (raw + normalized): docx, docx-official, pdf, pdf-anthropic, pdf-official, pptx, pptx-official, xlsx, xlsx-official
    'cfbabd72b1aec7dfaad988fb6e5e16b27dc744b9a00cae15db9045e95f53903e',
    '01572ce27af9c1d387e64a7c0f0f522ec74f6f15512f9905f825bb8543671f50',
    'cb41825956bd0be5e0d85aa86e93575604fc62f56d6cbbc8c17d368652b87576',
    '960779f72e992d2842d22bd6086f7660d5f92c1013f5d7899b219a10ebbb369c',
    '9f78b8359fbd4943ad260a7a1e436e5a96503406d6c34e99f69223d647d85b9c',
    '45ae673774c27895b1f34169da0358a9db41785c91cda0fca4d4297ecb5c0160',
    'c8dbf7121618163b2acb01523e2baf1279f7ade9c2c1ad4dd3b11973bd23d6fc',
    '16ce69f8bcda1989ddd7019fea8e4a7a682481d2e794d379669ca76c5a352916',
    'ff39f81a49a52268a6bee60b9e2c047d4c19e425a44f55fd0305510f4a0f3822',
    'b6fa67bf4b715ee3ee3cba65e00c944586a991158a513bfd82c006ac8741d412',
    'e5b0df918cbe9d62508b3cf808d73899633f82fc19f6258a25ef9f0de7e62125',
    'd42e267f0e8aaa83705d9c842c786558b1645ef413c867c3abe3b5bbd702809b',
    '33fd320b9c002a97aa27baf3d2c2bcc76674cf0aede9110a08b1a160efa74b0f',
    '5db5572ad6830f63cb3e92a0b5b8a1cb36a6644c3fc69509df9d93726cda4625',
    'dd316db7785a6be12966c2a2d848931fbf5f518b3cdb0a66fa62ee835ead1cfc',
    '3c6cffe03ba8cad5e6b1fe3eadff069407be41eeb929c8a7f86855f69303838d',
    // Upstream anthropics/skills (raw + normalized): docx, pdf, pptx, xlsx, doc-coauthoring
    '895d5aa6c4cd98e4aed4c995d846f056f3549086e79bcd6617afea6014f82288',
    'd166fdfe71fd3175bed377dfa9a195575c36f23659a6988a4612c74873f945ef',
    'd1c7caf5f35eb7d37877dd7fc33a095037be2b34fb5d2f7f4d43bde3165bb4ee',
    'a0b7693ae36afef88b92fad7ef42ddce880e76418090e8be12a4922522423589',
    '598c981d93f2173b251f86a4bc94e9fb4e4f5ddaa314ba2dd4eca24b7a07808e',
    'c9ff147c5adc91756c3ae6642db06223e783739efe395dea136e064eb4c54ee5',
    'f32b1c2b5d5d31e02964df110d6489613d9345f86830c118cfe24159d8448ce6',
    '58abb7a99900bfc433f803ecd9a9f53dd3db6699cf5dc47c8b09bd07a963c357',
    '2e47d78846faeea4a56e9809c52700087a15a2155a3f293a3efbaded81398ef4',
    'b32381e692b3773a2c37bdce7b1adf084aaaaedfcae15e6d2d7a9f5662f2369b',
]);

export const PROPRIETARY_CONTENT_FINGERPRINTS = Object.freeze({
  has: (sha256) => _PROPRIETARY_FINGERPRINT_SET.has(sha256),
  size: _PROPRIETARY_FINGERPRINT_SET.size,
  [Symbol.iterator]: () => _PROPRIETARY_FINGERPRINT_SET.values(),
});

/**
 * Checks whether an SPDX identifier is allowed for Skilltome catalog listing.
 * @param {string} spdx
 */
export function isAllowedLicense(spdx) {
  return typeof spdx === 'string' && ALLOWED_SPDX_LICENSES.includes(spdx);
}

/**
 * Returns true if text contains any restricted, copyleft, or proprietary clause or short SPDX token.
 * @param {unknown} text
 */
export function isRestrictedLicenseText(text) {
  const input = String(text ?? '');
  if (!input) return false;
  const isBoostSoftwareLicense = /\bBoost\s+Software\s+License\b/i.test(input);
  return RESTRICTED_LICENSE_PATTERNS.some((pat) => {
    if (isBoostSoftwareLicense && pat.source.includes('B(?:U)?SL') && !/\bBusiness\s+Source\s+License\b/i.test(input) && !/\bBUSL/i.test(input)) {
      return false;
    }
    return pat.test(input);
  });
}

/**
 * Normalizes text for stable SHA-256 content fingerprinting (CRLF -> LF, trim outer whitespace).
 * @param {unknown} text
 */
export function normalizeTextForFingerprint(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').trim();
}

/**
 * Checks whether a lowercase hex SHA-256 digest matches a blocked proprietary document-skill fingerprint.
 * @param {unknown} sha256
 */
export function isBlockedProprietaryFingerprint(sha256) {
  if (typeof sha256 !== 'string') return false;
  return PROPRIETARY_CONTENT_FINGERPRINTS.has(sha256.trim().toLowerCase());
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
 * parent directories such as `skills` or repo root `""` must specify explicit safe `include` paths).
 * @param {string} repo
 */
export function hasBlockedProprietaryPaths(repo) {
  if (typeof repo !== 'string') return false;
  const normalizedRepo = repo.toLowerCase();
  return BLOCKED_PROPRIETARY_SOURCES.some((rule) => rule.repo === normalizedRepo);
}

/**
 * Returns true if `sourcePath` is a parent directory (or repo root `""`) that encompasses a known
 * proprietary subdir inside a repo listed in BLOCKED_PROPRIETARY_SOURCES.
 * @param {string} repo
 * @param {string} sourcePath
 */
export function isParentOfBlockedProprietarySource(repo, sourcePath = '') {
  if (!hasBlockedProprietaryPaths(repo)) return false;
  let clean = String(sourcePath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase();
  while (clean.startsWith('./')) clean = clean.slice(2);
  if (!clean || clean === '.') return true;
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
      'cli-tool/components/skills/document-processing/doc-coauthoring',
      'cli-tool/components/skills/document-skills/docx',
      'cli-tool/components/skills/document-skills/pdf',
      'cli-tool/components/skills/document-skills/pptx',
      'cli-tool/components/skills/document-skills/xlsx',
      'cli-tool/components/skills/document-skills/doc-coauthoring',
      'document-processing/docx',
      'document-skills/docx',
    ],
  };
  const probes = probePathsByRepo[repoLower] || [];
  return probes.some((probe) => probe.startsWith(`${clean}/`) || probe === clean);
}
