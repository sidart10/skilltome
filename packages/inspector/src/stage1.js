import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EXEC_FILE_RE,
  HARNESS_IDS,
  extractMcpServerSpec,
  extractReachableManifests,
  isAllowedLicense,
  isBlockedProprietarySource,
  isRestrictedLicenseText,
  isSafeRelativePath,
  validateManifest,
  validateRequiresGraph,
  validateServerJson,
} from '@skilltome/schema';
import { isBlockedProprietaryContent } from '@skilltome/schema/fingerprints';

const HIGH_RISK_PATTERNS = [
  {
    id: 'exfil-ssh-or-aws',
    severity: 'critical',
    points: 60,
    re: /(?:~\/\.ssh|\/\.ssh\/id_|~\/\.aws\/credentials|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|OPENAI_API_KEY|GITHUB_TOKEN)[\s\S]{0,180}(?:curl|wget|fetch|http\.request|urllib|requests\.post|nc\s)/i,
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

const EXEC_CONFIG_FILE_RE =
  /(?:(?:^|\/)(?:hooks\.json|\.claude-plugin\/hooks\.json|\.claude\/settings\.json|mcp\.json|\.mcp\.json|mcp_config\.json|server\.json|config\.toml)$|(?:^|\/)(?:hooks|routines)\/.+\.(?:json|ya?ml|toml|sh|bash|js|mjs|ts|py)$|(?:^|\/)\.github\/workflows\/.+\.ya?ml$)/i;

const STATUS_SEVERITY = { native: 0, adapted: 1, unsupported: 2 };

function isExecutableOrScriptFile(file) {
  if (!file || typeof file.path !== 'string') return false;
  if (EXEC_FILE_RE.test(file.path)) return true;
  if (typeof file.text === 'string' && /^#!/.test(file.text)) return true;
  return false;
}

function isExecutableConfigFile(file) {
  if (!file || typeof file.path !== 'string') return false;
  return EXEC_CONFIG_FILE_RE.test(file.path);
}

function tryRunCli(cmd, args, { acceptNonZeroStatus = false, env = undefined } = {}) {
  try {
    const stdout = execFileSync(cmd, args, {
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(env ? { env } : {}),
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
    // SkillEvaluator `validate` exits non-zero with plain-text diagnostics when validation fails.
    if (acceptNonZeroStatus && exitCode !== null) {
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

/**
 * Stages a materialized directory into an isolated temp folder for SkillSpector.
 * - Skips symlinks and `.skilltome-materialized.json`.
 * - Promotes lowercase `skill.md` to `SKILL.md` in-place (recursively).
 * - Only injects a synthetic root `SKILL.md` when NO root or nested `SKILL.md` exists,
 *   preserving multi-skill plugin layouts without collapsing SkillSpector into single-skill mode.
 */
export function stageDirForSkillSpector(dirPath, manifest) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-sp-'));
  try {
    const skip = new Set(['.git', 'node_modules', '.cache', '.skilltome-materialized.json']);
    let hasRootSkillMd = false;
    let hasNestedSkillMd = false;

    const copyAndNormalize = (srcDir, dstDir, depth) => {
      for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
        if (skip.has(entry.name) || entry.isSymbolicLink()) continue;
        const src = path.join(srcDir, entry.name);
        const dst = path.join(dstDir, entry.name);
        if (entry.isDirectory()) {
          fs.mkdirSync(dst, { recursive: true });
          copyAndNormalize(src, dst, depth + 1);
        } else if (entry.isFile()) {
          fs.copyFileSync(src, dst);
        }
      }

      // Promote lowercase skill.md to SKILL.md on case-sensitive Linux if present
      const lowerSkill = path.join(dstDir, 'skill.md');
      const upperSkill = path.join(dstDir, 'SKILL.md');
      if (fs.existsSync(lowerSkill) && !fs.existsSync(upperSkill)) {
        fs.renameSync(lowerSkill, upperSkill);
      }
      if (fs.existsSync(upperSkill)) {
        if (depth === 0) hasRootSkillMd = true;
        else hasNestedSkillMd = true;
      }
    };

    copyAndNormalize(path.resolve(dirPath), tmpDir, 0);

    let injectedSyntheticSkillMd = false;
    if (!hasRootSkillMd && !hasNestedSkillMd) {
      const upperSkill = path.join(tmpDir, 'SKILL.md');
      const safeName = String(manifest?.id || path.basename(dirPath))
        .replace(/[\r\n#]/g, ' ')
        .trim()
        .slice(0, 64);
      const safeDesc = String(manifest?.storefront?.tagline || safeName)
        .replace(/[\r\n]/g, ' ')
        .trim()
        .slice(0, 200);
      const wrapper = `---\nname: ${JSON.stringify(safeName)}\ndescription: ${JSON.stringify(safeDesc)}\n---\n\n# ${safeName}\n`;
      fs.writeFileSync(upperSkill, wrapper, 'utf8');
      injectedSyntheticSkillMd = true;
    }

    return {
      scanDir: path.resolve(tmpDir),
      injectedSyntheticSkillMd,
      hasNestedSkillMd,
      cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

const STRIPPED_CLI_ENV_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
  'ACTIONS_ID_TOKEN_REQUEST_URL',
  'SKILLTOME_ADMIN_TOKEN',
  'GITHUB_TOKEN',
  'GH_TOKEN',
];

function buildSanitizedCliEnv() {
  const childEnv = { ...process.env };
  for (const name of STRIPPED_CLI_ENV_VARS) {
    delete childEnv[name];
  }
  return childEnv;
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
      const cli = tryRunCli('skillspector', ['scan', staged.scanDir, '--no-llm', '--format', 'json'], {
        env: buildSanitizedCliEnv(),
      });
      if (cli.available) {
        const parsed = parseSkillSpectorOutput(cli.stdout, staged.scanDir);
        if (staged.injectedSyntheticSkillMd && Number.isInteger(parsed.fileCount) && parsed.fileCount > 0) {
          parsed.fileCount = Math.max(0, parsed.fileCount - 1);
        }
        return {
          engine: 'nvidia-skillspector',
          exitCode: cli.exitCode,
          injectedSyntheticSkillMd: staged.injectedSyntheticSkillMd,
          ...parsed,
        };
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
 * harness compatibility map, merging ALL entries conservatively (worst status wins:
 * `unsupported` > `adapted` > `native`).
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
    const keys = Object.keys(parsed.harness_compatibility);
    const merged = {};
    let sawAnyEntry = false;

    for (const key of keys) {
      const entries = parsed.harness_compatibility[key];
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        const id = String(entry?.harness ?? '').toLowerCase();
        if (!HARNESS_IDS.includes(id)) continue;
        sawAnyEntry = true;
        const mapped = mapStatus(entry.status);
        if (
          !Object.prototype.hasOwnProperty.call(merged, id) ||
          STATUS_SEVERITY[mapped] > STATUS_SEVERITY[merged[id]]
        ) {
          merged[id] = mapped;
        }
      }
    }

    if (sawAnyEntry || keys.length > 0) {
      const compat = { ...fallbackCompat, ...merged };
      if (compat['grok-bot']) compat.grokbot = compat['grok-bot'];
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
    if (compat['grok-bot']) compat.grokbot = compat['grok-bot'];
    return compat;
  }

  throw new Error('SkillEvaluator JSON output missing harness_compatibility or agents');
}

function computeBuiltinHarnessCompat(manifest, files) {
  const hasHooks = files.some((f) => /(?:^|\/)(?:hooks\.json|\.claude\/settings\.json)$/i.test(f.path));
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
    } else if (manifest.type === 'routine') {
      compat[id] = id === 'grok-bot' ? 'native' : 'adapted';
    } else {
      compat[id] = 'native';
    }
  }
  compat.grokbot = compat['grok-bot'];
  return compat;
}

const BLOCKING_CRITICAL_VALIDATORS = new Set([
  'Code Risk Analysis',
  'Secrets Detection',
  'Security',
  'License',
]);

function findExecutableOnPath(binName) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, binName);
    try {
      const stat = fs.statSync(candidate);
      if (!stat.isFile()) continue;
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Keep scanning PATH
    }
  }
  return null;
}

function resolveSkillEvaluatorKebabName(absDir, manifest) {
  for (const fileName of ['SKILL.md', 'skill.md']) {
    const full = path.join(absDir, fileName);
    try {
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      const text = fs.readFileSync(full, 'utf8');
      const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (fm) {
        const nameMatch = fm[1].match(/^name:\s*["']?([a-z0-9][a-z0-9-]{0,63})["']?\s*$/m);
        if (nameMatch) return nameMatch[1];
      }
    } catch {
      // Fall back to normalized manifest id
    }
  }
  const normalized = String(manifest?.id || path.basename(absDir))
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return normalized || 'ability';
}

function stageDirForSkillEvaluator(dirPath, manifest) {
  const absDir = path.resolve(dirPath);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-se-'));
  try {
    const outDir = path.join(tmpDir, 'out');
    fs.mkdirSync(outDir, { recursive: true });
    const kebabName = resolveSkillEvaluatorKebabName(absDir, manifest);
    const stagedDir = path.join(tmpDir, kebabName);
    fs.mkdirSync(stagedDir, { recursive: true });
    const skip = new Set(['.git', 'node_modules', '.cache', '.skilltome-materialized.json']);
    const copyTree = (srcDir, dstDir) => {
      for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
        if (skip.has(entry.name) || entry.isSymbolicLink()) continue;
        const src = path.join(srcDir, entry.name);
        const dst = path.join(dstDir, entry.name);
        if (entry.isDirectory()) {
          fs.mkdirSync(dst, { recursive: true });
          copyTree(src, dst);
        } else if (entry.isFile()) {
          fs.copyFileSync(src, dst);
        }
      }
    };
    copyTree(absDir, stagedDir);
    return {
      tmpDir,
      stagedDir,
      outDir,
      cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

/**
 * Evaluates a `skillevaluator validate -r json` report object.
 * Blocks only on Unicode smuggling failures or critical findings in security/code-risk/secrets/license validators;
 * records other failed validators as advisory `validationWarnings`.
 */
export function evaluateSkillEvaluatorReport(report) {
  const results = Array.isArray(report?.results) ? report.results : [];
  const blockers = [];
  const validationWarnings = [];

  for (const r of results) {
    const name = String(r?.validator || 'Unknown');
    if (r?.validator === 'Unicode Smuggling Detection' && r?.passed === false) {
      blockers.push('Unicode Smuggling Detection failed');
    } else if (
      BLOCKING_CRITICAL_VALIDATORS.has(name) &&
      Number(r?.summary?.critical_count || 0) > 0
    ) {
      blockers.push(`${name}: ${r.summary.critical_count} critical finding(s)`);
    } else if (r?.passed === false && !r?.skipped) {
      const detail =
        Array.isArray(r?.findings) && r.findings[0]?.message
          ? `: ${String(r.findings[0].message).trim().slice(0, 140)}`
          : '';
      validationWarnings.push(`${name}${detail}`);
    }
  }

  return {
    validationPassed: blockers.length === 0,
    validationError: blockers.length > 0 ? blockers.join('; ') : null,
    validationWarnings,
  };
}

/**
 * Runs NVIDIA SkillEvaluator `validate` + `harness-check` if on PATH.
 * When `requireExternalCli` is true, fails closed on missing or crashed CLI instead
 * of silently falling back to deterministic compatibility heuristics.
 */
export function runHarnessCheck(
  dirPath,
  manifest,
  files,
  { preferExternalCli = true, requireExternalCli = false } = {}
) {
  const fallbackCompat = computeBuiltinHarnessCompat(manifest, files);

  if (preferExternalCli || requireExternalCli) {
    const absDir = path.resolve(dirPath);
    const childEnv = buildSanitizedCliEnv();
    if (!childEnv.SKILLEVALUATOR_SKILLSPECTOR_PATH) {
      const spBin = findExecutableOnPath('skillspector');
      if (spBin) childEnv.SKILLEVALUATOR_SKILLSPECTOR_PATH = spBin;
    }

    const staged = stageDirForSkillEvaluator(absDir, manifest);
    const outJson = path.join(staged.tmpDir, 'harness.json');
    try {
      const valCli = tryRunCli(
        'skillevaluator',
        [
          'validate',
          staged.stagedDir,
          '--tiers',
          '1',
          '--profile',
          'registry',
          '--checks',
          'unicode,code-risk,harness',
          '-r',
          'json',
          '-o',
          staged.outDir,
        ],
        { acceptNonZeroStatus: true, env: childEnv }
      );
      if (!valCli.available) {
        if (requireExternalCli) {
          return {
            engine: 'nvidia-skillevaluator-error',
            harnessCompat: fallbackCompat,
            validationPassed: false,
            error: valCli.error || 'skillevaluator CLI unavailable',
          };
        }
        return { engine: 'builtin-harness-check', harnessCompat: fallbackCompat, validationPassed: null };
      }

      const reportFile = fs.existsSync(staged.outDir)
        ? fs
            .readdirSync(staged.outDir)
            .filter((f) => f.endsWith('.json'))
            .sort()[0]
        : null;

      if (reportFile) {
        const report = JSON.parse(fs.readFileSync(path.join(staged.outDir, reportFile), 'utf8'));
        const { validationPassed, validationError, validationWarnings } =
          evaluateSkillEvaluatorReport(report);
        const hasHarnessCompat =
          report?.harness_compatibility &&
          typeof report.harness_compatibility === 'object' &&
          Object.keys(report.harness_compatibility).length > 0;
        const harnessCompat = hasHarnessCompat
          ? parseSkillEvaluatorOutput(JSON.stringify(report), fallbackCompat)
          : fallbackCompat;
        return {
          engine: 'nvidia-skillevaluator',
          harnessCompat,
          validationPassed,
          ...(validationError ? { validationError } : {}),
          ...(validationWarnings.length > 0 ? { validationWarnings } : {}),
        };
      }

      const validationPassed = valCli.exitCode === 0;
      const validationError = validationPassed
        ? null
        : (valCli.stderr || valCli.stdout || `skillevaluator validate exited ${valCli.exitCode}`)
            .trim()
            .slice(0, 400);

      const cli = tryRunCli('skillevaluator', ['harness-check', staged.stagedDir, '--json', outJson], {
        env: childEnv,
      });
      if (cli.exitCode === 0 && fs.existsSync(outJson)) {
        const harnessCompat = parseSkillEvaluatorOutput(fs.readFileSync(outJson, 'utf8'), fallbackCompat);
        return {
          engine: 'nvidia-skillevaluator',
          harnessCompat,
          validationPassed,
          ...(validationError ? { validationError } : {}),
        };
      }
      if (cli.available && cli.exitCode === 0 && cli.stdout.trim().startsWith('{')) {
        const harnessCompat = parseSkillEvaluatorOutput(cli.stdout, fallbackCompat);
        return {
          engine: 'nvidia-skillevaluator',
          harnessCompat,
          validationPassed,
          ...(validationError ? { validationError } : {}),
        };
      }

      if (requireExternalCli) {
        return {
          engine: 'nvidia-skillevaluator-error',
          harnessCompat: fallbackCompat,
          validationPassed,
          error: cli.error || `skillevaluator harness-check exited ${cli.exitCode}`,
          ...(validationError ? { validationError } : {}),
        };
      }
      if (!validationPassed) {
        return {
          engine: 'builtin-harness-check',
          harnessCompat: fallbackCompat,
          validationPassed: false,
          validationError,
        };
      }
    } catch (err) {
      if (requireExternalCli) {
        return {
          engine: 'nvidia-skillevaluator-error',
          harnessCompat: fallbackCompat,
          validationPassed: false,
          error: err?.message || 'skillevaluator execution failed',
        };
      }
    } finally {
      staged.cleanup();
    }
  }

  return { engine: 'builtin-harness-check', harnessCompat: fallbackCompat, validationPassed: null };
}

function validateDeclaredLicenseExpression(rawLicense) {
  const cleaned = String(rawLicense ?? '').trim();
  if (!cleaned) return { ok: true };
  if (/^(?:UNLICENSED|PROPRIETARY|NONE)$/i.test(cleaned) || /^SEE\s+LICEN[CS]E\s+IN\b/i.test(cleaned)) {
    return { ok: false, reason: `disallowed license "${cleaned}"` };
  }
  if (isRestrictedLicenseText(cleaned)) {
    return { ok: false, reason: `restricted license "${cleaned}"` };
  }

  const unwrap = (s) => {
    let cur = s.trim();
    while (cur.startsWith('(') && cur.endsWith(')')) {
      let depth = 0;
      let wrapsWhole = true;
      for (let i = 0; i < cur.length; i++) {
        if (cur[i] === '(') depth += 1;
        else if (cur[i] === ')') depth -= 1;
        if (depth === 0 && i < cur.length - 1) {
          wrapsWhole = false;
          break;
        }
      }
      if (!wrapsWhole) break;
      cur = cur.slice(1, -1).trim();
    }
    return cur;
  };
  const expr = unwrap(cleaned);

  if (/\s+AND\s+/i.test(expr)) {
    const parts = expr.split(/\s+AND\s+/i).map(unwrap).filter(Boolean);
    const bad = parts.filter((p) => !isAllowedLicense(p));
    if (bad.length > 0) {
      return { ok: false, reason: `AND license expression includes disallowed term(s) in "${cleaned}"` };
    }
    return { ok: true };
  }
  if (/\s+OR\s+/i.test(expr)) {
    const parts = expr.split(/\s+OR\s+/i).map(unwrap).filter(Boolean);
    if (!parts.some((p) => isAllowedLicense(p))) {
      return { ok: false, reason: `OR license expression has no allowlisted permissive option in "${cleaned}"` };
    }
    return { ok: true };
  }
  if (!isAllowedLicense(expr)) {
    return { ok: false, reason: `license "${cleaned}" is not in the permissive SPDX allowlist` };
  }
  return { ok: true };
}

function extractTomlSectionLicense(text, allowedSections) {
  const lines = String(text ?? '').split(/\r?\n/);
  let currentSection = '';
  const found = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const sectionMatch = trimmed.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim().toLowerCase();
      continue;
    }
    if (!allowedSections.includes(currentSection)) continue;
    const strMatch = trimmed.match(/^license\s*=\s*(?:"([^"]*)"|'([^']*)')/);
    if (strMatch) {
      found.push(strMatch[1] ?? strMatch[2] ?? '');
      continue;
    }
    const inlineMatch = trimmed.match(/^license\s*=\s*\{[^}]*\btext\s*=\s*(?:"([^"]*)"|'([^']*)')/);
    if (inlineMatch) {
      found.push(inlineMatch[1] ?? inlineMatch[2] ?? '');
    }
  }
  return found;
}

function validatePackageManifestLicense(file) {
  const issues = [];
  const base = file.path.split('/').pop().toLowerCase();
  const text = typeof file.text === 'string' ? file.text : '';

  if (base === 'package.json') {
    let pkg;
    try {
      pkg = JSON.parse(text);
    } catch (err) {
      issues.push(`${file.path} contains invalid JSON (${err.message})`);
      return issues;
    }
    if (!pkg || typeof pkg !== 'object') return issues;
    if (pkg.license !== undefined && pkg.license !== null) {
      const licStr =
        typeof pkg.license === 'string'
          ? pkg.license
          : typeof pkg.license?.type === 'string'
            ? pkg.license.type
            : '';
      if (licStr) {
        const check = validateDeclaredLicenseExpression(licStr);
        if (!check.ok) {
          issues.push(`${file.path} declares ${check.reason}`);
        }
      }
    }
    if (Array.isArray(pkg.licenses)) {
      for (const entry of pkg.licenses) {
        const licStr = typeof entry === 'string' ? entry : String(entry?.type ?? '');
        if (!licStr.trim()) continue;
        const check = validateDeclaredLicenseExpression(licStr);
        if (!check.ok) {
          issues.push(`${file.path} declares ${check.reason}`);
        }
      }
    }
  } else if (base === 'pyproject.toml') {
    const found = extractTomlSectionLicense(text, ['project', 'tool.poetry']);
    for (const licStr of found) {
      const check = validateDeclaredLicenseExpression(licStr);
      if (!check.ok) {
        issues.push(`${file.path} declares ${check.reason}`);
      }
    }
  } else if (base === 'cargo.toml') {
    const found = extractTomlSectionLicense(text, ['package']);
    for (const licStr of found) {
      const normalized = licStr.replace(/\s*\/\s*/g, ' OR ');
      const check = validateDeclaredLicenseExpression(normalized);
      if (!check.ok) {
        issues.push(`${file.path} declares ${check.reason}`);
      }
    }
  }
  return issues;
}

/**
 * Scans bundled LICENSE / NOTICE files (including nested subdirs) AND package
 * manifest license declarations (`package.json`, `pyproject.toml`, `Cargo.toml`)
 * for proprietary, copyleft, or mismatched licenses.
 */
export function checkLicenseCompliance(manifest, files) {
  const issues = [];
  const sourceKind = manifest?.source?.kind ?? 'git';
  const repo = manifest?.source?.repo;
  const basePath = manifest?.source?.path || '';

  if (sourceKind === 'remote-mcp') {
    if (manifest?.source?.license !== undefined && !isAllowedLicense(manifest.source.license)) {
      issues.push(`Disallowed SPDX license: "${manifest.source.license}"`);
    }
  } else if (!isAllowedLicense(manifest?.source?.license)) {
    issues.push(`Disallowed or missing SPDX license: "${manifest?.source?.license ?? ''}"`);
  }

  if (repo && isBlockedProprietarySource(repo, basePath)) {
    issues.push(`Blocked proprietary source path: ${repo}/${basePath}`);
  }

  if (repo && Array.isArray(manifest?.source?.include)) {
    for (const inc of manifest.source.include) {
      const joined = basePath ? `${basePath}/${inc}` : String(inc || '');
      if (isBlockedProprietarySource(repo, joined)) {
        issues.push(`Blocked proprietary source include path: ${repo}/${joined}`);
      }
    }
  }

  for (const f of files) {
    const repoPath = basePath ? `${basePath}/${f.path}` : f.path;
    if (repo && isBlockedProprietarySource(repo, repoPath)) {
      issues.push(`Blocked proprietary file path in bundle: ${repo}/${repoPath}`);
    }
    if (isBlockedProprietaryContent(f.buffer ?? f.text)) {
      issues.push(`Blocked proprietary document-skill content fingerprint detected in ${f.path}`);
    }
    const base = f.path.split('/').pop().toLowerCase();
    if (
      base.startsWith('license') ||
      base.startsWith('licence') ||
      base.startsWith('copying') ||
      base.startsWith('notice') ||
      base.startsWith('terms')
    ) {
      if (isRestrictedLicenseText(f.text)) {
        issues.push(`Disallowed/proprietary license clause detected in ${f.path}`);
      }
    }
    if (base === 'package.json' || base === 'pyproject.toml' || base === 'cargo.toml') {
      issues.push(...validatePackageManifestLicense(f));
    }
  }

  return { passed: issues.length === 0, issues };
}

function resolveMaterializationMeta(dirPath, options) {
  if (options.materializationMeta !== undefined) {
    return options.materializationMeta;
  }
  if (!dirPath) return null;
  const markerPath = path.join(dirPath, '.skilltome-materialized.json');
  if (!fs.existsSync(markerPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
    return { partialScan: true, corruptMarker: true };
  } catch {
    return { partialScan: true, corruptMarker: true };
  }
}

/**
 * Executes complete fail-closed Stage 1 deterministic verification.
 */
export function runStage1(dirPath, manifest, files, options = {}) {
  const blockers = [];
  const sourceKind = manifest?.source?.kind ?? 'git';

  // 1. Validate structural manifest (without requiring pre-populated audit block)
  const rawCandidate = { ...manifest };
  delete rawCandidate.audit;
  const schemaCheck = validateManifest(rawCandidate);
  if (!schemaCheck.valid) {
    blockers.push(...schemaCheck.errors.map((e) => `Schema: ${e}`));
  }

  // 2. Fail-closed materialization / partialScan gate
  const materializationMeta = resolveMaterializationMeta(dirPath, options);
  const partialScan = Boolean(
    materializationMeta &&
      (materializationMeta.partialScan === true ||
        materializationMeta.corruptMarker === true ||
        Number(materializationMeta.skippedOversizeCount || 0) > 0 ||
        Number(materializationMeta.skippedOpaqueBinaryCount || 0) > 0 ||
        Number(materializationMeta.skippedSymlinkCount || 0) > 0 ||
        materializationMeta.truncatedByFileCap === true)
  );
  if (partialScan && !options.allowPartialScan) {
    const reasons = [];
    if (materializationMeta.corruptMarker) reasons.push('corrupt materialization marker');
    if (materializationMeta.truncatedByFileCap) reasons.push('truncatedByFileCap=true');
    if (Number(materializationMeta.skippedOversizeCount || 0) > 0) {
      reasons.push(`skippedOversize=${materializationMeta.skippedOversizeCount}`);
    }
    if (Number(materializationMeta.skippedOpaqueBinaryCount || 0) > 0) {
      reasons.push(`skippedOpaqueBinary=${materializationMeta.skippedOpaqueBinaryCount}`);
    }
    if (Number(materializationMeta.skippedSymlinkCount || 0) > 0) {
      reasons.push(`skippedSymlinks=${materializationMeta.skippedSymlinkCount}`);
    }
    if (reasons.length === 0) reasons.push('partialScan=true');
    blockers.push(`Materialization partialScan blocked: ${reasons.join(', ')}`);
  }

  // 3. Bundle file path safety & case-insensitive collision check
  if (sourceKind === 'git') {
    const seenLower = new Set();
    for (const f of files) {
      if (!isSafeRelativePath(f?.path) || f?.path === '') {
        blockers.push(`Bundle: unsafe relative file path "${String(f?.path)}"`);
        continue;
      }
      const lower = f.path.toLowerCase();
      if (seenLower.has(lower)) {
        blockers.push(`Bundle: case-insensitive path collision at "${f.path}"`);
      }
      seenLower.add(lower);
    }
  }

  // 4. License compliance (including nested LICENSE & package.json/pyproject.toml/Cargo.toml)
  const licenseCheck = checkLicenseCompliance(manifest, files);
  if (!licenseCheck.passed) {
    blockers.push(...licenseCheck.issues.map((e) => `License: ${e}`));
  }

  // 5. Git-backed MCP structural spec & Official MCP Registry server.json gate
  let mcpSpec = null;
  let serverJsonCheck = null;
  let serverJsonName = null;
  const serverJsonPackages = [];
  if (manifest?.type === 'mcp' && sourceKind === 'git') {
    mcpSpec = extractMcpServerSpec(manifest, files);
    if (!mcpSpec) {
      blockers.push(
        'MCP: missing valid version-pinned server.json or mcp.json launch spec (extractMcpServerSpec returned null)'
      );
    }
    const serverJsonFiles = files.filter((f) => /(^|\/)server\.json$/i.test(f.path));
    for (const sf of serverJsonFiles) {
      let parsed;
      try {
        parsed = JSON.parse(sf.text);
      } catch (err) {
        blockers.push(`MCP server.json (${sf.path}): invalid JSON (${err.message})`);
        continue;
      }
      const check = validateServerJson(parsed);
      const sfName = typeof parsed?.name === 'string' ? parsed.name.trim() : null;
      if (!serverJsonCheck) {
        serverJsonCheck = check;
        serverJsonName = sfName;
      }
      for (const pkg of check.packages || []) {
        serverJsonPackages.push({ pkg, serverJsonName: sfName, file: sf.path });
      }
      if (!check.valid) {
        blockers.push(...check.errors.map((e) => `MCP server.json (${sf.path}): ${e}`));
      }
    }
  }

  // 6. Acyclic / non-dangling source.requires verification scoped to reachable subgraph
  if (
    Array.isArray(options.registryManifests) &&
    Array.isArray(manifest?.source?.requires) &&
    manifest.source.requires.length > 0
  ) {
    const mergedPool = [
      ...options.registryManifests.filter((m) => m && m.id !== manifest.id),
      manifest,
    ];
    const reachable = extractReachableManifests([manifest.id], mergedPool);
    const graphCheck = validateRequiresGraph(reachable);
    if (!graphCheck.valid) {
      for (const d of graphCheck.dangling) {
        if (d.id === manifest.id || reachable.some((m) => m.id === d.id)) {
          blockers.push(`Requires: Dangling source.requires reference: "${d.id}" requires missing ability "${String(d.missing)}"`);
        }
      }
      for (const cycle of graphCheck.cycles) {
        if (cycle.includes(manifest.id) || cycle.some((id) => reachable.some((m) => m.id === id))) {
          blockers.push(`Requires: Cyclic source.requires dependency: ${cycle.join(' -> ')}`);
        }
      }
    }
  }

  // 7. Static security scan (SkillSpector for git bundles; metadata-only for remote-mcp)
  const security =
    sourceKind === 'remote-mcp'
      ? { engine: 'remote-mcp-metadata', riskScore: 0, findings: [] }
      : runSkillSpectorStatic(dirPath, files, { ...options, manifest });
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

  // 8. SkillEvaluator validate + harness-check (skipped for empty remote-mcp cache dir)
  const harness =
    sourceKind === 'remote-mcp'
      ? {
          engine: 'remote-mcp-metadata',
          harnessCompat: computeBuiltinHarnessCompat(manifest, files),
          validationPassed: true,
        }
      : runHarnessCheck(dirPath, manifest, files, options);
  if (harness.error) {
    blockers.push(`SkillEvaluator CLI required but unavailable/failed: ${harness.error}`);
  } else if (harness.validationPassed === false && harness.validationError) {
    blockers.push(`SkillEvaluator validate failed: ${harness.validationError}`);
  }

  const hasExecutableFiles = files.some((f) => isExecutableOrScriptFile(f));
  const hasExecutableConfigFiles = files.some((f) => isExecutableConfigFile(f));
  const needsAgenticSecurityAudit =
    hasExecutableFiles ||
    hasExecutableConfigFiles ||
    manifest.type === 'mcp' ||
    manifest.type === 'plugin' ||
    manifest.type === 'routine' ||
    security.riskScore >= 15;

  return {
    passed: blockers.length === 0,
    blockers,
    licenseCheck,
    security,
    harness,
    mcpSpec,
    serverJsonCheck,
    serverJsonName,
    serverJsonPackages,
    materializationMeta,
    partialScan,
    hasExecutableFiles,
    hasExecutableConfigFiles,
    needsAgenticSecurityAudit,
  };
}
