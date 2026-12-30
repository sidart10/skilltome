import { EXEC_FILE_RE } from '@skilltome/schema';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parse as toml } from 'smol-toml';
import { parse as yaml } from 'yaml';

export const defaultHarnesses = [
  '.claude-plugin',
  '.codex-plugin',
  '.antigravity-plugin',
  '.cursor-plugin',
  '.muse-plugin',
  '.agents',
  '.pi',
].map((directory) => ({ directory, manifest: 'plugin.json' }));

// Read HEAD blobs directly. Neither working tree edits nor symlink targets are inputs.
function snapshot(root, warn) {
  const git = (args) =>
    execFileSync('git', args, {
      cwd: root,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 128 * 1024 ** 2,
    });
  try {
    git(['rev-parse', '--show-toplevel']);
  } catch {
    return disk();
  }
  function disk(untracked = false) {
    const files = new Map();
    function visit(dir) {
      for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        if (['.git', 'node_modules', '.cache'].includes(entry.name)) continue;
        const name = path.posix.join(dir, entry.name);
        if (entry.isDirectory()) visit(name);
        if (entry.isFile()) files.set(name, () => fs.readFileSync(path.join(root, name), 'utf8'));
      }
    }
    visit('');
    if (untracked && files.size)
      warn('untracked-scan', 'Empty Git snapshot. Scanning untracked files on disk.');
    return files;
  }
  const files = new Map();
  try {
    git(['rev-parse', '--verify', 'HEAD']);
  } catch {
    return disk(true);
  }
  const tree = git(['ls-tree', '-rz', 'HEAD']).toString();
  for (const row of tree.split('\0')) {
    const match = /^100\d+ blob (\w+)\t(.+)$/s.exec(row);
    if (match) files.set(match[2], match[1]);
  }
  return files.size ? files : disk(true);
}

function materialize(root, entries) {
  if (!entries.length) return [];
  if (typeof entries[0][1] === 'function') {
    return entries.map(([path, read]) => ({ path, text: read() }));
  }
  const data = execFileSync('git', ['cat-file', '--batch'], {
    cwd: root,
    input: entries.map(([, sha]) => sha + '\n').join(''),
    maxBuffer: 128 * 1024 ** 2,
  });
  let offset = 0;
  return entries.map(([path]) => {
    const end = data.indexOf(10, offset);
    const size = Number(data.toString('ascii', offset, end).split(' ')[2]);
    offset = end + size + 2;
    return { path, text: data.toString('utf8', end + 1, offset - 1) };
  });
}

const ruleFile = /(?:^|\/)(?:rules\/.*\.(?:md|mdc)|AGENTS\.md|CLAUDE\.md)$/;
const settings = /(?:^|\/)\.claude\/settings[^/]*\.json$/;
const config = /(?:^|\/)\.codex\/config\.toml$/;
const skill = /(?:^|\/)SKILL\.md$/;
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);

