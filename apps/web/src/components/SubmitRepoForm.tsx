import React, { useMemo, useState } from 'react';
import {
  ALLOWED_SPDX_LICENSES,
  COMPONENT_TYPES,
  STOREFRONT_CATEGORIES,
} from '@skilltome/schema';
import { safeIssueUrl, submitAbilityInApp, type SubmissionRecord } from '../lib/api';
import AccountControl from './AccountControl';
import GlassDropdown from './GlassDropdown';
import { SkilltomeMark } from './SkilltomeMark';
import { buildSubmissionPayload } from '../lib/submission.js';

const CATEGORY_LABELS: Record<string, string> = {
  product: 'Product & Strategy',
  'video-film': 'Video & Film',
  'audio-voice': 'Audio & Voice',
  design: 'Design & UI',
  engineering: 'Engineering',
  research: 'Research & Docs',
  writing: 'Writing & Notes',
  'cloud-data': 'Cloud & Data',
  automation: 'Web & Automation',
  security: 'Security',
  '3d-printing': '3D Printing & Maker',
  everyday: 'Everyday & Personal',
  'agent-teams': 'Agent Teams',
};

const TYPE_LABELS: Record<string, string> = {
  skill: 'Skill',
  plugin: 'Plugin / Pack',
  mcp: 'MCP Server',
  agent: 'Subagent',
  team: 'Agent Team (Experimental)',
  routine: 'Routine',
};

