#!/usr/bin/env node
/**
 * Stages a self-contained, zero-workspace-dependency unscoped `skilltome` npm package
 * under a temporary directory so `npm pack` / `npm publish` works cleanly without
 * publishing private `@skilltome/schema` or `@skilltome/inspector` packages.
 *
 * Usage:
 *   node packages/cli/scripts/stage-npm-package.mjs [--out /tmp/skilltome-npm]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliRoot = path.resolve(__dirname, '..');
const appRoot = path.resolve(cliRoot, '../..');

const outIdx = process.argv.indexOf('--out');
if (outIdx !== -1 && (!process.argv[outIdx + 1] || process.argv[outIdx + 1].startsWith('-'))) {
  throw new Error('Missing path argument for --out');
}
const outDir =
  outIdx !== -1
    ? path.resolve(process.argv[outIdx + 1])
    : path.join(appRoot, '.cache/npm-stage/skilltome');

const forbiddenDirs = new Set([
  path.parse(outDir).root,
  appRoot,
  cliRoot,
  process.cwd(),
]);
if (forbiddenDirs.has(outDir)) {
  throw new Error(`Refusing to wipe unsafe --out directory: ${outDir}`);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, 'src/vendor/schema'), { recursive: true });
fs.mkdirSync(path.join(outDir, 'src/vendor/inspector'), { recursive: true });

// Copy CLI source files and rewrite internal workspace imports to bundled vendor modules
for (const entry of fs.readdirSync(path.join(cliRoot, 'src'))) {
  if (!entry.endsWith('.js')) continue;
  let code = fs.readFileSync(path.join(cliRoot, 'src', entry), 'utf8');
  code = code.replaceAll("'@skilltome/schema'", "'./vendor/schema/index.js'");
  code = code.replaceAll("'@skilltome/inspector'", "'./vendor/inspector/index.js'");
  if (entry === 'catalog.js') {
    if (!code.includes('const ALLOW_MONOREPO_AUTO_CATALOG = true;')) {
      throw new Error('Expected ALLOW_MONOREPO_AUTO_CATALOG flag in catalog.js');
    }
    code = code.replace(
      'const ALLOW_MONOREPO_AUTO_CATALOG = true;',
      'const ALLOW_MONOREPO_AUTO_CATALOG = false;'
    );
  }
  const outPath = path.join(outDir, 'src', entry);
  fs.writeFileSync(outPath, code, 'utf8');
  if (entry === 'cli.js') fs.chmodSync(outPath, 0o755);
}

// Vendor only the minimal pure-JS modules used by the CLI
for (const f of ['harnesses.js', 'index.js', 'licenses.js', 'mcp-server.js', 'search.js', 'starter-kits.js', 'validator.js']) {
  fs.copyFileSync(
    path.join(appRoot, 'packages/schema/src', f),
    path.join(outDir, 'src/vendor/schema', f)
  );
}
fs.copyFileSync(
  path.join(appRoot, 'packages/inspector/src/materialize.js'),
  path.join(outDir, 'src/vendor/inspector/index.js')
);

const rootPkg = JSON.parse(fs.readFileSync(path.join(cliRoot, 'package.json'), 'utf8'));
const stagedPkg = {
  name: 'skilltome',
  version: rootPkg.version,
  type: 'module',
  description: rootPkg.description,
  license: 'MIT',
  bin: {
    skilltome: './src/cli.js',
  },
  main: 'src/index.js',
  exports: {
    '.': './src/index.js',
  },
  files: ['src/', 'README.md', 'LICENSE'],
  repository: {
    type: 'git',
    url: 'https://github.com/sidart10/skilltome.git',
    directory: 'packages/cli',
  },
  engines: {
    node: '>=20.0.0',
  },
};
fs.writeFileSync(path.join(outDir, 'package.json'), JSON.stringify(stagedPkg, null, 2) + '\n', 'utf8');
const licenseSrc = path.join(appRoot, 'LICENSE');
if (fs.existsSync(licenseSrc)) {
  fs.copyFileSync(licenseSrc, path.join(outDir, 'LICENSE'));
} else {
  fs.writeFileSync(path.join(outDir, 'LICENSE'), 'MIT License\n\nCopyright (c) 2026 Sid Dani\n', 'utf8');
}
fs.writeFileSync(
  path.join(outDir, 'README.md'),
  `# skilltome\n\nMulti-agent CLI package manager for [Skilltome](https://skilltome.xyz) — install verified skills, plugins, MCP servers, agents, experimental agent teams, and routines across Claude Code, Antigravity, Codex, Cursor, VS Code / Copilot, OpenCode, Gemini CLI, and Grok Build CLI.\n\n\`\`\`bash\nnpx skilltome search design\nnpx skilltome add studio-designer --agent claude\nnpx skilltome sync --kit <slug|me>\nnpx skilltome doctor\n\`\`\`\n`,
  'utf8'
);

console.log(`Staged standalone npm package "skilltome@${stagedPkg.version}" at ${outDir}`);
