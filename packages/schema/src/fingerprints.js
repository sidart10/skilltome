/**
 * Node.js SHA-256 content fingerprinting helpers for Skilltome's proprietary
 * document-skill defense-in-depth checks. Separated from `./licenses.js` so
 * browser bundles (`apps/web`) never pull in `node:crypto`.
 */
import crypto from 'node:crypto';
import {
  isBlockedProprietaryFingerprint,
  normalizeTextForFingerprint,
} from './licenses.js';

/**
 * Computes the SHA-256 hex digest of a Buffer or string.
 * When `normalize` is true, normalizes CRLF -> LF and trims outer whitespace first.
 * @param {Buffer | string} input
 * @param {{ normalize?: boolean }} [options]
 */
export function computeContentFingerprint(input, { normalize = false } = {}) {
  const hash = crypto.createHash('sha256');
  if (normalize) {
    const text = Buffer.isBuffer(input) ? input.toString('utf8') : String(input ?? '');
    hash.update(normalizeTextForFingerprint(text), 'utf8');
  } else if (Buffer.isBuffer(input)) {
    hash.update(input);
  } else {
    hash.update(String(input ?? ''), 'utf8');
  }
  return hash.digest('hex');
}

/**
 * Returns true if either the raw or normalized SHA-256 digest of `input` matches
 * a blocked proprietary Anthropic document-skill fingerprint.
 * @param {Buffer | string} input
 */
export function isBlockedProprietaryContent(input) {
  if (input === null || input === undefined) return false;
  const rawHash = computeContentFingerprint(input, { normalize: false });
  if (isBlockedProprietaryFingerprint(rawHash)) return true;
  const normHash = computeContentFingerprint(input, { normalize: true });
  return isBlockedProprietaryFingerprint(normHash);
}