export function discover(root, harnesses, warn) {
  const files = snapshot(root, warn);
  const roots = new Map();
  const manifests = new Set();
  const states = new Map();
  const rules = [];
  const names = [...files.keys()].sort();
  function add(dir, standalone = false) {
    if (!roots.has(dir))
      roots.set(dir, { id: dir || '.', standalone, files: [], skills: [], names: [] });
  }
  for (const name of names) {
    for (const { directory, manifest = 'plugin.json' } of harnesses) {
      const suffix = directory + '/' + manifest;
      if (name === suffix || name.endsWith('/' + suffix)) {
        add(name.slice(0, -suffix.length).replace(/\/$/, ''));
        manifests.add(name);
      }
    }
  }
  const owner = (name) => {
    let dir = path.posix.dirname(name);
    while (dir !== '.') {
      if (roots.has(dir)) return roots.get(dir);
      dir = path.posix.dirname(dir);
    }
    return roots.get('');
  };
  const byDepth = names
    .filter((name) => skill.test(name))
    .sort((a, b) => a.split('/').length - b.split('/').length);
  for (const name of byDepth) {
    if (!owner(name)) {
      const dir = path.posix.dirname(name);
      add(dir === '.' ? '' : dir, true);
    }
  }
  const selected = names.filter(
    (name) =>
      ((roots.size === 0 && EXEC_FILE_RE.test(name)) ||
        settings.test(name) ||
        config.test(name) ||
        owner(name) ||
        ruleFile.test(name) ||
        harnesses.some(({ directory }) => ('/' + name).includes('/' + directory + '/'))) &&
      !/(?:^|\/)(?:\.env(?:\.|$)|node_modules\/|\.cache\/)|\.(?:png|jpg|zip|woff2?|pdf)$/i.test(name),
  );
  const inputs = materialize(
    root,
    selected.map((name) => [name, files.get(name)]),
  );
  const local = (f) => Number(f.path.endsWith('.claude/settings.local.json'));
  inputs.sort((a, b) => local(a) - local(b));
  for (const file of inputs) {
    const { path: name, text } = file;
    const plugin = owner(name);
    plugin?.files.push(file);
    if (!plugin && ruleFile.test(name)) rules.push(file);
    try {
      if (settings.test(name) || config.test(name)) {
        const doc = config.test(name) ? toml(text) : JSON.parse(text);
        const plugins = config.test(name) ? doc.plugins : doc.enabledPlugins;
        if (!object(doc) || (plugins !== undefined && !object(plugins))) throw Error();
        for (const [id, value] of Object.entries(plugins ?? {})) {
          const state = object(value) ? (value.enabled ?? true) : value;
          if (typeof state === 'boolean') states.set(id, state);
          else warn('invalid-config', name);
        }
      }
      if (manifests.has(name)) {
        file.manifest = true;
        const doc = JSON.parse(text);
        if (!object(doc)) throw Error();
        if (typeof doc.name === 'string') plugin.names.push(doc.name);
      }
      if (skill.test(name)) {
        const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
        let meta = {};
        try {
          if (header) meta = yaml(header[1], { maxAliasCount: 0, logLevel: 'silent' });
          else if (text.startsWith('---')) warn('invalid-config', name);
        } catch {
          warn('invalid-config', name);
        }
        plugin.skills.push({
          name:
            (typeof meta?.name === 'string' && meta.name.trim()) ||
            path.posix.basename(path.posix.dirname(name)),
          description: typeof meta?.description === 'string' ? meta.description : '',
          path: name,
        });
      }
    } catch {
      warn('invalid-config', name);
    }
  }
  const plugins = [...roots.values()];
  const enabled = [];
  for (const [name, active] of states) {
    const matches = plugins.filter(
      (p) => p.names.includes(name.split('@')[0]) || path.posix.basename(p.id) === name.split('@')[0],
    );
    if (!active) {
      if (matches.length === 1 && !matches[0].enabledAs) matches[0].disabled = true;
      continue;
    }
    enabled.push(name);
    if (matches.length === 1) delete matches[0].disabled;
    if (matches.length === 1) (matches[0].enabledAs ??= []).push(name);
    else
      plugins.push({ id: 'configured:' + name, names: [name], files: [], skills: [], configured: true });
  }
  // Keep one logical skill for identical copies at parallel harness paths.
  const mirrors = new Set();
  const textByPath = new Map(inputs.map((file) => [file.path, file.text]));
  for (const plugin of plugins) {
    if (plugin.disabled) continue;
    plugin.skills = plugin.skills.filter((skill) => {
      const canonical = skill.path.replace(/(^|\/)\.[^/]+\/(?=skills\/)/, '$1');
      const key = JSON.stringify([canonical, textByPath.get(skill.path)]);
      if (mirrors.has(key)) return false;
      mirrors.add(key);
      return true;
    });
  }
  return { inputs, plugins: plugins.filter((p) => !p.standalone || p.skills.length), rules, enabled };
}
