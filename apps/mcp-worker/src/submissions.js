import {
  ALLOWED_SPDX_LICENSES,
  isAllowedLicense,
  isBlockedProprietarySource,
  validateManifest,
} from '@skilltome/schema';

const SUBMISSION_REPO = 'sidart10/skilltome';
const SUBMISSION_ISSUE_PREFIX = `https://github.com/${SUBMISSION_REPO}/issues/`;
const PLACEHOLDER_SHA40 = '0'.repeat(40);
const MAX_SUBMISSION_BYTES = 32_768;

function sanitizeInlineMarkdown(val, maxLen = 120) {
  return String(val || '')
    .replace(/[\r\n\t\x00-\x1f\x7f`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function canonicalizeManifest(raw) {
  if (!isPlainObject(raw) || !isPlainObject(raw.source) || !isPlainObject(raw.storefront)) {
    return null;
  }
  const source = {
    repo: typeof raw.source.repo === 'string' ? raw.source.repo.trim() : '',
    path: sanitizeInlineMarkdown(raw.source.path || '', 200),
    commit: typeof raw.source.commit === 'string' ? raw.source.commit.trim() : '',
    license: typeof raw.source.license === 'string' ? raw.source.license.trim() : '',
  };
  if (Array.isArray(raw.source.include)) {
    source.include = raw.source.include.filter((x) => typeof x === 'string').slice(0, 20);
  }
  if (Array.isArray(raw.source.requires)) {
    source.requires = raw.source.requires.filter((x) => typeof x === 'string').slice(0, 20);
  }

  const storefront = {
    displayName: sanitizeInlineMarkdown(raw.storefront.displayName, 80),
    category: typeof raw.storefront.category === 'string' ? raw.storefront.category.trim() : '',
    tagline: sanitizeInlineMarkdown(raw.storefront.tagline, 180),
    highlights: Array.isArray(raw.storefront.highlights)
      ? raw.storefront.highlights
          .filter((x) => typeof x === 'string')
          .map((x) => sanitizeInlineMarkdown(x, 40))
          .filter(Boolean)
          .slice(0, 4)
      : [],
    artifactSeed:
      typeof raw.storefront.artifactSeed === 'string' ? raw.storefront.artifactSeed.trim() : '',
  };
  if (typeof raw.storefront.plainSummary === 'string' && raw.storefront.plainSummary.trim()) {
    storefront.plainSummary = sanitizeInlineMarkdown(raw.storefront.plainSummary, 320);
  }
  if (Array.isArray(raw.storefront.tags)) {
    storefront.tags = raw.storefront.tags
      .filter((x) => typeof x === 'string')
      .map((x) => sanitizeInlineMarkdown(x, 32))
      .filter(Boolean)
      .slice(0, 8);
  }
  if (typeof raw.storefront.experimental === 'boolean') {
    storefront.experimental = raw.storefront.experimental;
  }

  return {
    id: typeof raw.id === 'string' ? raw.id.trim() : '',
    type: typeof raw.type === 'string' ? raw.type.trim() : '',
    source,
    storefront,
  };
}

function buildFallbackIssueUrl(manifest, needsCommitPinning) {
  const safeName = sanitizeInlineMarkdown(manifest.storefront.displayName, 80).replace(/@/g, '');
  const title = `[Ability Submission] ${safeName} (${manifest.source.repo})`;
  const commitNote = needsCommitPinning
    ? '_Not provided — Stage 1 CI will resolve and pin the exact 40-character HEAD commit SHA._'
    : `\`${manifest.source.commit}\``;
  const safePath = sanitizeInlineMarkdown(manifest.source.path || '', 200);
  const body = [
    '## Upstream Repository',
    `- **Repository:** \`${manifest.source.repo}\``,
    `- **Subfolder path:** ${safePath ? `\`${safePath}\`` : '_(repository root)_'}`,
    `- **Pinned commit SHA:** ${commitNote}`,
    `- **Component type:** \`${manifest.type}\``,
    `- **Category:** \`${manifest.storefront.category}\``,
    `- **Permissive SPDX license:** \`${manifest.source.license}\``,
    '',
    '## Proposed Pointer Manifest',
    '```json',
    JSON.stringify(manifest, null, 2),
    '```',
  ].join('\n');

  const params = new URLSearchParams({
    title,
    labels: 'ability-submission,stage-1-gate',
    body,
  });
  return {
    title,
    body,
    url: `https://github.com/${SUBMISSION_REPO}/issues/new?${params.toString()}`,
  };
}

export async function createSubmission(
  request,
  env,
  { user = null, catalog = { items: [] }, rateLimiter = null, fetchImpl = globalThis.fetch, nowMs = Date.now() } = {}
) {
  if (rateLimiter) {
    const clientKey = request.headers.get('cf-connecting-ip') || 'anonymous';
    const rate = rateLimiter.check(`submissions:${clientKey}`);
    if (!rate.allowed) {
      return { status: 429, body: { error: 'Too many submissions right now. Please try again in a minute.' } };
    }
  }

  let rawText;
  try {
    rawText = await request.text();
  } catch {
    return { status: 400, body: { error: 'Invalid submission body' } };
  }
  if (rawText.length > MAX_SUBMISSION_BYTES) {
    return { status: 413, body: { error: 'Submission payload is too large' } };
  }

  let body;
  try {
    body = JSON.parse(rawText);
  } catch {
    return { status: 400, body: { error: 'Invalid JSON submission body' } };
  }

  if (!isPlainObject(body) || !isPlainObject(body.manifest)) {
    return { status: 400, body: { error: 'Expected { manifest: { ... } } payload' } };
  }

  const candidate = canonicalizeManifest(body.manifest);
  if (!candidate) {
    return { status: 400, body: { error: 'Manifest must include source and storefront objects' } };
  }

  if (!isAllowedLicense(candidate.source.license)) {
    return {
      status: 400,
      body: { error: `License must be permissive (${ALLOWED_SPDX_LICENSES.join(', ')})` },
    };
  }
  if (isBlockedProprietarySource(candidate.source.repo, candidate.source.path || '')) {
    return { status: 400, body: { error: 'Blocked proprietary no-redistribution skill path' } };
  }

  const needsCommitPinning =
    !candidate.source.commit || candidate.source.commit === PLACEHOLDER_SHA40;
  if (needsCommitPinning) {
    candidate.source = { ...candidate.source, commit: PLACEHOLDER_SHA40 };
  }

  const schemaCheck = validateManifest(candidate, { allowPlaceholderCommit: needsCommitPinning });
  if (!schemaCheck.valid) {
    return { status: 400, body: { error: schemaCheck.errors.join('; ') } };
  }

  const items = Array.isArray(catalog?.items) ? catalog.items : [];
  if (items.some((i) => i.id === candidate.id)) {
    return { status: 409, body: { error: `Ability "${candidate.id}" is already listed in Skilltome.` } };
  }
  const sourceKey = `${candidate.source.repo.toLowerCase()}::${candidate.source.path || ''}`;
  if (
    items.some(
      (i) => `${i.source.repo.toLowerCase()}::${i.source.path || ''}` === sourceKey
    )
  ) {
    return {
      status: 409,
      body: { error: `Repository path "${candidate.source.repo}/${candidate.source.path || ''}" is already listed.` },
    };
  }

  const db = env?.TELEMETRY_DB;
  if (!db) {
    return { status: 503, body: { error: 'Submissions database binding is not configured' } };
  }

  const existingSub = await db
    .prepare(
      'SELECT id FROM submissions WHERE ability_id = ? OR (LOWER(repo) = ? AND path = ?) LIMIT 1'
    )
    .bind(candidate.id, candidate.source.repo.toLowerCase(), candidate.source.path || '')
    .first();
  if (existingSub) {
    return {
      status: 409,
      body: { error: `A submission for "${candidate.id}" (${candidate.source.repo}) is already in the queue.` },
    };
  }

  const id = crypto.randomUUID();
  const fallback = buildFallbackIssueUrl(candidate, needsCommitPinning);
  let status = 'queued';
  let githubIssueUrl = null;
  let notes = null;

  if (env?.GITHUB_SUBMISSIONS_TOKEN) {
    try {
      const ghRes = await fetchImpl(`https://api.github.com/repos/${SUBMISSION_REPO}/issues`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.GITHUB_SUBMISSIONS_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'skilltome-submissions/1.0',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: fallback.title,
          body: fallback.body,
          labels: ['ability-submission', 'stage-1-gate'],
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (ghRes.ok) {
        const ghJson = await ghRes.json();
        const candidateUrl = typeof ghJson?.html_url === 'string' ? ghJson.html_url : '';
        if (candidateUrl.startsWith(SUBMISSION_ISSUE_PREFIX)) {
          githubIssueUrl = candidateUrl;
          status = 'issue_opened';
        } else {
          notes = 'Saved in queue; upstream issue URL failed validation.';
        }
      } else {
        notes = `GitHub issue API returned HTTP ${ghRes.status}; submission saved in queue.`;
      }
    } catch {
      notes = 'GitHub issue handoff timed out; submission saved in queue.';
    }
  } else {
    notes = 'Saved in Skilltome queue. You can also open the pre-filled GitHub issue directly.';
  }

  await db
    .prepare(
      'INSERT INTO submissions (id, user_id, ability_id, repo, path, commit_sha, component_type, category, license, display_name, tagline, highlights_json, manifest_json, status, github_issue_url, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(
      id,
      user?.id ?? null,
      candidate.id,
      candidate.source.repo,
      candidate.source.path || '',
      candidate.source.commit,
      candidate.type,
      candidate.storefront.category,
      candidate.source.license,
      candidate.storefront.displayName,
      candidate.storefront.tagline,
      JSON.stringify(candidate.storefront.highlights || []),
      JSON.stringify(candidate),
      status,
      githubIssueUrl,
      notes,
      nowMs,
      nowMs
    )
    .run();

  return {
    status: 201,
    body: {
      ok: true,
      submission: {
        id,
        abilityId: candidate.id,
        repo: candidate.source.repo,
        path: candidate.source.path || '',
        displayName: candidate.storefront.displayName,
        category: candidate.storefront.category,
        type: candidate.type,
        license: candidate.source.license,
        status,
        githubIssueUrl,
        fallbackIssueUrl: fallback.url,
        notes,
        createdAt: nowMs,
      },
    },
  };
}

export async function listUserSubmissions(db, user) {
  const { results } = await db
    .prepare(
      'SELECT id, ability_id, repo, path, component_type, category, license, display_name, tagline, status, github_issue_url, notes, created_at FROM submissions WHERE user_id = ? ORDER BY created_at DESC LIMIT 30'
    )
    .bind(user.id)
    .all();

  return (results || []).map((row) => ({
    id: row.id,
    abilityId: row.ability_id,
    repo: row.repo,
    path: row.path,
    type: row.component_type,
    category: row.category,
    license: row.license,
    displayName: row.display_name,
    tagline: row.tagline,
    status: row.status,
    githubIssueUrl: row.github_issue_url ?? null,
    notes: row.notes ?? null,
    createdAt: row.created_at,
  }));
}
