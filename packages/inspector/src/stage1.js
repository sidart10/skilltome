import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  /\bGNU\s+(?:AFFERO\s+|LESSER\s+|LIBRARY\s+)?GENERAL\s+PUBLIC\s+LICENSE\b/i,
  /\bServer\s+Side\s+Public\s+License\b/i,
  /\bBusiness\s+Source\s+License\b/i,
  /\bFunctional\s+Source\s+License\b/i,
  /\bCreative\s+Commons[\s\S]{0,80}NonCommercial\b/i,
  /\bElastic\s+License\b/i,
  /\bMozilla\s+Public\s+License\b|\bMPL[- ]2\.0\b/i,
  /\bCommons\s+Clause\b/i,
  /\bPolyForm\b/i,
  /\bCreative\s+Commons[\s\S]{0,80}(?:NonCommercial|ShareAlike)|\bCC-BY-NC\b/i,
];

const EXEC_FILE_RE =
  /(?:\.(?:sh|bash|zsh|py|js|mjs|cjs|ts|mts|cts|jsx|tsx|ps1|rb|bat|cmd|php|pl)|(?:^|\/)(?:Makefile|Dockerfile))$/i;

function isExecutableOrScriptFile(file) {
  if (!file || typeof file.path !== 'string') return false;
  if (EXEC_FILE_RE.test(file.path)) return true;
  if (typeof file.text === 'string' && /^#!/.test(file.text)) return true;
  return false;
}

function tryRunCli(cmd, args) {
  try {
    const stdout = execFileSync(cmd, args, {
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { available: true, exitCode: 0, stdout, stderr: '' };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { available: false, exitCode: null, stdout: '', stderr: '', error: `${cmd} not found on PATH` };
    }
    const exitCode = typeof err?.status === 'number' ? err.status : null;
    const stdout = typeof err?.stdout === 'string' ? err.stdout : '';
    const stderr = typeof err?.stderr === 'string' ? err.stderr : '';
    // SkillSpector exits 1 on high risk while still emitting valid JSON on stdout.
    if ((exitCode === 0 || exitCode === 1) && stdout.trim().startsWith('{')) {
      return { available: true, exitCode, stdout, stderr };
    }
    return {
      available: false,
      exitCode,
      stdout,
      stderr,
      error: (stderr || stdout || err?.message || `${cmd} exited ${exitCode}`).trim().slice(0, 400),
    };
  }
}

/**
 * Extracts a bounded line-numbered code excerpt around `lineNumber` from materialized files.
 * @param {Array<{ path: string, text: string }>} files
 * @param {string} relFile
 * @param {number | null} lineNumber
 * @param {number} [radius]
 */
export function extractCodeSnippet(files, relFile, lineNumber, radius = 2) {
  if (!Array.isArray(files) || !relFile || !Number.isInteger(lineNumber) || lineNumber < 1) {
    return [];
  }
  const normalizedTarget = relFile.replace(/^\.?\//, '');
  const match = files.find(
    (f) => f.path === normalizedTarget || f.path.endsWith(`/${normalizedTarget}`)
  );
  if (!match || typeof match.text !== 'string') return [];
  const allLines = match.text.split(/\r?\n/);
  const start = Math.max(1, lineNumber - radius);
  const end = Math.min(allLines.length, lineNumber + radius);
  const out = [];
  for (let ln = start; ln <= end; ln++) {
    out.push({
      line: ln,
      text: allLines[ln - 1].slice(0, 160),
      highlight: ln === lineNumber,
    });
  }
  return out;
}

function normalizeFindingFile(rawFile, scanDir = '') {
  let clean = String(rawFile ?? '').replace(/\\/g, '/').trim();
  const prefixes = [];
  if (scanDir) {
    prefixes.push(path.resolve(scanDir));
    try {
      prefixes.push(fs.realpathSync(scanDir));
    } catch {
      // Ignore missing dir during unit tests
    }
  }
  for (const p of prefixes) {
    const normScan = p.replace(/\\/g, '/').replace(/\/+$/, '') + '/';
    if (clean.startsWith(normScan)) {
      clean = clean.slice(normScan.length);
      break;
    }
  }
  clean = clean.replace(/^\/?(?:private\/)?(?:tmp|var\/folders)\/[^/]+(?:\/[^/]+)*?\/skilltome-sp-[^/]+\//, '');
  clean = clean.replace(/^\.?\//, '');
  // Never leak absolute host paths into published security reports
  if (/^(?:[A-Za-z]:\/|Users\/|home\/|private\/|var\/|tmp\/|opt\/|etc\/)/.test(clean)) {
    return path.posix.basename(clean);
  }
  return clean;
}

/**
 * Parses NVIDIA SkillSpector JSON output supporting both v2.12.0
 * (`risk_assessment.score`, `issues[]`, `location`, `pattern`, `explanation`, `remediation`, `metadata`)
 * and legacy (`risk_score`, `findings[]`) shapes.
 */
function parseSkillSpectorOutput(stdout, scanDir = '') {
  const parsed = JSON.parse(stdout);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('SkillSpector JSON output must be an object');
  }
  const rawScore = parsed.risk_assessment?.score ?? parsed.risk_score ?? parsed.score;
  let numericScore = NaN;
  if (typeof rawScore === 'number') {
    numericScore = rawScore;
  } else if (typeof rawScore === 'string' && /^\d+(?:\.\d+)?$/.test(rawScore.trim())) {
    numericScore = Number(rawScore.trim());
  }
  if (!Number.isFinite(numericScore)) {
    throw new Error('SkillSpector JSON output missing numeric risk score');
  }
  const riskScore = Math.min(100, Math.max(0, Math.round(numericScore)));
  const rawItems = Array.isArray(parsed.issues)
    ? parsed.issues
    : Array.isArray(parsed.findings)
      ? parsed.findings
      : [];
  const findings = rawItems.map((item) => {
    const ruleId = String(item?.rule_id ?? item?.ruleId ?? item?.id ?? 'unknown');
    const rawLine = item?.location?.start_line ?? item?.line_number ?? item?.line;
    const line =
      typeof rawLine === 'number' && Number.isInteger(rawLine) && rawLine > 0 ? rawLine : null;
    const category = String(item?.category ?? item?.type ?? item?.rule_category ?? 'Security Check').trim();
    const title = String(item?.pattern ?? item?.title ?? item?.name ?? item?.rule_name ?? ruleId).trim();
    const file = normalizeFindingFile(item?.location?.file ?? item?.file ?? item?.file_path ?? '', scanDir);
    const message = String(item?.explanation ?? item?.message ?? item?.description ?? '').trim();
    const remediation = item?.remediation ? String(item.remediation).trim() : null;
    return {
      ruleId,
      category,
      title,
      severity: String(item?.severity ?? 'medium').toLowerCase(),
      file,
      line,
      message,
      ...(remediation ? { remediation } : {}),
    };
  });
  const scannerVersion = String(
    parsed.metadata?.skillspector_version ?? parsed.scanner_version ?? parsed.version ?? '2.12.0'
  );
  const rawScannedAt = String(parsed.skill?.scanned_at ?? '');
  const scannedAt = /^\d{4}-\d{2}-\d{2}/.test(rawScannedAt)
    ? rawScannedAt.slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  const result = {
    riskScore,
    findings,
    scannerVersion,
    scannedAt,
    fileCount: Array.isArray(parsed.components) ? parsed.components.length : null,
  };
  if (parsed.risk_assessment?.severity) {
    result.severity = String(parsed.risk_assessment.severity).toUpperCase();
  }
  if (parsed.risk_assessment?.recommendation) {
    result.recommendation = String(parsed.risk_assessment.recommendation).toUpperCase();
  }
  return result;
}
export { parseSkillSpectorOutput };

function stageDirForSkillSpector(dirPath, manifest) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-sp-'));
  try {
    const skip = new Set(['.git', 'node_modules', '.cache', '.skilltome-materialized.json']);
    const copySafe = (srcDir, dstDir) => {
      for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
        if (skip.has(entry.name) || entry.isSymbolicLink()) continue;
        const src = path.join(srcDir, entry.name);
        const dst = path.join(dstDir, entry.name);
        if (entry.isDirectory()) {
          fs.mkdirSync(dst, { recursive: true });
          copySafe(src, dst);
        } else if (entry.isFile()) {
          fs.copyFileSync(src, dst);
        }
      }
    };
    copySafe(path.resolve(dirPath), tmpDir);

    // Promote lowercase skill.md to SKILL.md on case-sensitive Linux if present
    const lowerSkill = path.join(tmpDir, 'skill.md');
    const upperSkill = path.join(tmpDir, 'SKILL.md');
    if (fs.existsSync(lowerSkill) && !fs.existsSync(upperSkill)) {
      fs.renameSync(lowerSkill, upperSkill);
    }
    if (!fs.existsSync(upperSkill)) {
      const safeName = String(manifest?.id || path.basename(dirPath)).replace(/[\r\n#]/g, ' ').trim().slice(0, 64);
      const safeDesc = String(manifest?.storefront?.tagline || safeName).replace(/[\r\n]/g, ' ').trim().slice(0, 200);
      const wrapper = `---\nname: ${JSON.stringify(safeName)}\ndescription: ${JSON.stringify(safeDesc)}\n---\n\n# ${safeName}\n`;
      fs.writeFileSync(upperSkill, wrapper, 'utf8');
    }

    return {
      scanDir: path.resolve(tmpDir),
      cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

/**
 * Runs NVIDIA SkillSpector if installed on PATH, otherwise runs deterministic
 * static security pattern rules. When `requireExternalCli` is true, fails closed
 * instead of silently falling back.
 */
export function runSkillSpectorStatic(
  dirPath,
  files,
  { preferExternalCli = true, requireExternalCli = false, manifest = null } = {}
) {
  if (preferExternalCli || requireExternalCli) {
    let cleanup = () => {};
    let failureReason = '';
    let shouldWarn = false;
    try {
      const staged = stageDirForSkillSpector(dirPath, manifest);
      cleanup = staged.cleanup;
      const cli = tryRunCli('skillspector', ['scan', staged.scanDir, '--no-llm', '--format', 'json']);
      if (cli.available) {
        const parsed = parseSkillSpectorOutput(cli.stdout, staged.scanDir);
        return { engine: 'nvidia-skillspector', exitCode: cli.exitCode, ...parsed };
      }
      failureReason = cli.error || 'skillspector CLI unavailable';
      shouldWarn = cli.exitCode !== null;
    } catch (err) {
      failureReason = err?.message || 'skillspector execution failed';
      shouldWarn = true;
    } finally {
      cleanup();
    }

    if (requireExternalCli) {
      return {
        engine: 'nvidia-skillspector-error',
        riskScore: 100,
        findings: [],
        error: failureReason,
      };
    }
    if (shouldWarn) {
      console.warn(`[skilltome] SkillSpector failed (${failureReason}); falling back to builtin-static rules.`);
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
 * Normalizes real NVIDIA SkillEvaluator `harness-check --json FILE` output
 * (`{ harness_compatibility: { [path]: [{ harness, status }] } }`) into Skilltome's
 * harness compatibility map, keeping fallback statuses for harnesses not in SkillEvaluator's profiles.
 */
export function parseSkillEvaluatorOutput(jsonText, fallbackCompat) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('SkillEvaluator JSON output must be an object');
  }
  const mapStatus = (raw) => {
    const s = String(raw ?? '').toLowerCase();
    if (s === 'loads' || s === 'loaded' || s === 'native') return 'native';
    if (s === 'degraded' || s === 'partial' || s === 'adapted' || s === 'warns' || s === 'warning') return 'adapted';
    if (s === 'fails' || s === 'unsupported' || s === 'blocked' || s === 'error') return 'unsupported';
    return 'adapted';
  };

  if (parsed.harness_compatibility && typeof parsed.harness_compatibility === 'object') {
    const firstKey = Object.keys(parsed.harness_compatibility)[0];
    const entries = firstKey ? parsed.harness_compatibility[firstKey] : null;
    if (Array.isArray(entries)) {
      const compat = { ...fallbackCompat };
      for (const entry of entries) {
        const id = String(entry?.harness ?? '').toLowerCase();
        if (HARNESS_IDS.includes(id)) {
          compat[id] = mapStatus(entry.status);
        }
      }
      return compat;
    }
  }

  if (parsed.agents && typeof parsed.agents === 'object') {
    const compat = { ...fallbackCompat };
    for (const id of HARNESS_IDS) {
      if (parsed.agents[id]?.status !== undefined) {
        compat[id] = mapStatus(parsed.agents[id].status);
      }
    }
    return compat;
  }

  throw new Error('SkillEvaluator JSON output missing harness_compatibility or agents');
}

function computeBuiltinHarnessCompat(manifest, files) {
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
    } else if (manifest.type === 'agent' || manifest.type === 'team') {
      compat[id] = id === 'claude-code' || id === 'codex' || id === 'opencode' ? 'native' : 'adapted';
    } else {
      compat[id] = 'native';
    }
  }
  if (manifest.type === 'mcp') {
    compat.grokbot = 'native';
    compat.antigravity = 'native';
  } else if (manifest.type === 'plugin' || hasPluginManifest) {
    compat.grokbot = hasSkillMd ? 'adapted' : 'unsupported';
    compat.antigravity = hasSkillMd ? 'adapted' : 'unsupported';
  } else if (hasHooks || manifest.type === 'agent' || manifest.type === 'team') {
    compat.grokbot = 'adapted';
    compat.antigravity = 'adapted';
  } else {
    compat.grokbot = 'native';
    compat.antigravity = 'native';
  }
  return compat;
}

/**
 * Runs NVIDIA SkillEvaluator `harness-check` if on PATH, otherwise computes
 * deterministic 6-agent compatibility from files and component type.
 */
export function runHarnessCheck(dirPath, manifest, files, { preferExternalCli = true } = {}) {
  const fallbackCompat = computeBuiltinHarnessCompat(manifest, files);

  if (preferExternalCli) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-se-'));
    const outJson = path.join(tmpDir, 'harness.json');
    try {
      const cli = tryRunCli('skillevaluator', ['harness-check', path.resolve(dirPath), '--json', outJson]);
      if (cli.exitCode === 0 && fs.existsSync(outJson)) {
        const harnessCompat = parseSkillEvaluatorOutput(fs.readFileSync(outJson, 'utf8'), fallbackCompat);
        return { engine: 'nvidia-skillevaluator', harnessCompat };
      }
      if (cli.available && cli.exitCode === 0 && cli.stdout.trim().startsWith('{')) {
        const harnessCompat = parseSkillEvaluatorOutput(cli.stdout, fallbackCompat);
        return { engine: 'nvidia-skillevaluator', harnessCompat };
      }
    } catch {
      // Fall through to built-in deterministic harness compatibility
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  return { engine: 'builtin-harness-check', harnessCompat: fallbackCompat };
}

/**
 * Scans bundled LICENSE / NOTICE files for proprietary no-redistribution text.
 */
export function checkLicenseCompliance(manifest, files) {
  const issues = [];
  const repo = manifest?.source?.repo;
  const basePath = manifest?.source?.path || '';

  if (!isAllowedLicense(manifest?.source?.license)) {
    issues.push(`Disallowed or missing SPDX license: "${manifest?.source?.license ?? ''}"`);
  }

  if (isBlockedProprietarySource(repo, basePath)) {
    issues.push(`Blocked proprietary source path: ${repo}/${basePath}`);
  }

  if (Array.isArray(manifest?.source?.include)) {
    for (const inc of manifest.source.include) {
      const joined = basePath ? `${basePath}/${inc}` : String(inc || '');
      if (isBlockedProprietarySource(repo, joined)) {
        issues.push(`Blocked proprietary source include path: ${repo}/${joined}`);
      }
    }
  }

  for (const f of files) {
    const repoPath = basePath ? `${basePath}/${f.path}` : f.path;
    if (isBlockedProprietarySource(repo, repoPath)) {
      issues.push(`Blocked proprietary file path in bundle: ${repo}/${repoPath}`);
    }
    const base = f.path.split('/').pop().toLowerCase();
    if (
      base.startsWith('license') ||
      base.startsWith('licence') ||
      base.startsWith('copying') ||
      base.startsWith('notice') ||
      base.startsWith('terms')
    ) {
      for (const pat of PROPRIETARY_LICENSE_PATTERNS) {
        if (pat.test(f.text)) {
          issues.push(`Disallowed/proprietary license clause detected in ${f.path}`);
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

  const security = runSkillSpectorStatic(dirPath, files, { ...options, manifest });
  if (security.error) {
    blockers.push(`SkillSpector CLI required but unavailable/failed: ${security.error}`);
  } else if (security.recommendation === 'BLOCK' || security.recommendation === 'REJECT') {
    blockers.push(`SkillSpector recommended ${security.recommendation} (risk ${security.riskScore}/100)`);
  } else if (security.severity === 'CRITICAL') {
    blockers.push(`SkillSpector reported CRITICAL severity (risk ${security.riskScore}/100)`);
  } else if (security.riskScore >= 50) {
    blockers.push(`SkillSpector static risk score ${security.riskScore}/100 exceeds threshold (50)`);
  } else if (security.engine === 'nvidia-skillspector' && security.exitCode === 1) {
    blockers.push(`SkillSpector exited 1 flagging elevated risk (${security.riskScore}/100)`);
  }

  const harness = runHarnessCheck(dirPath, manifest, files, options);
  const hasExecutableFiles = files.some((f) => isExecutableOrScriptFile(f));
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
