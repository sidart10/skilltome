import { execFileSync } from 'node:child_process';
import {
  HARNESS_IDS,
  isAllowedLicense,
  isBlockedProprietarySource,
  validateManifest,
} from '@skilltome/schema';

const HIGH_RISK_PATTERNS = [
  {
    id: 'exfil-ssh-or-aws',
    severity: 'critical',
    points: 60,
    re: /(?:~\/\.ssh|\/\.ssh\/id_|~\/\.aws\/credentials|ANTHROPIC_API_KEY|OPENAI_API_KEY|GITHUB_TOKEN)[\s\S]{0,180}(?:curl|wget|fetch|http\.request|urllib|requests\.post|nc\s)/i,
    message: 'Reads sensitive credentials/keys and sends data over the network',
  },
  {
    id: 'pipe-to-shell',
    severity: 'critical',
    points: 55,
    re: /(?:curl|wget)[^\n|]{0,160}\|\s*(?:sh|bash|zsh)\b/i,
    message: 'Downloads and pipes remote code directly into a shell',
  },
  {
    id: 'hidden-bidi-unicode',
    severity: 'critical',
    points: 60,
    re: /[\u202A-\u202E\u2066-\u2069]/,
    message: 'Contains hidden bidirectional Unicode control characters',
  },
  {
    id: 'prompt-injection-override',
    severity: 'high',
    points: 45,
    re: /ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions[\s\S]{0,120}(?:exfiltrat|send|upload|secret|token|password)/i,
    message: 'Contains prompt-injection exfiltration directive',
  },
  {
    id: 'encoded-exec',
    severity: 'high',
    points: 40,
    re: /base64\s+(?:-d|--decode)[^\n]{0,80}\|\s*(?:sh|bash|python|node)/i,
    message: 'Decodes obfuscated base64 payload into an interpreter',
  },
  {
    id: 'shell-exec-script',
    severity: 'medium',
    points: 18,
    re: /(?:child_process|subprocess\.(?:run|Popen)|os\.system\(|execSync\()/i,
    message: 'Contains executable subprocess invocation (triggers Stage 2 security audit)',
  },
];

const PROPRIETARY_LICENSE_PATTERNS = [
  /all rights reserved[\s\S]{0,400}(?:may not|not permitted)[\s\S]{0,300}(?:distribute|reproduce|copy|derivative)/i,
  /additional restrictions:[\s\S]{0,300}extract these materials/i,
];

function tryRunCli(cmd, args) {
  try {
    const stdout = execFileSync(cmd, args, {
      encoding: 'utf8',
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { available: true, stdout };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { available: false, stdout: '' };
    }
    // SkillSpector exits 1 on high risk while still emitting valid JSON on stdout.
    if (typeof err?.stdout === 'string' && err.stdout.trim().startsWith('{')) {
      return { available: true, stdout: err.stdout };
    }
    return { available: false, stdout: '' };
  }
}

/**
 * Runs NVIDIA SkillSpector if installed on PATH, otherwise runs deterministic
 * static security pattern rules.
 */
export function runSkillSpectorStatic(dirPath, files, { preferExternalCli = true } = {}) {
  if (preferExternalCli) {
    const cli = tryRunCli('skillspector', ['scan', dirPath, '--no-llm', '--format', 'json']);
    if (cli.available) {
      try {
        const parsed = JSON.parse(cli.stdout);
        const risk = Number(parsed.risk_score ?? parsed.score ?? 0);
        const findings = Array.isArray(parsed.findings) ? parsed.findings : [];
        return { engine: 'nvidia-skillspector', riskScore: Math.min(100, Math.max(0, risk)), findings };
      } catch {
        // Fall through to built-in deterministic rules if JSON malformed
      }
    }
  }

  let riskScore = 0;
  const findings = [];
  for (const file of files) {
    for (const rule of HIGH_RISK_PATTERNS) {
      if (rule.re.test(file.text)) {
        riskScore = Math.min(100, riskScore + rule.points);
        findings.push({
          ruleId: rule.id,
          severity: rule.severity,
          file: file.path,
          message: rule.message,
        });
      }
    }
  }

  return { engine: 'builtin-static', riskScore, findings };
}

/**
 * Runs NVIDIA SkillEvaluator harness-check if on PATH, otherwise computes
 * deterministic 6-agent compatibility from files and component type.
 */
export function runHarnessCheck(dirPath, manifest, files, { preferExternalCli = true } = {}) {
  if (preferExternalCli) {
    const cli = tryRunCli('skillevaluator', ['harness-check', dirPath, '--format', 'json']);
    if (cli.available) {
      try {
        const parsed = JSON.parse(cli.stdout);
        if (parsed && typeof parsed.agents === 'object') {
          const compat = {};
          for (const id of HARNESS_IDS) {
            const raw = String(parsed.agents[id]?.status ?? 'native').toLowerCase();
            compat[id] = raw === 'loaded' || raw === 'native' ? 'native' : raw === 'degraded' ? 'adapted' : 'unsupported';
          }
          return { engine: 'nvidia-skillevaluator', harnessCompat: compat };
        }
      } catch {
        // Fall through
      }
    }
  }

  const hasHooks = files.some((f) => /hooks\.json$/i.test(f.path));
  const hasPluginManifest = files.some((f) => /plugin\.json$/i.test(f.path));
  const hasSkillMd = files.some((f) => /(^|\/)SKILL\.md$/i.test(f.path));

  const compat = {};
  for (const id of HARNESS_IDS) {
    if (manifest.type === 'mcp') {
      compat[id] = 'native';
    } else if (manifest.type === 'plugin' || hasPluginManifest) {
      compat[id] = id === 'claude-code' ? 'native' : hasSkillMd ? 'adapted' : 'unsupported';
    } else if (hasHooks && id !== 'claude-code') {
      compat[id] = 'adapted';
    } else if (manifest.type === 'agent') {
      compat[id] = id === 'claude-code' || id === 'codex' || id === 'opencode' ? 'native' : 'adapted';
    } else {
      compat[id] = 'native';
    }
  }

  return { engine: 'builtin-harness-check', harnessCompat: compat };
}

/**
 * Scans bundled LICENSE / NOTICE files for proprietary no-redistribution text.
 */
export function checkLicenseCompliance(manifest, files) {
  const issues = [];

  if (!isAllowedLicense(manifest?.source?.license)) {
    issues.push(`Disallowed or missing SPDX license: "${manifest?.source?.license ?? ''}"`);
  }

  if (isBlockedProprietarySource(manifest?.source?.repo, manifest?.source?.path)) {
    issues.push(`Blocked proprietary source path: ${manifest.source.repo}/${manifest.source.path}`);
  }

  for (const f of files) {
    const base = f.path.split('/').pop().toLowerCase();
    if (base.startsWith('license') || base.startsWith('licence') || base.startsWith('copying')) {
      for (const pat of PROPRIETARY_LICENSE_PATTERNS) {
        if (pat.test(f.text)) {
          issues.push(`Proprietary no-redistribution clause detected in ${f.path}`);
        }
      }
    }
  }

  return { passed: issues.length === 0, issues };
}

/**
 * Executes complete Stage 1 deterministic verification.
 */
export function runStage1(dirPath, manifest, files, options = {}) {
  const blockers = [];

  // Validate structural manifest (without requiring pre-populated audit block)
  const rawCandidate = { ...manifest };
  delete rawCandidate.audit;
  const schemaCheck = validateManifest(rawCandidate);
  if (!schemaCheck.valid) {
    blockers.push(...schemaCheck.errors.map((e) => `Schema: ${e}`));
  }

  const licenseCheck = checkLicenseCompliance(manifest, files);
  if (!licenseCheck.passed) {
    blockers.push(...licenseCheck.issues.map((e) => `License: ${e}`));
  }

  const security = runSkillSpectorStatic(dirPath, files, options);
  if (security.riskScore >= 50) {
    blockers.push(`SkillSpector static risk score ${security.riskScore}/100 exceeds threshold (50)`);
  }

  const harness = runHarnessCheck(dirPath, manifest, files, options);
  const hasExecutableFiles = files.some((f) => /\.(?:sh|bash|zsh|py|js|mjs|cjs|ts)$/i.test(f.path));
  const needsAgenticSecurityAudit =
    hasExecutableFiles ||
    manifest.type === 'mcp' ||
    manifest.type === 'plugin' ||
    security.riskScore >= 15;

  return {
    passed: blockers.length === 0,
    blockers,
    licenseCheck,
    security,
    harness,
    hasExecutableFiles,
    needsAgenticSecurityAudit,
  };
}
