import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateManifest } from '@skilltome/schema';
import {
  PLACEHOLDER_PENDING_COMMIT,
  buildSubmissionPayload,
  parseGitHubRepoUrl,
} from '../src/lib/submission.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.join(__dirname, '..');

describe('@skilltome/web submission helper — URL parsing & validation', () => {
  it('parses standard GitHub URLs, .git URLs, /tree/ subpaths, and owner/repo shorthand', () => {
    const a = parseGitHubRepoUrl('https://github.com/openai/skills');
    assert.equal(a.valid, true);
    assert.equal(a.repo, 'openai/skills');
    assert.equal(a.extractedPath, '');

    const b = parseGitHubRepoUrl('https://github.com/openai/skills.git');
    assert.equal(b.valid, true);
    assert.equal(b.repo, 'openai/skills');

    const c = parseGitHubRepoUrl('https://github.com/openai/skills/tree/main/skills/transcribe');
    assert.equal(c.valid, true);
    assert.equal(c.repo, 'openai/skills');
    assert.equal(c.extractedPath, 'skills/transcribe');

    const d = parseGitHubRepoUrl('cloudflare/skills');
    assert.equal(d.valid, true);
    assert.equal(d.repo, 'cloudflare/skills');
  });

  it('rejects non-GitHub URLs, malformed inputs, and embedded path traversal', () => {
    assert.equal(parseGitHubRepoUrl('https://gitlab.com/owner/repo').valid, false);
    assert.equal(parseGitHubRepoUrl('javascript:alert(1)').valid, false);
    assert.equal(parseGitHubRepoUrl('not-a-repo').valid, false);
    assert.equal(
      parseGitHubRepoUrl('https://github.com/owner/repo/tree/main/../../etc/passwd').valid,
      false
    );
  });

  it('rejects proprietary, copyleft, invalid SPDX licenses, and blocked proprietary sources', () => {
    const base = {
      repoUrl: 'https://github.com/example-org/cool-skill',
      path: 'skills/notes',
      type: 'skill',
      category: 'writing',
      displayName: 'Notes Polisher',
      tagline: 'Turns rough meeting notes into clean action items.',
      highlights: 'Fast setup, Clean output',
    };

    for (const badLicense of ['GPL-3.0', 'AGPL-3.0', 'UNLICENSED', 'Proprietary', '']) {
      const res = buildSubmissionPayload({ ...base, license: badLicense });
      assert.equal(res.valid, false, `Expected license "${badLicense}" to be rejected`);
      assert.ok(res.errors.some((e) => e.toLowerCase().includes('license')));
    }

    const blockedAnthropic = buildSubmissionPayload({
      ...base,
      repoUrl: 'https://github.com/anthropics/skills',
      path: 'document-skills/docx',
      license: 'MIT',
    });
    assert.equal(blockedAnthropic.valid, false);
    assert.ok(blockedAnthropic.errors.some((e) => e.toLowerCase().includes('blocked proprietary')));
  });

  it('blocks path traversal and unsafe subfolder paths', () => {
    const base = {
      repoUrl: 'https://github.com/example-org/cool-skill',
      type: 'skill',
      category: 'everyday',
      license: 'MIT',
      displayName: 'Safe Helper',
      tagline: 'Helps organize daily tasks without clutter.',
      highlights: 'Clean flow, Everyday ready',
    };

    for (const badPath of ['../secret', 'skills/../../etc', '/leading/slash', 'trailing/slash/', 'win\\path']) {
      const res = buildSubmissionPayload({ ...base, path: badPath });
      assert.equal(res.valid, false, `Expected unsafe path "${badPath}" to be rejected`);
      assert.ok(res.errors.some((e) => e.toLowerCase().includes('safe relative path')));
    }
  });

  it('generates a schema-valid pointer manifest and pre-filled GitHub Issue URL', () => {
    const res = buildSubmissionPayload({
      repoUrl: 'https://github.com/example-org/meeting-polisher',
      path: 'skills/polisher',
      type: 'skill',
      category: 'writing',
      license: 'Apache-2.0',
      displayName: 'Meeting Polisher',
      tagline: 'Turns rough call notes into clear action items and owners.',
      highlights: ['Clear summaries', 'Action owners', 'Fast setup'],
    });

    assert.equal(res.valid, true, res.errors.join('; '));
    assert.equal(res.needsCommitPinning, true);
    assert.equal(res.manifestPreview.source.commit, PLACEHOLDER_PENDING_COMMIT);

    // Pending placeholder SHA must be rejected by default and allowed only in preview mode
    assert.equal(validateManifest(res.manifestPreview).valid, false);
    const schemaRes = validateManifest(res.manifestPreview, { allowPlaceholderCommit: true });
    assert.equal(schemaRes.valid, true, schemaRes.errors.join('; '));

    // Pre-filled GitHub Issue URL checks
    assert.ok(res.githubIssueUrl.startsWith('https://github.com/sidart10/skilltome/issues/new?'));
    const parsedUrl = new URL(res.githubIssueUrl);
    assert.ok(parsedUrl.searchParams.get('title').includes('Meeting Polisher'));
    assert.ok(parsedUrl.searchParams.get('labels').includes('stage-1-gate'));
    const body = parsedUrl.searchParams.get('body');
    assert.ok(body.includes('example-org/meeting-polisher'));
    assert.ok(body.includes('Apache-2.0'));
    assert.ok(body.includes('Stage 1'));
    assert.ok(body.includes('Stage 2'));

    // With explicit 40-char commit SHA
    const pinnedSha = '49f948faa9258a0c61caceaf225e179651397431';
    const pinnedRes = buildSubmissionPayload({
      repoUrl: 'example-org/meeting-polisher',
      path: 'skills/polisher',
      commit: pinnedSha,
      type: 'skill',
      category: 'writing',
      license: 'MIT',
      displayName: 'Meeting Polisher',
      tagline: 'Turns rough call notes into clear action items and owners.',
      highlights: 'Clear summaries, Action owners',
    });
    assert.equal(pinnedRes.valid, true);
    assert.equal(pinnedRes.needsCommitPinning, false);
    assert.equal(pinnedRes.manifestPreview.source.commit, pinnedSha);
  });

  it('SubmitRepoForm.tsx and submit.astro contain zero hardcoded hex/rgb/hsl color literals', () => {
    const filesToCheck = ['src/components/SubmitRepoForm.tsx', 'src/pages/submit.astro'];
    for (const rel of filesToCheck) {
      const content = fs
        .readFileSync(path.join(webRoot, rel), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '');
      assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(content), false, `Hex literal found in ${rel}`);
      assert.equal(/\brgba?\s*\(/i.test(content), false, `rgb() literal found in ${rel}`);
      assert.equal(/\bhsla?\s*\(/i.test(content), false, `hsl() literal found in ${rel}`);
    }
  });
});
