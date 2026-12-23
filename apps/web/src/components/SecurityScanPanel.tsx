import React from 'react';
import { PlatformLogo } from './PlatformLogo';

export interface SecuritySnippetLine {
  line: number;
  text: string;
  highlight: boolean;
}

export interface SecurityObservation {
  ruleId: string;
  category: string;
  title: string;
  severity: string;
  file: string;
  line: number | null;
  message: string;
  remediation?: string;
  snippet?: SecuritySnippetLine[];
}

export interface SecurityCategoryCount {
  name: string;
  count: number;
}

export interface SecurityReport {
  engine: string;
  scannerVersion: string;
  scannedAt: string;
  riskScore: number;
  severity: string;
  recommendation: string;
  fileCount: number;
  observationCount: number;
  partialScan?: boolean;
  skippedFiles?: number;
  mcpRuntimeExternal?: boolean;
  categories: SecurityCategoryCount[];
  observations: SecurityObservation[];
}

function toneForRisk(score: number): 'safe' | 'warn' | 'danger' {
  if (score >= 50) return 'danger';
  if (score >= 15) return 'warn';
  return 'safe';
}

export function SecurityScanPanel({
  report,
  sourceUrl,
}: {
  report: SecurityReport | null | undefined;
  sourceUrl?: string;
}) {
  if (!report) {
    return (
      <div className="fm-scan-card">
        <div className="fm-scan-head">
          <div className="fm-scan-brand">
            <PlatformLogo platform="nvidia" size={18} />
            <div>
              <div className="fm-item-title">Scanned by NVIDIA SkillSpector</div>
              <div className="fm-sheet-by">Detailed scan breakdown is being refreshed.</div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const safeScore = Number.isFinite(report.riskScore) ? report.riskScore : 0;
  const clampedScore = Math.max(0, Math.min(100, Math.round(safeScore)));
  const radius = 35;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (clampedScore / 100) * circumference;
  const tone = toneForRisk(clampedScore);
  const totalCatCount = Math.max(
    1,
    report.categories.reduce((sum, c) => sum + c.count, 0)
  );
  const catLabel = report.categories.length === 1 ? 'category' : 'categories';
  const obsLabel = report.observationCount === 1 ? 'observation' : 'observations';
  const displayRecommendation =
    clampedScore === 0 && report.observationCount === 0 && !report.partialScan
      ? 'PASS'
      : report.recommendation;

  return (
    <section className={`fm-scan-card is-${tone}`} aria-label="NVIDIA SkillSpector security report">
      <div className="fm-scan-head">
        <div className="fm-scan-brand">
          <span className="fm-scan-nvidia" aria-hidden="true">
            <PlatformLogo platform="nvidia" size={18} />
          </span>
          <div>
            <div className="fm-item-title">Scanned by NVIDIA SkillSpector</div>
            <div className="fm-sheet-by">
              Automated static analysis (no LLM) · v{report.scannerVersion} · {report.scannedAt} ·{' '}
              {report.fileCount} {report.fileCount === 1 ? 'file' : 'files'}
            </div>
          </div>
        </div>
        <span className={`fm-scan-pill is-${tone}`}>
          {clampedScore === 0 ? 'Clean' : report.severity}
        </span>
      </div>

      <div className="fm-scan-summary">
        <div
          className="fm-gauge-wrap"
          role="img"
          aria-label={`Static risk score ${clampedScore} out of 100`}
        >
          <svg className="fm-gauge-svg" viewBox="0 0 88 88" width="88" height="88">
            <circle
              className="fm-gauge-track"
              cx="44"
              cy="44"
              r={radius}
              strokeWidth="7"
              fill="none"
            />
            <circle
              className={`fm-gauge-arc is-${tone}`}
              cx="44"
              cy="44"
              r={radius}
              strokeWidth="7"
              fill="none"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={clampedScore === 0 ? circumference - 4 : dashOffset}
              transform="rotate(-90 44 44)"
            />
          </svg>
          <div className="fm-gauge-center">
            <span className="fm-gauge-num">{clampedScore}</span>
            <span className="fm-gauge-sub">{clampedScore === 0 ? 'Clean' : 'risk / 100'}</span>
          </div>
        </div>

        <div className="fm-scan-bars">
          <div className="fm-scan-obs-title">
            {report.observationCount === 0
              ? report.partialScan
                ? 'Zero observations in scanned files (partial scan)'
                : 'Zero observations across all inspected files'
              : `${report.observationCount} ${obsLabel} in ${report.categories.length} ${catLabel}`}
          </div>

          <div className="fm-cat-meter" aria-hidden="true">
            {report.categories.length === 0 ? (
              <div className="fm-cat-seg is-safe" style={{ width: '100%' }} />
            ) : (
              report.categories.map((cat, idx) => (
                <div
                  key={cat.name}
                  className={`fm-cat-seg is-${tone}${idx % 2 === 1 ? ' is-alt' : ''}`}
                  style={{ width: `${Math.max(8, (cat.count / totalCatCount) * 100)}%` }}
                />
              ))
            )}
          </div>

          {report.categories.length > 0 && (
            <div className="fm-scan-legend">
              {report.categories.map((cat) => (
                <span key={cat.name} className="fm-scan-legend-item">
                  <span className={`fm-scan-dot is-${tone}`} aria-hidden="true" />
                  <span>{cat.name}</span>
                  <span className="fm-sheet-by">{cat.count}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {report.partialScan && (
        <p className="fm-scan-note" role="note">
          <strong>Partial scan:</strong>{' '}
          {report.skippedFiles && report.skippedFiles > 0
            ? `${report.skippedFiles} oversized file${report.skippedFiles === 1 ? '' : 's'} skipped or file cap reached.`
            : 'Repository file cap reached during inspection.'}{' '}
          Review the pinned upstream source before installing.
        </p>
      )}

      {report.mcpRuntimeExternal && (
        <p className="fm-scan-note" role="note">
          <strong>External MCP runtime:</strong> This scan covers the repository manifest and docs.
          Runtime execution uses an external version-pinned npm or PyPI package when launched.
        </p>
      )}

      <p className="fm-scan-note">
        SkillSpector inspects every file for patterns such as shell commands, credential access,
        network calls, prompt overrides, or unpinned dependencies. An observation is worth reading
        before you install, not automatically a vulnerability.
      </p>

      {report.observations.length > 0 ? (
        <div className="fm-obs-list">
          {report.observations.map((obs, idx) => (
            <details key={`${obs.ruleId}-${obs.file}-${obs.line ?? 'x'}-${idx}`} className="fm-obs-card" open={idx === 0}>
              <summary className="fm-obs-summary">
                <span className="fm-obs-title-group">
                  <span className="fm-obs-name">{obs.title}</span>
                  <span className="fm-obs-meta">
                    {obs.severity ? `${obs.severity.toUpperCase()} · ` : ''}
                    {obs.category}
                    {obs.file ? ` · ${obs.file}${obs.line ? `:${obs.line}` : ''}` : ''}
                  </span>
                </span>
                <span className="fm-obs-rule">{obs.ruleId}</span>
              </summary>

              <div className="fm-obs-body">
                {obs.message && <p className="fm-obs-desc">{obs.message}</p>}
                {obs.snippet && obs.snippet.length > 0 && (
                  <pre className="fm-snippet" aria-label="Flagged source lines">
                    {obs.snippet.map((ln) => (
                      <div
                        key={ln.line}
                        className={`fm-snippet-line${ln.highlight ? ' is-hit' : ''}`}
                      >
                        <span className="fm-snippet-ln">{ln.line}</span>
                        <code className="fm-snippet-code">{ln.text || ' '}</code>
                      </div>
                    ))}
                  </pre>
                )}
                {obs.remediation && (
                  <p className="fm-sheet-by">
                    <strong>Note:</strong> {obs.remediation}
                  </p>
                )}
              </div>
            </details>
          ))}
        </div>
      ) : (
        <div className="fm-obs-clean">
          {report.partialScan
            ? 'Zero static security observations detected in inspected files. Some upstream files were skipped by size/count limits.'
            : 'Zero static security observations detected. Every bundled file passed SHA-1 blob verification.'}
        </div>
      )}

      {sourceUrl && (
        <div className="fm-scan-foot">
          <span className="fm-sheet-by">
            Engine: {report.engine} · Recommendation: {displayRecommendation}
          </span>
          <a href={sourceUrl} target="_blank" rel="noreferrer" className="fm-link-subtle">
            View pinned source on GitHub ↗
          </a>
        </div>
      )}
    </section>
  );
}

export default SecurityScanPanel;