export default function SubmitRepoForm() {
  const [repoUrl, setRepoUrl] = useState('');
  const [path, setPath] = useState('');
  const [commit, setCommit] = useState('');
  const [type, setType] = useState<string>('skill');
  const [category, setCategory] = useState<string>('everyday');
  const [license, setLicense] = useState<string>('MIT');
  const [displayName, setDisplayName] = useState('');
  const [tagline, setTagline] = useState('');
  const [highlights, setHighlights] = useState('Fast setup, Clean output');
  const [copied, setCopied] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submitted, setSubmitted] = useState<SubmissionRecord | null>(null);

  const result = useMemo(
    () =>
      buildSubmissionPayload({
        repoUrl,
        path,
        commit,
        type,
        category,
        license,
        displayName,
        tagline,
        highlights,
      }),
    [repoUrl, path, commit, type, category, license, displayName, tagline, highlights]
  );

  const hasStarted =
    repoUrl.trim().length > 0 || displayName.trim().length > 0 || tagline.trim().length > 0;

  async function handleCopyManifest() {
    if (!result.manifestPreview) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(result.manifestPreview, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable in restricted contexts
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!result.valid || !result.manifestPreview || submitting) return;
    setSubmitting(true);
    setSubmitError('');
    try {
      const record = await submitAbilityInApp(result.manifestPreview);
      setSubmitted(record);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to submit right now');
    } finally {
      setSubmitting(false);
    }
  }

  function clearFeedback() {
    if (submitted) setSubmitted(null);
    if (submitError) setSubmitError('');
  }

  return (
    <div className="fm-submit-shell">
      <header className="fm-nav">
        <a href="/" className="fm-brand">
          <SkilltomeMark size={18} />
          <span>skilltome</span>
        </a>

        <nav className="fm-nav-links" aria-label="Primary">
          <a href="/" className="fm-nav-link">
            Explore
          </a>
          <a href="/grokbot" className="fm-nav-link">
            Grokbot
          </a>
          <a href="/kits" className="fm-nav-link">
            Starter Kits
          </a>
          <a href="/setup" className="fm-nav-link">
            Setup &amp; MCP
          </a>
          <a href="/trust" className="fm-nav-link">
            Trust
          </a>
          <a href="/submit" className="fm-nav-link is-active" aria-current="page">
            Submit
          </a>
        </nav>

        <div className="fm-nav-right">
          <AccountControl />
          <a href="/" className="fm-btn-glass">
            ← Back to gallery
          </a>
        </div>
      </header>

      <section className="fm-hero">
        <h1 className="fm-h1">Submit a repo</h1>
        <p className="fm-sub">
          Point Skilltome at a public GitHub repository with a permissive license. Your code stays in
          your repo while our automated safety and quality gates verify the listing.
        </p>
      </section>

      <div className="fm-submit-grid">
        <section className="fm-sheet fm-submit-card" aria-label="Ability submission form">
          <div className="fm-submit-card-head">
            <h2 className="fm-sheet-title">Repository details</h2>
            <p className="fm-sheet-by">
              Validates live against <code>@skilltome/schema</code> as you type.
            </p>
          </div>

          <form className="fm-submit-form" onSubmit={handleSubmit}>
            <div className="fm-field">
              <label className="fm-label" htmlFor="skilltome-repo-url">
                GitHub repository URL
              </label>
              <input
                id="skilltome-repo-url"
                className="fm-submit-input"
                type="text"
                placeholder="https://github.com/owner/repo or owner/repo"
                value={repoUrl}
                onChange={(e) => {
                  clearFeedback();
                  setRepoUrl(e.target.value);
                }}
                required
              />
            </div>

            <div className="fm-field-row">
              <div className="fm-field">
                <label className="fm-label" htmlFor="skilltome-path">
                  Subfolder path (optional)
                </label>
                <input
                  id="skilltome-path"
                  className="fm-submit-input"
                  type="text"
                  placeholder="skills/my-ability"
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                />
              </div>

              <div className="fm-field">
                <label className="fm-label" htmlFor="skilltome-commit">
                  Commit SHA (optional)
                </label>
                <input
                  id="skilltome-commit"
                  className="fm-submit-input"
                  type="text"
                  placeholder="40-char SHA (pinned automatically if blank)"
                  value={commit}
                  onChange={(e) => setCommit(e.target.value)}
                />
              </div>
            </div>

            <div className="fm-field-row">
              <div className="fm-field fm-dd-field">
                <span className="fm-label">Component type</span>
                <GlassDropdown
                  label="Component type"
                  value={type}
                  onChange={setType}
                  options={COMPONENT_TYPES.map((t) => ({
                    id: t,
                    label: TYPE_LABELS[t] ?? t,
                  }))}
                />
              </div>

              <div className="fm-field fm-dd-field">
                <span className="fm-label">Category</span>
                <GlassDropdown
                  label="Category"
                  value={category}
                  onChange={setCategory}
                  options={STOREFRONT_CATEGORIES.map((c) => ({
                    id: c,
                    label: CATEGORY_LABELS[c] ?? c,
                  }))}
                />
              </div>
            </div>

            <div className="fm-field-row">
              <div className="fm-field fm-dd-field">
                <span className="fm-label">Permissive SPDX license</span>
                <GlassDropdown
                  label="Permissive SPDX license"
                  value={license}
                  onChange={setLicense}
                  options={ALLOWED_SPDX_LICENSES.map((spdx) => ({
                    id: spdx,
                    label: spdx,
                  }))}
                />
              </div>

              <div className="fm-field">
                <label className="fm-label" htmlFor="skilltome-display-name">
                  Everyday name
                </label>
                <input
                  id="skilltome-display-name"
                  className="fm-submit-input"
                  type="text"
                  placeholder="Meeting Notes Polisher"
                  value={displayName}
                  onChange={(e) => {
                  clearFeedback();
                  setDisplayName(e.target.value);
                }}
                  required
                />
              </div>
            </div>

            <div className="fm-field">
              <label className="fm-label" htmlFor="skilltome-tagline">
                One-sentence everyday tagline
              </label>
              <input
                id="skilltome-tagline"
                className="fm-submit-input"
                type="text"
                placeholder="Turns rough call notes into clear action items and owners."
                value={tagline}
                onChange={(e) => {
                  clearFeedback();
                  setTagline(e.target.value);
                }}
                required
              />
            </div>

            <div className="fm-field">
              <label className="fm-label" htmlFor="skilltome-highlights">
                Highlights (2–4 short phrases, comma-separated)
              </label>
              <input
                id="skilltome-highlights"
                className="fm-submit-input"
                type="text"
                placeholder="Fast setup, Clear summaries, Team ready"
                value={highlights}
                onChange={(e) => setHighlights(e.target.value)}
              />
              <span className="fm-hint">
                Keep it plain-English — no terminal jargon or raw flags.
              </span>
            </div>

            {submitError && (
              <div className="fm-auth-error" role="alert">
                {submitError}{' '}
                {result.valid && result.githubIssueUrl && /sign in/i.test(submitError) && (
                  <a
                    href={result.githubIssueUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="fm-link-subtle"
                  >
                    Open pre-filled GitHub issue ↗
                  </a>
                )}
              </div>
            )}

            <div className="fm-submit-actions">
              <button
                type="submit"
                className="fm-btn-primary"
                disabled={!result.valid || submitting}
              >
                {submitting
                  ? 'Submitting…'
                  : result.valid
                    ? 'Submit to verification gate'
                    : 'Complete fields to continue'}
              </button>

              {result.valid && (
                <button
                  type="button"
                  className="fm-btn-glass"
                  onClick={handleCopyManifest}
                >
                  {copied ? 'Copied manifest ✓' : 'Copy manifest JSON'}
                </button>
              )}

              {result.valid && result.githubIssueUrl && (
                <a
                  href={result.githubIssueUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="fm-link-subtle"
                >
                  Or open GitHub issue ↗
                </a>
              )}
            </div>
          </form>
        </section>

        <aside className="fm-plinth fm-submit-summary" aria-live="polite">
          <div>
            <span className="fm-trust">
              <span className="fm-trust-icon" aria-hidden="true">
                ●
              </span>
              {result.valid
                ? 'Ready for Stage 1 & Stage 2 inspection'
                : 'Pointer-first · Permissive licenses only'}
            </span>
          </div>

          <h2 className="fm-summary-title">
            {result.normalized ? result.normalized.displayName : 'Where submissions go'}
          </h2>

          {submitted && (
            <div className="fm-submit-success" role="status">
              <div className="fm-install-subcard-row">
                <span className="fm-item-title">Submission received</span>
                <span className="fm-chip">{submitted.status.replace('_', ' ')}</span>
              </div>
              <div className="fm-sheet-by">
                ID <code>{submitted.id.slice(0, 8)}</code>
                {submitted.notes ? ` · ${submitted.notes}` : ''}
              </div>
              <div className="fm-sheet-actions">
                <a href="/account" className="fm-btn-glass">
                  Track in Account →
                </a>
                {(safeIssueUrl(submitted.githubIssueUrl) || safeIssueUrl(submitted.fallbackIssueUrl)) && (
                  <a
                    href={(safeIssueUrl(submitted.githubIssueUrl) || safeIssueUrl(submitted.fallbackIssueUrl))!}
                    target="_blank"
                    rel="noreferrer"
                    className="fm-link-subtle"
                  >
                    {safeIssueUrl(submitted.githubIssueUrl) ? 'View GitHub issue ↗' : 'Open pre-filled GitHub issue ↗'}
                  </a>
                )}
              </div>
            </div>
          )}

          <p className="fm-summary-copy">
            {result.normalized
              ? result.normalized.tagline
              : 'Submissions are saved directly to Skilltome’s Cloudflare D1 verification queue (and automatically handed off to GitHub when configured). Sign in anytime to track review status on your Account page.'}
          </p>

          <ol className="fm-submit-steps">
            <li>
              <span className="fm-step-num">1</span>
              <span>Paste a public GitHub repository with an MIT, Apache-2.0, BSD, ISC, Zlib, CC0, or CC-BY-4.0 license.</span>
            </li>
            <li>
              <span className="fm-step-num">2</span>
              <span>Our gate pins the commit SHA, runs NVIDIA SkillSpector v2.12.0, and checks the 70+ craftsmanship bar.</span>
            </li>
            <li>
              <span className="fm-step-num">3</span>
              <span>Approved abilities ship with downloadable bundles, line-level security scans, and hosted MCP access.</span>
            </li>
          </ol>

          {result.normalized && (
            <div className="fm-pill-group">
              <span className="fm-chip">{result.normalized.license}</span>
              <span className="fm-chip">
                {CATEGORY_LABELS[result.normalized.category] ?? result.normalized.category}
              </span>
              {result.normalized.highlights.map((chip) => (
                <span key={chip} className="fm-chip">
                  {chip}
                </span>
              ))}
            </div>
          )}

          {!result.valid && hasStarted && (
            <ul className="fm-status-list">
              {result.errors.map((err) => (
                <li key={err}>{err}</li>
              ))}
            </ul>
          )}

          {result.needsCommitPinning && result.valid && (
            <span className="fm-hint">
              No commit SHA supplied — our ingestion gate will resolve and pin the exact 40-character HEAD commit SHA automatically.
            </span>
          )}

          {result.manifestPreview && (
            <details className="fm-disclosure">
              <summary>Preview pointer manifest JSON</summary>
              <pre className="fm-code-block">
                {JSON.stringify(result.manifestPreview, null, 2)}
              </pre>
            </details>
          )}
        </aside>
      </div>
    </div>
  );
}
