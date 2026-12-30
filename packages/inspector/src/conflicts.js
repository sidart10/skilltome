import fs from 'node:fs';
import { EXEC_FILE_RE } from '@skilltome/schema';
import { runSkillSpectorStatic } from './stage1.js';
import { defaultHarnesses, discover } from './conflict-discovery.js';
import { review } from './conflict-review.js';

const credentialRead =
  /(?:\b(?:cat|source|type|Get-Content)\s+|\b(?:readFile(?:Sync)?|read_text|open|load_dotenv)\s*\(|<(?![\w-]+>))[^;\n]{0,240}?(?<![\w)\]])(?:\.env\b|\.ssh\/|\.aws\/credentials|\.netrc|\.npmrc|credentials\.json)/i;

// Preserve quoted paths and URLs. Only the credential heuristics use this view.
function withoutComments({ path, text }) {
  const js = /\.[cm]?[jt]sx?$/i.test(path) || /^#!.*\bnode\b/.test(text);
  const block = js || /\.css$/i.test(path);
  const python = /\.py$/i.test(path) || /^#!.*\bpython\d*/.test(text);
  const shell = /\.(?:sh|bash|zsh)$/i.test(path) || /^#!.*\b(?:ba|z)?sh\b/.test(text);
  if (!block && !python && !shell) return text;
  let quote = '';
  let start = 0;
  let result = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && !(shell && quote === "'")) {
      i++;
      continue;
    }
    if (quote) {
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'" || (js && c === '`')) {
      quote = c;
      continue;
    }
    const hash = c === '#' && (python || (shell && (!i || /[\s;|&()]/.test(text[i - 1]))));
    if (hash || (js && text.startsWith('//', i))) {
      result += text.slice(start, i);
      const end = text.indexOf('\n', i);
      if (end === -1) return result;
      start = i = end;
    } else if (block && text.startsWith('/*', i)) {
      result += text.slice(start, i) + ' ';
      const end = text.indexOf('*/', i + 2);
      if (end === -1) return result;
      start = end + 2;
      i = end + 1;
    }
  }
  return result + text.slice(start);
}

const secretReference =
  /(?:process\.env\.|os\.environ|\bgetenv\b|\bprintenv\s+|\$\{?)['"(\[\s]*\w*(?:SECRET|TOKEN|PASSWORD|API_KEY)\b/i;
const sends = /\b(?:curl|wget)\s|\b(?:fetch|https?\.request|requests\.post)\s*\(/i;
const testPath = /(?:^|\/)(?:__tests__|tests?|fixtures?)\/|\.(?:test|spec)\./i;
const hostPath = /(?:\/(?:home|Users|opt|usr\/local|root)\/|[a-z]:[\\/]Users[\\/]|~\/\.[\w-]+\/)/i;

export const conflictChecks = {
  security({ inputs, block, warn }) {
    const scripts = inputs.filter(
      (f) =>
        EXEC_FILE_RE.test(f.path) ||
        f.text.startsWith('#!') ||
        /(?:hooks|settings[^/]*)\.json$/.test(f.path),
    );
    const securityFinding = (path) => (testPath.test(path) ? warn : block);
    for (const f of scripts) {
      const text = withoutComments(f);
      const read = credentialRead.test(text);
      const reference = secretReference.test(text);
      if ((read || reference) && sends.test(text)) securityFinding(f.path)('secret-read', f.path);
      else if (read)
        (/(?:^|\/)docs?\//i.test(f.path) ? warn : securityFinding(f.path))('secret-read', f.path);
      else if (reference) warn('secret-reference', f.path);
    }
    const scan = runSkillSpectorStatic(null, scripts, { preferExternalCli: false });
    for (const f of scan.findings) {
      if (['high', 'critical'].includes(f.severity)) securityFinding(f.file)(f.ruleId, f.file);
    }
  },
  collisions({ plugins, block }) {
    const owners = new Map();
    for (const plugin of plugins) {
      if (plugin.disabled) continue;
      for (const skill of plugin.skills) {
        if (!owners.has(skill.name)) owners.set(skill.name, new Set());
        owners.get(skill.name).add(plugin.id);
      }
    }
    for (const [name, ids] of owners) if (ids.size > 1) block('skill-collision', name, [...ids]);
  },
  paths({ inputs, warn }) {
    for (const f of inputs) if (hostPath.test(f.text)) warn('host-path', f.path);
  },
  budget({ descriptionChars, descriptionBudget, warn }) {
    if (descriptionChars > descriptionBudget)
      warn('description-budget', descriptionChars + ' / ' + descriptionBudget);
  },
  compatibility({ plugins, harnesses, warn }) {
    for (const plugin of plugins) {
      if (plugin.standalone || plugin.configured) continue;
      for (const { directory, manifest = 'plugin.json' } of harnesses) {
        const expected = (plugin.id === '.' ? '' : plugin.id + '/') + directory + '/' + manifest;
        if (!plugin.files.some((f) => f.path === expected))
          warn('missing-manifest', expected, [plugin.id]);
      }
    }
  },
};

export async function inspectConflicts(root, options = {}) {
  const findings = [];
  const emit =
    (severity) =>
    (category, message, subjects = []) =>
      findings.push({ severity, category, message, subjects });
  const warn = emit('warn');
  const block = emit('block');
  const registry = options.registry ?? {};
  for (const field of ['harnesses', 'checks', 'categories', 'conflictSignals']) {
    if (field in registry && !Array.isArray(registry[field])) warn('invalid-config', field);
  }
  const harnesses = [...defaultHarnesses];
  for (const item of Array.isArray(registry.harnesses) ? registry.harnesses : []) {
    if (
      item?.manifest === null ||
      !item?.directory ||
      typeof item.directory !== 'string' ||
      typeof (item.manifest ?? '') !== 'string'
    ) {
      warn('invalid-config', 'harness');
      continue;
    }
    const existing = harnesses.find((h) => h.directory === item.directory);
    if (existing) harnesses.splice(harnesses.indexOf(existing), 1);
    if (item.enabled !== false) harnesses.push(item);
  }
  const { inputs, plugins, rules, enabled } = discover(root, harnesses, warn);
  const active = plugins.filter((p) => !p.disabled);
  const descriptionChars = active.flatMap((p) => p.skills).reduce((n, s) => n + s.description.length, 0);
  const descriptionBudget =
    Number.isSafeInteger(registry.descriptionBudget) && registry.descriptionBudget >= 0
      ? registry.descriptionBudget
      : 16000;
  const context = { inputs, plugins, harnesses, descriptionChars, descriptionBudget, warn, block };
  for (const [id, run] of Object.entries(conflictChecks)) {
    const override = registry.builtins?.[id];
    if (override?.enabled === false) continue;
    const grade = override?.severity;
    run(
      grade === 'warn' || grade === 'block'
        ? { ...context, warn: emit(grade), block: emit(grade) }
        : context,
    );
  }
  for (const rule of Array.isArray(registry.checks) ? registry.checks : []) {
    try {
      if (typeof rule.category !== 'string' || typeof rule.pattern !== 'string') throw Error();
      const pattern = new RegExp(rule.pattern, 'i');
      const matchPath = new RegExp(rule.path ?? '', 'i');
      for (const file of inputs) {
        if (matchPath.test(file.path) && pattern.test(file.text)) {
          (rule.severity === 'block' ? block : warn)(rule.category, file.path);
        }
      }
    } catch {
      warn('invalid-config', 'check');
    }
  }
  let constitution;
  if (options.constitution) {
    try {
      constitution = fs.readFileSync(options.constitution, 'utf8');
    } catch {
      warn('missing-constitution', 'constitution');
    }
  }
  const stage2 = await review(active, constitution, {
    conflictSignals: Array.isArray(registry.conflictSignals) ? registry.conflictSignals : [],
    ...options,
    rules,
    categories: registry.categories,
  });
  if (stage2.skipped) warn('incomplete-review', String(stage2.skipped) + ' pairs skipped');
  return {
    plugins: plugins.map(({ files, ...p }) => p),
    enabled,
    descriptionChars,
    descriptionBudget,
    blocked: findings.some((f) => f.severity === 'block'),
    findings,
    stage2,
  };
}
