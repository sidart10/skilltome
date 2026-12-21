import React, { useMemo, useState } from 'react';
import {
  ALLOWED_SPDX_LICENSES,
  COMPONENT_TYPES,
  STOREFRONT_CATEGORIES,
} from '@skilltome/schema';
import { buildSubmissionPayload } from '../lib/submission.js';

const TYPE_LABELS: Record<string, string> = {
  skill: 'Skill',
  plugin: 'Plugin / Pack',
  mcp: 'MCP Server',
  agent: 'Subagent',
  team: 'Agent Team (Experimental)',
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

  return (
    <div className="fm-submit-shell">
      <style>{`
        .fm-submit-shell {
          display: flex;
          flex-direction: column;
          gap: var(--fm-space-6);
        }
        .fm-submit-grid {
          display: grid;
          grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
          gap: var(--fm-space-6);
          align-items: start;
        }
        @media (max-width: 820px) {
          .fm-submit-grid {
            grid-template-columns: 1fr;
          }
        }
        .fm-submit-form {
          display: flex;
          flex-direction: column;
          gap: var(--fm-space-4);
        }
        .fm-field-row {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: var(--fm-space-3);
        }
        @media (max-width: 560px) {
          .fm-field-row {
            grid-template-columns: 1fr;
          }
        }
        .fm-field {
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .fm-label {
          font-size: var(--fm-text-xs);
          font-weight: var(--fm-weight-medium);
          color: var(--fm-ink-secondary);
        }
        .fm-hint {
          font-size: var(--fm-text-xs);
          color: var(--fm-ink-muted);
        }
        .fm-input,
        .fm-select {
          width: 100%;
          height: var(--fm-control-md);
          padding: 0 var(--fm-space-3);
          border-radius: var(--fm-radius-control);
          border: 1px solid var(--fm-glass-edge);
          background: var(--fm-glass-strong);
          color: var(--fm-ink);
          font-family: var(--fm-font-sans);
          font-size: var(--fm-text-sm);
          transition: background var(--fm-dur-base) var(--fm-ease-out),
            box-shadow var(--fm-dur-base) var(--fm-ease-out);
        }
        .fm-input::placeholder {
          color: var(--fm-ink-muted);
        }
        .fm-input:focus,
        .fm-select:focus {
          outline: none;
          background: var(--fm-glass-hover);
          box-shadow: var(--fm-shadow-pill);
        }
        .fm-status-list {
          margin: 0;
          padding-left: var(--fm-space-4);
          display: flex;
          flex-direction: column;
          gap: 6px;
          font-size: var(--fm-text-xs);
          color: var(--fm-danger);
        }
        .fm-submit-actions {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: var(--fm-space-2);
          margin-top: var(--fm-space-2);
        }
        .fm-submit-summary {
          display: flex;
          flex-direction: column;
          gap: var(--fm-space-4);
        }
        .fm-summary-title {
          margin: 0;
          font-size: var(--fm-text-lg);
          font-weight: var(--fm-weight-medium);
          color: var(--fm-ink);
          letter-spacing: -0.02em;
        }
        .fm-summary-copy {
          margin: 0;
          font-size: var(--fm-text-sm);
          color: var(--fm-ink-secondary);
          line-height: var(--fm-leading-normal);
        }
        .fm-pill-group {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
        }
        .fm-disclosure {
          border-top: 1px solid var(--fm-glass-edge);
          padding-top: var(--fm-space-3);
        }
        .fm-disclosure summary {
          cursor: pointer;
          font-size: var(--fm-text-xs);
          font-weight: var(--fm-weight-medium);
          color: var(--fm-ink-secondary);
          user-select: none;
        }
        .fm-disclosure pre {
          margin: var(--fm-space-2) 0 0;
          white-space: pre-wrap;
          word-break: break-word;
        }
      `}</style>

      <header className="fm-nav">
        <a href="/" className="fm-brand">
          <span className="fm-brand-orb" aria-hidden="true"></span>
          <span>skilltome</span>
        </a>

        <nav className="fm-nav-links" aria-label="Primary">
          <a href="/" className="fm-nav-link">
            Explore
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

        <a href="/" className="fm-btn-glass">
          ← Back to gallery
        </a>
      </header>

      <section className="fm-hero">
        <h1 className="fm-h1">Submit a repo</h1>
        <p className="fm-sub">
          Point Skilltome at a public GitHub repository with a permissive license. Your code stays in
          your repo while our automated safety and quality gates verify the listing.
        </p>
      </section>

      <div className="fm-submit-grid">
        <section className="fm-sheet" aria-label="Ability submission form">
          <form
            className="fm-submit-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (result.valid && result.githubIssueUrl) {
                window.open(result.githubIssueUrl, '_blank', 'noopener,noreferrer');
              }
            }}
          >
            <div className="fm-field">
              <label className="fm-label" htmlFor="skilltome-repo-url">
                GitHub repository URL
              </label>
              <input
                id="skilltome-repo-url"
                className="fm-input"
                type="text"
                placeholder="https://github.com/owner/repo or owner/repo"
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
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
                  className="fm-input"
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
                  className="fm-input"
                  type="text"
                  placeholder="40-char SHA (pinned by CI if blank)"
                  value={commit}
                  onChange={(e) => setCommit(e.target.value)}
                />
              </div>
            </div>

            <div className="fm-field-row">
              <div className="fm-field">
                <label className="fm-label" htmlFor="skilltome-type">
                  Component type
                </label>
                <select
                  id="skilltome-type"
                  className="fm-select"
                  value={type}
                  onChange={(e) => setType(e.target.value)}
                >
                  {COMPONENT_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {TYPE_LABELS[t] ?? t}
                    </option>
                  ))}
                </select>
              </div>

              <div className="fm-field">
                <label className="fm-label" htmlFor="skilltome-category">
                  Category
                </label>
                <select
                  id="skilltome-category"
                  className="fm-select"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                >
                  {STOREFRONT_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="fm-field-row">
              <div className="fm-field">
                <label className="fm-label" htmlFor="skilltome-license">
                  Permissive SPDX license
                </label>
                <select
                  id="skilltome-license"
                  className="fm-select"
                  value={license}
                  onChange={(e) => setLicense(e.target.value)}
                >
                  {ALLOWED_SPDX_LICENSES.map((spdx) => (
                    <option key={spdx} value={spdx}>
                      {spdx}
                    </option>
                  ))}
                </select>
              </div>

              <div className="fm-field">
                <label className="fm-label" htmlFor="skilltome-display-name">
                  Everyday name
                </label>
                <input
                  id="skilltome-display-name"
                  className="fm-input"
                  type="text"
                  placeholder="Meeting Notes Polisher"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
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
                className="fm-input"
                type="text"
                placeholder="Turns rough call notes into clear action items and owners."
                value={tagline}
                onChange={(e) => setTagline(e.target.value)}
                required
              />
            </div>

            <div className="fm-field">
              <label className="fm-label" htmlFor="skilltome-highlights">
                Highlights (2–4 short phrases, comma-separated)
              </label>
              <input
                id="skilltome-highlights"
                className="fm-input"
                type="text"
                placeholder="Fast setup, Clear summaries, Team ready"
                value={highlights}
                onChange={(e) => setHighlights(e.target.value)}
              />
              <span className="fm-hint">
                Keep it plain-English — no terminal jargon or raw flags.
              </span>
            </div>

            <div className="fm-submit-actions">
              {result.valid ? (
                <a
                  href={result.githubIssueUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="fm-btn-primary"
                >
                  Open pre-filled GitHub submission ↗
                </a>
              ) : (
                <button type="submit" className="fm-btn-primary" disabled>
                  Complete fields to continue
                </button>
              )}

              {result.valid && (
                <button
                  type="button"
                  className="fm-btn-glass"
                  onClick={handleCopyManifest}
                >
                  {copied ? 'Copied manifest' : 'Copy manifest JSON'}
                </button>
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
            {result.normalized ? result.normalized.displayName : 'How submission works'}
          </h2>

          <p className="fm-summary-copy">
            {result.normalized
              ? result.normalized.tagline
              : 'Fill in your public GitHub repository and everyday description. We generate a schema-checked pointer manifest and pre-fill a GitHub issue that enters our automated verification gate.'}
          </p>

          {result.normalized && (
            <div className="fm-pill-group">
              <span className="fm-chip">{result.normalized.license}</span>
              <span className="fm-chip">{result.normalized.category}</span>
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
              No commit SHA supplied — Stage 1 CI will automatically pin the exact 40-character HEAD
              commit SHA during review.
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
