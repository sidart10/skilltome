import fs from 'node:fs';
import { EXEC_FILE_RE } from '@skilltome/schema';
import { runSkillSpectorStatic } from './stage1.js';
import { defaultHarnesses, discover } from './conflict-discovery.js';
import { review } from './conflict-review.js';

const secretRead =
  /(?:\b(?:cat|source|type|read\w*|open|Get-Content|load_dotenv)\b|<)[^\n]{0,120}(?:\.env\b|\.ssh\/|\.aws\/credentials|\.netrc|\.npmrc|credentials\.json)|(?:process\.env\.|os\.environ|\bgetenv\b|\bprintenv\s+|\$\{?)['"(\[\s]*[\w]*(?:SECRET|TOKEN|PASSWORD|API_KEY)\b/i;
const hostPath = /(?:\/(?:home|Users|opt|usr\/local|root)\/|[a-z]:[\\/]Users[\\/]|~\/\.[\w-]+\/)/i;

export const conflictChecks = {
  security({ inputs, block }) {
    const scripts = inputs.filter(
      (f) =>
        EXEC_FILE_RE.test(f.path) ||
        f.text.startsWith('#!') ||
        /(?:hooks|settings[^/]*)\.json$/.test(f.path),
    );
    for (const f of scripts) if (secretRead.test(f.text)) block('secret-read', f.path);
    const scan = runSkillSpectorStatic(null, scripts, { preferExternalCli: false });
    for (const f of scan.findings) {
      if (['high', 'critical'].includes(f.severity)) block(f.ruleId, f.file);
    }
  },
  collisions({ plugins, block }) {
    const owners = new Map();
    for (const plugin of plugins) {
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
  for (const field of ['harnesses', 'checks', 'categories']) {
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
  const descriptionChars = plugins
    .flatMap((p) => p.skills)
    .reduce((n, s) => n + s.description.length, 0);
  const descriptionBudget =
    Number.isSafeInteger(registry.descriptionBudget) && registry.descriptionBudget >= 0
      ? registry.descriptionBudget
      : 16000;
  const context = { inputs, plugins, harnesses, descriptionChars, descriptionBudget, warn, block };
  for (const run of Object.values(conflictChecks)) run(context);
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
  const stage2 = await review(plugins, constitution, {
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
