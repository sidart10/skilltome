#!/usr/bin/env node
/**
 * Pre-tool guard for the hard rules in AGENTS.md. It reads one hook payload on stdin and
 * decides whether the shell command in it may run.
 *
 *   Claude Code, Grok   .claude/settings.json                 exit 2 + one line on stderr
 *   Codex               .codex/hooks.json                     exit 2 + one line on stderr
 *   Antigravity         .agents/hooks.json                    exit 0 + {"decision":"deny"} or {}
 *   Pi                  .pi/extensions/guard-hard-rules.ts    imports evaluateCommand
 *
 * It matches what a command runs, not what it mentions: the command is split the way a shell
 * splits it, and rules look at argv. It is a guardrail, not a sandbox. It does not open scripts
 * the command runs (`bash x.sh`, `python x.py`, `node -e`), nor see browser clicks or MCP tools.
 *
 * Check the wiring in any harness with `true guard-canary`, never with a real publish or deploy.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REASONS = {
  'guard-canary': 'Skilltome hard-rule guard is active; nothing ran.',
  'npm-publish':
    'agents never publish or unpublish packages; the maintainer runs that directly. `npm pack --dry-run` and `npm run stage:npm -w @skilltome/cli` are allowed.',
  'cloudflare-write':
    'agents never deploy to Cloudflare or change live Worker, Pages, secret, R2 or KV state; the maintainer runs that directly. Local work (`wrangler dev`, `--local`) is allowed.',
  'release-dispatch': 'agents never dispatch release.yml or call a workflow dispatch API; the maintainer starts releases directly.',
  'd1-remote': 'agents never change live D1 databases; the maintainer runs that directly. Use `--local` for local D1.',
  'npx-wrangler':
    'do not fetch wrangler through a package runner. Use the installed `wrangler` binary on PATH (`/opt/homebrew/bin/wrangler` on Homebrew).',
  'commit-signing': 'Git commit and tag signing must stay on. If signing fails, stop and tell the maintainer.',
  'forbidden-file': 'this repository is public, so local configs, secrets and generated bundles are never committed.',
  'private-path': 'this repository is public, so personal home-folder paths are never committed. Use a relative path or a placeholder.',
  'guard-inspect': 'the guard could not check this command, so it did not run.',
};

/** Thrown at the first rule a command breaks; evaluateCommand turns it into a result. */
class Objection extends Error {
  constructor(rule, detail = '') {
    super(oneLine(`Blocked (${rule}): ${detail ? `${detail}: ` : ''}${REASONS[rule]}`));
    this.rule = rule;
  }
}

function oneLine(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

// ---------- shell scanning ----------

const MAX_DEPTH = 10;
const MAX_SUBSHELLS = 100;
const UNRESOLVED = '$(…)';
const KNOWN_ENV = ['HOME', 'PWD', 'TMPDIR', 'CLAUDE_PROJECT_DIR'];

function cloneState(state) {
  return { ...state, vars: new Map(state.vars), env: new Map(state.env) };
}

function lookup(state, name) {
  if (state.vars.has(name)) return state.vars.get(name);
  if (name === 'PWD') return state.cwd;
  return KNOWN_ENV.includes(name) ? process.env[name] : undefined;
}

/** Splits shell text into simple commands and hands each one to runSegment in the order it runs. */
class Scanner {
  constructor(src, depth) {
    if (depth > MAX_DEPTH) throw new Objection('guard-inspect', 'too many nested shells');
    this.src = src;
    this.pos = 0;
    this.depth = depth;
    this.subshells = 0;
  }

  /** Parses commands up to `until` (")" for a subshell) and returns the last command's words. */
  parse(until, state) {
    this.subshells += 1;
    if (this.subshells > MAX_SUBSHELLS) throw new Objection('guard-inspect', 'too many nested shells');
    try {
      return this.parseList(until, state);
    } finally {
      this.subshells -= 1;
    }
  }

  parseList(until, state) {
    const { src } = this;
    let seg = { tokens: [], from: null, to: null };
    let word = null;
    let quoted = false;
    let redirect = null;
    let heredocs = [];
    let caseDepth = 0;
    let last = [];

    const add = (text) => {
      word = (word ?? '') + text;
    };
    const endWord = () => {
      if (word === null) return;
      if (redirect?.heredoc) heredocs.push({ ...redirect, delimiter: word, quoted, seg });
      else if (redirect?.hereString) seg.hereString = word;
      else if (!redirect) seg.tokens.push(word);
      redirect = null;
      word = null;
      quoted = false;
    };
    const caseDelta = () => {
      const lead = stripReserved(seg.tokens)[0];
      return lead === 'case' ? 1 : lead === 'esac' ? -1 : 0;
    };
    const endSegment = (piped = false) => {
      endWord();
      redirect = null;
      caseDepth += caseDelta();
      const done = seg;
      seg = { tokens: [], from: piped ? done : null, to: null };
      if (piped) done.to = seg;
      if (done.tokens.length) {
        last = done.tokens;
        runSegment(done, state, this.depth);
      }
    };

    while (this.pos < src.length) {
      const c = src[this.pos];
      const next = src[this.pos + 1];
      if (c === '\\') {
        if (next !== '\n' && next !== undefined) {
          add(next);
          quoted = true;
        }
        this.pos += 2;
      } else if (c === "'") {
        const end = src.indexOf("'", this.pos + 1);
        const stop = end < 0 ? src.length : end;
        add(src.slice(this.pos + 1, stop));
        quoted = true;
        this.pos = stop + 1;
      } else if (c === '"') {
        this.pos += 1;
        add(this.readText('"', state));
        quoted = true;
      } else if (c === '$' && next === "'") {
        add(this.readAnsiC());
        quoted = true;
      } else if (c === '$' && next === '"') {
        this.pos += 1;
      } else if (c === '$' || c === '`') {
        const { text, split } = this.readExpansion(state);
        const parts = split ? text.split(/\s+/) : [text];
        parts.forEach((part, i) => {
          if (i) endWord();
          if (part || !split) add(part);
        });
      } else if (c === '\n') {
        endSegment();
        this.pos += 1;
        const open = heredocs;
        heredocs = [];
        for (const doc of open) this.readHeredoc(doc, until, state);
      } else if (/\s/.test(c)) {
        endWord();
        this.pos += 1;
      } else if (c === '#' && word === null) {
        const end = src.indexOf('\n', this.pos);
        this.pos = end < 0 ? src.length : end;
      } else if (c === ';') {
        endSegment();
        this.pos += 1;
      } else if (c === '&' && next === '>') {
        endWord();
        redirect = {};
        this.pos += src[this.pos + 2] === '>' ? 3 : 2;
      } else if (c === '&' || c === '|') {
        endSegment(c === '|' && next !== '|');
        this.pos += next === c || (c === '|' && next === '&') ? 2 : 1;
      } else if (c === '(') {
        endSegment();
        const arithmetic = this.arithmeticEnd(this.pos);
        if (arithmetic) {
          this.scanText(src.slice(this.pos + 2, arithmetic - 2), state);
          this.pos = arithmetic;
        } else {
          this.pos += 1;
          this.parse(')', cloneState(state));
        }
      } else if (c === ')') {
        endWord();
        const inCase = caseDepth + caseDelta() > 0;
        endSegment();
        this.pos += 1;
        if (until === ')' && !inCase) return last;
      } else if (c === '<' || c === '>') {
        if (word !== null && !quoted && /^(\d+|\{\w+\})$/.test(word)) word = null;
        endWord();
        const op = /^(<<<|<<-|<<|<>|<&|<\(|>>|>&|>\||>\(|<|>)/.exec(src.slice(this.pos, this.pos + 3))[0];
        this.pos += op.length;
        if (op === '<(' || op === '>(') {
          this.parse(')', cloneState(state));
          add('/dev/fd/63');
        } else {
          redirect = { heredoc: op === '<<' || op === '<<-', stripTabs: op === '<<-', hereString: op === '<<<' };
        }
      } else {
        add(c);
        this.pos += 1;
      }
    }
    endSegment();
    return last;
  }

  /** Reads quoted text (to `terminator`, or to the end), running any substitution inside it. */
  readText(terminator, state) {
    const { src } = this;
    let out = '';
    while (this.pos < src.length) {
      const c = src[this.pos];
      if (c === terminator) {
        this.pos += 1;
        return out;
      }
      if (c === '\\') {
        const next = src[this.pos + 1] ?? '';
        if (next !== '\n') out += '$`"\\'.includes(next) ? next : c + next;
        this.pos += 2;
      } else if (c === '$' || c === '`') {
        out += this.readExpansion(state).text;
      } else {
        out += c;
        this.pos += 1;
      }
    }
    return out;
  }

  scanText(text, state) {
    new Scanner(text, this.depth + 1).readText(null, state);
  }

  /** End index of an arithmetic `((…))` that opens at `start`, or 0 when it is a nested subshell. */
  arithmeticEnd(start) {
    if (this.src[start + 1] !== '(') return 0;
    let level = 0;
    for (let i = start; i < this.src.length; i += 1) {
      if (this.src[i] === '(') level += 1;
      else if (this.src[i] === ')') {
        level -= 1;
        if (level === 1) return this.src[i + 1] === ')' ? i + 2 : 0;
      }
    }
    return 0;
  }

  readExpansion(state) {
    const { src } = this;
    if (src[this.pos] === '`') {
      let inner = '';
      this.pos += 1;
      while (this.pos < src.length && src[this.pos] !== '`') {
        if (src[this.pos] === '\\' && '`\\$'.includes(src[this.pos + 1] ?? ' ')) this.pos += 1;
        inner += src[this.pos] ?? '';
        this.pos += 1;
      }
      this.pos += 1;
      const sub = cloneState(state);
      return { text: substitutionValue(new Scanner(inner, this.depth + 1).parse(null, sub), sub) };
    }
    const next = src[this.pos + 1];
    if (next === '(') {
      const arithmetic = this.arithmeticEnd(this.pos + 1);
      if (arithmetic) {
        this.scanText(src.slice(this.pos + 3, arithmetic - 2), state);
        this.pos = arithmetic;
        return { text: UNRESOLVED };
      }
      this.pos += 2;
      const sub = cloneState(state);
      return { text: substitutionValue(this.parse(')', sub), sub) };
    }
    if (next === '{') {
      let level = 0;
      let end = this.pos + 1;
      for (; end < src.length; end += 1) {
        if (src[end] === '{') level += 1;
        else if (src[end] === '}' && --level === 0) break;
      }
      const inner = src.slice(this.pos + 2, end);
      this.pos = end + 1;
      const value = lookup(state, inner);
      if (value !== undefined) return { text: value, split: true };
      this.scanText(inner, state);
      return { text: `\${${/^\w*/.exec(inner)[0]}}` };
    }
    const name = /^[A-Za-z_]\w*/.exec(src.slice(this.pos + 1, this.pos + 129))?.[0];
    if (!name) {
      this.pos += 1;
      return { text: '$' };
    }
    this.pos += 1 + name.length;
    const value = lookup(state, name);
    return value === undefined ? { text: `$${name}` } : { text: value, split: true };
  }

  readAnsiC() {
    const { src } = this;
    const simple = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v' };
    let out = '';
    this.pos += 2;
    while (this.pos < src.length && src[this.pos] !== "'") {
      if (src[this.pos] !== '\\') {
        out += src[this.pos];
        this.pos += 1;
        continue;
      }
      const code = /^\\(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|([0-7]{1,3}))/.exec(src.slice(this.pos, this.pos + 6));
      if (code) {
        out += String.fromCharCode(code[3] ? parseInt(code[3], 8) : parseInt(code[1] ?? code[2], 16));
        this.pos += code[0].length;
      } else {
        const next = src[this.pos + 1] ?? '';
        out += simple[next] ?? next;
        this.pos += 2;
      }
    }
    this.pos += 1;
    return out;
  }

  /** Reads a heredoc body. It is text, unless a shell reads it or it holds live substitutions. */
  readHeredoc(doc, until, state) {
    const { src } = this;
    const lines = [];
    while (this.pos < src.length) {
      const eol = src.indexOf('\n', this.pos);
      const end = eol < 0 ? src.length : eol;
      const raw = src.slice(this.pos, end);
      const line = doc.stripTabs ? raw.replace(/^\t+/, '') : raw;
      if (line === doc.delimiter) {
        this.pos = end;
        break;
      }
      if (until === ')' && line.startsWith(`${doc.delimiter})`)) {
        this.pos += raw.length - line.length + doc.delimiter.length;
        break;
      }
      lines.push(line);
      this.pos = end + 1;
    }
    const body = lines.join('\n');
    if (doc.seg.shellStdin || doc.seg.to?.shellStdin) runShell(body, state, this.depth + 1);
    else if (!doc.quoted) this.scanText(body, state);
  }
}

/** The text a substitution stands for, when it is one of the few forms that can be known. */
function substitutionValue(tokens, state) {
  const [name, flag] = tokens;
  if (name === 'pwd') return state.cwd;
  if (name === 'which' || (name === 'command' && flag === '-v') || (name === 'type' && /^-[pP]$/.test(flag ?? ''))) {
    return tokens.at(-1);
  }
  return UNRESOLVED;
}

function runShell(text, state, depth) {
  new Scanner(text, depth).parse(null, state);
}

// ---------- commands ----------

const RESERVED = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}', 'fi', 'done', 'coproc']);
const ASSIGNMENT = /^([A-Za-z_]\w*)(?:\[[^\]]*\])?\+?=([\s\S]*)$/;
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'ash']);
const DECLARE = new Set(['export', 'declare', 'typeset', 'readonly', 'local']);

/** Commands that run another command, with the flags of theirs that take a separate value. */
const WRAPPERS = {
  env: ['-u', '--unset', '-P'],
  command: [],
  builtin: [],
  exec: ['-a'],
  nohup: [],
  time: ['-f', '--format', '-o', '--output'],
  sudo: ['-u', '--user', '-g', '--group', '-h', '--host', '-p', '--prompt', '-C', '-D', '--chdir', '-R', '-T', '-U', '-r', '-t'],
  doas: ['-u', '-C'],
  nice: ['-n', '--adjustment'],
  timeout: ['-s', '--signal', '-k', '--kill-after'],
  gtimeout: ['-s', '--signal', '-k', '--kill-after'],
  stdbuf: ['-i', '-o', '-e', '--input', '--output', '--error'],
  caffeinate: ['-t', '-w'],
  setsid: [],
  noglob: [],
  nocorrect: [],
  xargs: ['-I', '-n', '-P', '-L', '-d', '-s', '-E', '-a', '-J', '-R', '-S', '--max-args', '--max-procs', '--max-lines', '--delimiter', '--arg-file', '--max-chars'],
};

function stripReserved(tokens) {
  let i = 0;
  while (i < tokens.length) {
    if (tokens[i] === 'function') i += 2;
    else if (RESERVED.has(tokens[i])) i += 1;
    else break;
  }
  return tokens.slice(i);
}

function commandName(token) {
  return path.basename(token).replace(/\.(cmd|exe|ps1)$/i, '').toLowerCase();
}

function isUnresolved(token) {
  return /[$`]/.test(token);
}

/** Moves leading KEY=VAL words from argv into env. */
function takeAssignments(argv, env) {
  let i = 0;
  for (let m; i < argv.length && (m = ASSIGNMENT.exec(argv[i])); i += 1) env.set(m[1], m[2]);
  return argv.slice(i);
}

function runSegment(seg, state, depth) {
  const env = new Map();
  let argv = takeAssignments(stripReserved(seg.tokens), env);
  if (!argv.length) {
    for (const [name, value] of env) {
      state.vars.set(name, value);
      if (state.env.has(name)) state.env.set(name, value);
    }
    checkSigningEnv(state.env);
    return;
  }
  // An unset `$SUDO` in front disappears in the shell, so look at what follows it too.
  while (argv.length > 1 && /^\$\{?\w+\}?$/.test(argv[0])) argv = argv.slice(1);
  runArgv(argv, { env: new Map([...state.env, ...env]), seg, state, depth });
}

function runArgv(input, ctx) {
  let argv = input;
  const { state, depth } = ctx;
  for (;;) {
    argv = takeAssignments(argv, ctx.env);
    checkSigningEnv(ctx.env);
    if (!argv.length) return;
    const name = commandName(argv[0]);
    if (!Object.hasOwn(WRAPPERS, name)) break;
    let i = 1;
    for (; argv[i]?.startsWith('-') && argv[i].length > 1; i += 1) {
      const flag = argv[i];
      if (flag === '--') {
        i += 1;
        break;
      }
      if (name === 'command' && /^-p?[vV]/.test(flag)) return;
      if (name === 'env') {
        const split = /^(?:-S|--split-string=?)([\s\S]*)$/.exec(flag);
        if (split) {
          const text = split[1] || argv[(i += 1)] || '';
          runShell([text, ...argv.slice(i + 1)].join(' '), cloneState({ ...state, env: ctx.env }), depth + 1);
          return;
        }
        const chdir = /^(?:-C|--chdir=?)([\s\S]*)$/.exec(flag);
        if (chdir) {
          ctx.state = { ...ctx.state, cwd: resolveDir(ctx.state.cwd, chdir[1] || argv[(i += 1)] || '.') };
          continue;
        }
      }
      if (WRAPPERS[name].includes(flag)) i += 1;
    }
    if (name === 'timeout' || name === 'gtimeout') i += 1;
    argv = argv.slice(i);
  }

  const name = commandName(argv[0]);
  const args = argv.slice(1);
  if (SHELLS.has(name)) return runNestedShell(args, ctx);
  if (DECLARE.has(name)) {
    for (const arg of args) {
      const m = ASSIGNMENT.exec(arg);
      if (m) state.vars.set(m[1], m[2]);
      const key = m?.[1] ?? arg;
      if (state.vars.has(key) && (name === 'export' || args[0].startsWith('-x'))) state.env.set(key, state.vars.get(key));
    }
    return checkSigningEnv(state.env);
  }
  switch (name) {
    case 'true':
      if (args[0] === 'guard-canary') throw new Objection('guard-canary');
      return;
    case 'cd':
    case 'pushd': {
      const target = args.find((a) => !/^-./.test(a) && a !== '--') ?? (name === 'cd' ? os.homedir() : '.');
      if (target !== '-') state.cwd = resolveDir(state.cwd, target);
      return;
    }
    case 'eval':
      return runShell(args.join(' '), state, depth + 1);
    case 'trap':
      if (args.length > 1) runShell(args.find((a) => !a.startsWith('-')) ?? '', cloneState(state), depth + 1);
      return;
    case 'find':
      args.forEach((arg, i) => {
        if (/^-(exec|execdir|ok|okdir)$/.test(arg)) runArgv(args.slice(i + 1), { ...ctx, env: new Map(ctx.env) });
      });
      return;
    case 'op': {
      const split = args.indexOf('--');
      if (args.includes('run') && split >= 0) runArgv(args.slice(split + 1), ctx);
      return;
    }
    case 'node': {
      const script = args.findIndex((a) => !a.startsWith('-'));
      const tool = { 'wrangler.js': 'wrangler', 'npm-cli.js': 'npm', 'npx-cli.js': 'npx' }[path.basename(args[script] ?? '')];
      if (tool) runArgv([tool, ...args.slice(script + 1)], ctx);
      return;
    }
    case 'npm':
    case 'pnpm':
    case 'yarn':
    case 'bun':
      return checkPackageManager(name, args, ctx);
    case 'npx':
    case 'bunx':
    case 'pnpx':
      return checkPackageRunner(args, ctx);
    case 'wrangler':
      return checkWrangler(args);
    case 'gh':
      return checkGh(args);
    case 'git':
      return checkGit(args, ctx);
    default:
  }
}

function resolveDir(cwd, target) {
  if (isUnresolved(target)) return cwd; // best guess: `cd "$(git rev-parse --show-toplevel)"` stays in this repo
  return path.resolve(cwd, target.replace(/^~(?=\/|$)/, os.homedir()));
}

/** `sh -c "…"`, and a shell that reads its script from a pipe, a here-string or a heredoc. */
function runNestedShell(args, ctx) {
  const { seg, state, depth } = ctx;
  const inner = cloneState({ ...state, env: ctx.env });
  let inline = false;
  let i = 0;
  for (; /^[-+]./.test(args[i] ?? ''); i += 1) {
    const flag = args[i];
    if (flag === '--') {
      i += 1;
      break;
    }
    if (/^--(rcfile|init-file)$/.test(flag)) i += 1;
    else if (!flag.startsWith('--')) {
      if (flag[0] === '-' && flag.includes('c')) inline = true;
      if (/[oO]$/.test(flag)) i += 1;
    } else if (flag === '--command') inline = true;
  }
  if (inline) return runShell(args[i] ?? '', inner, depth + 1);
  if (args[i] !== undefined && args[i] !== '-' && args[i] !== '/dev/stdin') return;
  seg.shellStdin = true; // a heredoc body is read after this command, and checks this
  if (seg.hereString !== undefined) runShell(seg.hereString, inner, depth + 1);
  const [writer, ...text] = stripReserved(seg.from?.tokens ?? []);
  if (writer === 'echo' || writer === 'printf') {
    const script = text.filter((t, n) => n || !/^-[neE]+$/.test(t)).join(' ').replace(/\\n/g, '\n');
    runShell(script, inner, depth + 1);
  }
}

// ---------- argument helpers ----------

/**
 * Words that are not flags. A word after a flag we do not know is marked `maybe`: it can be that
 * flag's value or the next subcommand, and matchPath accepts either reading.
 */
function positionals(args, valueFlags, boolFlags = []) {
  const out = [];
  let maybe = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') {
      for (let j = i + 1; j < args.length; j += 1) out.push({ word: args[j], index: j, maybe: false });
      break;
    }
    if (/^-./.test(arg)) {
      maybe = false;
      if (valueFlags.includes(arg)) i += 1;
      else maybe = !arg.includes('=') && !boolFlags.includes(arg) && !arg.startsWith('--no-');
      continue;
    }
    out.push({ word: arg, index: i, maybe });
    maybe = false;
  }
  return out;
}

/** Matches a subcommand path from the start; returns the position after it, or 0. */
function matchPath(words, ...steps) {
  let i = 0;
  for (const step of steps) {
    const hit = (w) => (step instanceof RegExp ? step.test(w.word) : [step].flat().includes(w.word.toLowerCase()));
    while (words[i]?.maybe && !hit(words[i])) i += 1;
    if (!words[i] || !hit(words[i])) return 0;
    i += 1;
  }
  return i;
}

/** A yargs-style boolean: --x, --x=true, --no-x, --x=false, --x false. */
function boolFlag(args, name) {
  let value;
  args.forEach((arg, i) => {
    if (arg === `--no-${name}`) value = false;
    else if (arg === `--${name}`) value = args[i + 1] !== 'false';
    else if (arg.startsWith(`--${name}=`)) value = arg.slice(name.length + 3) !== 'false';
  });
  return value;
}

// ---------- rules 1 and 4: package managers and runners ----------

const PM_VALUE_FLAGS = [
  '-w', '--workspace', '--prefix', '-C', '--cwd', '--dir', '--filter', '-F', '--registry', '--tag', '--otp', '--access',
  '--userconfig', '--globalconfig', '--cache', '--loglevel', '--reporter', '--scope', '--config', '-c',
];
const PM_BOOL_FLAGS = [
  '-s', '--silent', '-q', '--quiet', '-d', '-dd', '-ddd', '--verbose', '-g', '--global', '-y', '--yes', '--json', '-ws', '--workspaces',
  '--include-workspace-root', '-iwr', '--if-present', '--dry-run', '--ignore-scripts', '--offline', '--prefer-offline', '-r', '--recursive',
  '--force', '-f', '--provenance', '-W', '--ignore-workspace-root-check', '--bun', '--parallel', '--stream', '--foreground-scripts',
];
const PUBLISH = /^(un)?publish$/i;

function checkPackageManager(name, args, ctx) {
  const words = positionals(args, PM_VALUE_FLAGS, PM_BOOL_FLAGS);
  // npm also accepts an unambiguous prefix such as `npm publ`.
  const publish = name === 'npm' ? /^(un)?pub(l(i(sh?)?)?)?$/i : PUBLISH;
  if (
    matchPath(words, publish) ||
    matchPath(words, 'npm', PUBLISH) ||
    matchPath(words, 'workspace', /./, PUBLISH) ||
    matchPath(words, 'workspace', /./, 'npm', PUBLISH) ||
    matchPath(words, 'workspaces', 'foreach', 'npm', PUBLISH)
  ) {
    throw new Objection('npm-publish');
  }
  const after = (...steps) => {
    const end = matchPath(words, ...steps);
    return end ? args.slice(words[end - 1].index + 1) : null;
  };
  const runner = { npm: ['exec', 'x'], pnpm: ['dlx'], yarn: ['dlx'], bun: ['x'] }[name];
  const fetched = after(runner);
  if (fetched) return checkPackageRunner(fetched, ctx);
  if (name === 'npm') return;
  const direct = after(['exec', 'run']) ?? (matchPath(words, 'wrangler') ? ['wrangler', ...after('wrangler')] : null);
  const start = direct?.findIndex((a) => !a.startsWith('-')) ?? -1;
  if (start >= 0) runArgv(direct.slice(start), ctx);
}

function packageName(spec) {
  const at = spec.lastIndexOf('@');
  return (at > 0 ? spec.slice(0, at) : spec).toLowerCase();
}

function isWranglerPackage(spec) {
  return ['wrangler', '@cloudflare/wrangler'].includes(packageName(spec));
}

function checkPackageRunner(args, ctx) {
  const valueFlags = ['-p', '--package', '-c', '--call', '-w', '--workspace', '--prefix', '--registry', '--cache', '--userconfig', '--loglevel'];
  const words = positionals(args, valueFlags, [...PM_BOOL_FLAGS, '-q']);
  const certain = words.findIndex((w) => !w.maybe);
  const candidates = words.slice(0, certain < 0 ? words.length : certain + 1);
  const options = args.slice(0, candidates.at(-1)?.index ?? args.length);

  options.forEach((arg, i) => {
    const pkg = /^(?:-p|--package)$/.test(arg) ? options[i + 1] : /^(?:--package=|-p=?)(.+)$/.exec(arg)?.[1];
    if (pkg && isWranglerPackage(pkg)) throw new Objection('npx-wrangler');
    const call = /^(?:-c|--call)$/.test(arg) ? options[i + 1] : /^--call=([\s\S]+)$/.exec(arg)?.[1];
    if (!call) return;
    if (/(^|[\s;&|(])wrangler(@\S*)?(?=$|[\s;&|)])/.test(call)) throw new Objection('npx-wrangler');
    runShell(call, cloneState(ctx.state), ctx.depth + 1);
  });
  if (candidates.some((w) => isWranglerPackage(w.word))) throw new Objection('npx-wrangler');
  for (const { word, index } of candidates) runArgv([packageName(word), ...args.slice(index + 1)], { ...ctx, env: new Map(ctx.env) });
}

// ---------- rules 2 and 3: Cloudflare and releases ----------

const WRANGLER_VALUE_FLAGS = ['-c', '--config', '--cwd', '-e', '--env', '--env-file', '--profile', '--name'];
const SECRET_WRITES = ['put', 'delete', 'bulk'];
const WRANGLER_LIVE = [
  [['deploy', 'publish', 'rollback', 'delete']],
  ['triggers', 'deploy'],
  ['pages', ['deploy', 'publish']],
  ['pages', 'secret', SECRET_WRITES],
  ['pages', ['project', 'deployment'], ['create', 'delete']],
  ['versions', ['deploy', 'upload']],
  ['versions', 'secret', SECRET_WRITES],
  ['secret', SECRET_WRITES],
  ['r2', 'bucket', ['create', 'delete', 'update', 'cors', 'lifecycle', 'lock', 'sippy']],
];

function checkWrangler(input) {
  // Older syntax joins the first two words: `wrangler kv:key put`.
  const args = input.flatMap((a) => (/^(kv|pages|r2|d1|secret):[a-z]/.test(a) ? a.split(':') : [a]));
  const words = positionals(args, WRANGLER_VALUE_FLAGS, ['--remote', '--local', '--preview', '-y', '--yes', '-h', '--help']);
  const remote = boolFlag(args, 'remote') === true;
  const preview = boolFlag(args, 'preview') === true;
  const local = boolFlag(args, 'local') === true;
  const is = (...steps) => matchPath(words, ...steps) > 0;

  if (WRANGLER_LIVE.some((steps) => is(...steps))) throw new Objection('cloudflare-write');
  if (is('dev') && remote) throw new Objection('cloudflare-write');
  if (is('r2', 'object', ['put', 'delete']) && (remote || !local)) throw new Objection('cloudflare-write');
  const kvWrite = is('kv', ['key', 'bulk'], ['put', 'delete']) || is('kv', 'namespace', ['create', 'delete']);
  if (kvWrite && (remote || preview || !local)) throw new Objection('cloudflare-write');

  const d1Change = is('d1', 'execute') || is('d1', 'migrations', 'apply');
  if (d1Change && (remote || preview)) throw new Objection('d1-remote');
  if (is('d1', ['create', 'delete']) || is('d1', 'time-travel', 'restore')) throw new Objection('d1-remote');
}

function checkGh(args) {
  const words = positionals(args, ['-R', '--repo', '--hostname', '-r', '--ref', '-f', '--raw-field', '-F', '--field', '-H', '--header', '-X', '--method', '-q', '--jq', '-t', '--template', '--input', '--cache', '-p', '--preview'], ['--json', '-i', '--include', '--paginate', '--silent', '--slurp', '--verbose']);
  const run = matchPath(words, 'workflow', 'run');
  if (run) {
    const targets = words.slice(run).map((w) => path.basename(w.word.trim()).toLowerCase());
    if (targets.some((t) => /^release(\.ya?ml)?$/.test(t)) || words.slice(run).some((w) => /^skilltome release/i.test(w.word.trim()))) {
      throw new Objection('release-dispatch');
    }
  }
  if (matchPath(words, 'api') && args.some((a) => /\/?actions\/workflows\/.+\/dispatches/i.test(a))) {
    throw new Objection('release-dispatch');
  }
}

// ---------- rule 5: Git signing ----------

function isSigningKey(key) {
  return /^(commit|tag)\.gpgsign$/i.test(key.trim());
}

/** Git reads false, no, off, an empty value and any zero as false. */
function isFalse(value) {
  return /^(false|no|off|[-+]?0+(x0+)?[kmg]?|)$/i.test(value.trim());
}

function checkSigningEnv(env) {
  for (const [name, value] of env) {
    const n = /^GIT_CONFIG_KEY_(\d+)$/.exec(name)?.[1];
    if (n !== undefined && isSigningKey(value)) {
      const setting = env.get(`GIT_CONFIG_VALUE_${n}`);
      if (setting === undefined || isUnresolved(setting) || isFalse(setting)) throw new Objection('commit-signing');
    }
    if (name === 'GIT_CONFIG_PARAMETERS') {
      for (const m of value.matchAll(/(?:commit|tag)\.gpgsign'?=?'?([^'\s]*)/gi)) {
        if (m[0].includes('=') && isFalse(m[1])) throw new Objection('commit-signing');
      }
    }
  }
}

function checkGitConfig(args) {
  const flags = args.filter((a) => a.startsWith('-'));
  const words = positionals(args, ['-f', '--file', '--blob', '-t', '--type', '--default', '--comment', '--value', '--url'], flags).map((w) => w.word);
  const verb = ['set', 'unset', 'get', 'list', 'remove-section', 'rename-section', 'edit'].includes(words[0]) ? words.shift() : null;
  const [key = '', value] = words;
  if (verb === 'get' || verb === 'list' || flags.some((f) => /^(-l|--list|--get.*)$/.test(f))) return;
  const dropsSection = /^re(move|name)-section$/.test(verb ?? '') || flags.some((f) => /^--re(move|name)-section$/.test(f));
  if (dropsSection && /^(commit|tag)$/i.test(key)) throw new Objection('commit-signing');
  if (!isSigningKey(key)) return;
  const unsets = verb === 'unset' || flags.some((f) => /^--unset(-all)?$/.test(f));
  if (unsets || (value !== undefined && isFalse(value))) throw new Objection('commit-signing');
}

// ---------- git commands ----------

const GIT_READ_ONLY = new Set(['log', 'grep', 'show', 'diff', 'blame', 'help', 'shortlog', 'status', 'rev-parse', 'rev-list', 'ls-files', 'describe']);
const GIT_COMMON = new Set([
  ...GIT_READ_ONLY, 'add', 'stage', 'am', 'apply', 'archive', 'bisect', 'branch', 'cat-file', 'check-ignore', 'checkout', 'cherry-pick', 'clean',
  'clone', 'commit', 'commit-tree', 'config', 'diff-tree', 'fetch', 'for-each-ref', 'gc', 'init', 'ls-remote', 'ls-tree', 'merge', 'merge-base',
  'mv', 'pull', 'push', 'rebase', 'reflog', 'remote', 'reset', 'restore', 'revert', 'rm', 'stash', 'submodule', 'switch', 'symbolic-ref', 'tag',
  'update-index', 'update-ref', 'worktree', 'write-tree', 'hash-object',
]);
/** Short options that take a value, per subcommand. In a cluster (`-am`) the first one ends it. */
const GIT_SHORT_VALUES = {
  commit: 'mFCct', tag: 'mFu', merge: 'mFsX', 'commit-tree': 'mFp', 'cherry-pick': 'mX', revert: 'mX', rebase: 'xsX', pull: 'sX',
};
const GIT_LONG_VALUES = new Set([
  '--message', '--file', '--author', '--date', '--template', '--trailer', '--fixup', '--squash', '--cleanup', '--reuse-message',
  '--reedit-message', '--strategy', '--strategy-option', '--mainline', '--exec', '--onto', '--local-user', '--pathspec-from-file', '--chmod', '--cacheinfo',
]);

/** Splits a subcommand's arguments into long flags, short flags, option values and paths. */
function parseGitArgs(sub, args) {
  const out = { long: [], short: '', values: [], paths: [] };
  const shortValues = GIT_SHORT_VALUES[sub] ?? '';
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') {
      out.paths.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const [name] = arg.split('=', 1);
      out.long.push(name);
      if (name !== arg) out.values.push([name, arg.slice(name.length + 1)]);
      else if (GIT_LONG_VALUES.has(name)) out.values.push([name, args[(i += 1)] ?? '']);
    } else if (/^-./.test(arg)) {
      for (let j = 1; j < arg.length; j += 1) {
        const ch = arg[j];
        if (shortValues.includes(ch)) {
          out.values.push([`-${ch}`, arg.slice(j + 1) || (args[(i += 1)] ?? '')]);
          break;
        }
        out.short += ch;
        if (ch === 'S' || (ch === 'u' && sub === 'commit')) break; // the rest is an attached value
      }
    } else out.paths.push(arg);
  }
  return out;
}

function checkGit(args, ctx, aliasDepth = 0) {
  const where = [];
  const aliases = new Map();
  const config = (setting) => {
    const eq = setting.indexOf('=');
    if (eq < 0) return;
    const key = setting.slice(0, eq);
    const value = setting.slice(eq + 1);
    if (isSigningKey(key) && isFalse(value)) throw new Objection('commit-signing');
    if (/^alias\./i.test(key)) aliases.set(key.slice(6).toLowerCase(), value);
  };
  let i = 0;
  for (; args[i]?.startsWith('-'); i += 1) {
    const arg = args[i];
    const [name] = arg.split('=', 1);
    const value = () => (name === arg ? (args[(i += 1)] ?? '') : arg.slice(name.length + 1));
    if (arg === '-C') where.push('-C', args[(i += 1)] ?? '.');
    else if (arg === '-c') config(args[(i += 1)] ?? '');
    else if (/^-c./.test(arg)) config(arg.slice(2));
    else if (name === '--git-dir' || name === '--work-tree') where.push(`${name}=${value()}`);
    else if (name === '--config-env') {
      const [key, variable = ''] = value().split('=');
      const setting = ctx.env.get(variable) ?? process.env[variable];
      if (isSigningKey(key) && (setting === undefined || isFalse(setting))) throw new Objection('commit-signing');
    } else if (name === '--namespace' || name === '--super-prefix' || name === '--attr-source') value();
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (!sub) return;
  const repo = new Repo(where, ctx);

  if (!GIT_COMMON.has(sub) && aliasDepth < 5 && !isUnresolved(sub)) {
    const alias = aliases.get(sub.toLowerCase()) ?? repo.git(['config', '--get', `alias.${sub}`], { allowFailure: true })?.trim();
    if (alias?.startsWith('!')) return runShell([alias.slice(1), ...rest].join(' '), cloneState(ctx.state), ctx.depth + 1);
    if (alias) return checkGit([...args.slice(0, i), ...alias.split(/\s+/), ...rest], ctx, aliasDepth + 1);
  }

  if (sub === 'config') return checkGitConfig(rest);
  const opts = parseGitArgs(sub, rest);
  if (!GIT_READ_ONLY.has(sub)) {
    // Git accepts a unique prefix of a long option, so `--no-gpg` works too.
    const off = opts.long.some((f) => f.length > 5 && '--no-gpg-sign'.startsWith(f));
    if (off || (sub === 'tag' && opts.long.includes('--no-sign'))) throw new Objection('commit-signing');
  }
  if (sub === 'rebase') {
    for (const [name, value] of opts.values) if (name === '-x' || name === '--exec') runShell(value, cloneState(ctx.state), ctx.depth + 1);
  }
  if (sub === 'add' || sub === 'stage' || (sub === 'update-index' && opts.long.includes('--add'))) return checkAdd(repo, sub, opts, ctx.state);
  if (sub === 'commit') return checkCommit(repo, opts, ctx.state);
}

// ---------- rule 6: what a commit may contain ----------

/** True for a repo-relative path that must never be committed. */
export function isForbiddenPath(file) {
  const parts = path.posix.normalize(file.replaceAll('\\', '/')).toLowerCase().split('/').filter((p) => p && p !== '.');
  const name = parts.at(-1) ?? '';
  if (name === '.env' || (name.startsWith('.env.') && name !== '.env.example')) return true;
  if (name === '.dev.vars' || (name.startsWith('.dev.vars.') && name !== '.dev.vars.example')) return true;
  if (name.startsWith('.mcpregistry_')) return true;
  if (`/${parts.join('/')}/`.includes('/apps/web/public/bundles/')) return true;
  return parts.some((part, i) => {
    const inside = parts.slice(i + 1).join('/');
    if (part === '.cache' || part === '.antigravity') return true;
    if (part === '.claude') return inside === 'langfuse.json' || /^[^/]*\.local\.[^/]*$/.test(inside);
    // Folders that hold both kinds pass by themselves; the files in them are checked one by one.
    if (part === '.codex') return !(inside === '' || inside === 'hooks.json' || inside === 'rules' || /^rules\/[^/]+\.rules$/.test(inside));
    if (part === '.pi') return !(inside === '' || inside === 'extensions' || inside.startsWith('extensions/'));
    return false;
  });
}

const PLACEHOLDER_USERS = new Set(['example', 'username', 'user', 'your-username', 'yourname', 'runner', 'you', 'me', 'name', 'placeholder']);

/** True when text holds a home-folder path that names a person. */
export function hasPrivatePath(text) {
  for (const m of text.matchAll(/(?<![A-Za-z0-9._-])\/(?:Users|home)\/([A-Za-z0-9._-]+)\/|[A-Za-z]:\\+Users\\+([A-Za-z0-9._-]+)\\/g)) {
    const user = (m[1] ?? m[2]).toLowerCase();
    if (/[a-z0-9]/.test(user) && !PLACEHOLDER_USERS.has(user)) return true;
  }
  return false;
}

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const DIFF = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--find-renames', '--diff-filter=d'];

/** Read-only Git queries against the repository a `git` command would act on. */
class Repo {
  constructor(where, ctx) {
    this.cwd = ctx.state.cwd;
    this.deadline = ctx.state.deadline;
    this.where = [];
    for (let i = 0; i < where.length; i += 1) {
      const pair = where[i] === '-C' ? ['-C', where[(i += 1)].replace(/^~(?=\/|$)/, os.homedir())] : [where[i]];
      if (!pair.some(isUnresolved)) this.where.push(...pair);
    }
    this.env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) {
      const value = ctx.env.get(name);
      if (value !== undefined && !isUnresolved(value)) this.env[name] = value;
    }
  }

  git(args, { allowFailure = false } = {}) {
    if (!fs.existsSync(this.cwd)) return null;
    const run = spawnSync('git', ['-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', ...this.where, ...args], {
      cwd: this.cwd,
      env: this.env,
      encoding: 'utf8',
      timeout: Math.max(1, this.deadline - Date.now()),
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (run.error?.code === 'ENOENT') return null; // no git on PATH, so the command cannot run either
    if (run.error || run.signal) throw new Objection('guard-inspect', 'reading the Git repository failed');
    if (run.status === 0) return run.stdout;
    if (allowFailure) return null;
    throw new Objection('guard-inspect', 'reading the Git repository failed');
  }

  list(args) {
    return (this.git(args) ?? '').split('\0').filter(Boolean);
  }

  /** The work tree root, or null when there is no repository to commit to. */
  get top() {
    this.topDir ??= this.git(['rev-parse', '--show-toplevel'], { allowFailure: true })?.replace(/\n$/, '') ?? '';
    return this.topDir || null;
  }

  relative(arg) {
    const file = arg.replace(/^:(\/|\([^)]*\))/, '');
    if (path.isAbsolute(file) && this.top) {
      const dir = path.dirname(file);
      const real = fs.existsSync(dir) ? path.join(fs.realpathSync(dir), path.basename(file)) : file;
      return path.relative(fs.realpathSync(this.top), real);
    }
    if (file !== arg) return file;
    this.prefix ??= this.git(['rev-parse', '--show-prefix'], { allowFailure: true })?.replace(/\n$/, '') ?? '';
    return path.posix.join(this.prefix, file);
  }

  base(amend) {
    const rev = (name) => this.git(['rev-parse', '--verify', '--quiet', `${name}^{commit}`], { allowFailure: true })?.trim();
    return rev(amend ? 'HEAD^' : 'HEAD') || EMPTY_TREE;
  }

  /** Files a forced or plain `git add` of these paths would pick up. */
  addable(paths, force) {
    return [...this.untracked(paths, force), ...this.list([...DIFF, '--name-only', '-z', '--', ...paths])];
  }

  untracked(paths, force) {
    return this.list(['ls-files', '-z', '--full-name', '-o', ...(force ? [] : ['--exclude-standard']), '--', ...paths]);
  }
}

function forbidFiles(files) {
  const bad = files.find(isForbiddenPath);
  if (bad) throw new Objection('forbidden-file', bad);
}

function checkAdd(repo, sub, opts, state) {
  const has = (short, long) => opts.short.includes(short) || opts.long.includes(long);
  const force = sub === 'update-index' || has('f', '--force') || opts.long.includes('--forc');
  const all = has('A', '--all') || opts.long.includes('--no-ignore-removal');
  const update = has('u', '--update');
  const named = opts.paths.filter((p) => !/^:[!^]/.test(p) && !/^:\([^)]*exclude/.test(p));
  forbidFiles(named.map((p) => repo.relative(p)));
  if (!repo.top) return;
  // The shell may still expand these, so look at everything they could reach.
  const unclear = named.some((p) => isUnresolved(p) || /\{.*,.*\}/.test(p)) || opts.long.includes('--pathspec-from-file');
  const paths = unclear || !opts.paths.length ? (unclear || all || update ? [':/'] : []) : opts.paths;
  if (!paths.length) return;
  if (!update) forbidFiles(repo.addable(paths, force));
  state.adds.push({ repo, paths, force, update });
}

/** Added lines of a diff, checked for private paths. */
function scanDiff(repo, args) {
  forbidFiles(repo.list([...DIFF, '--name-only', '-z', ...args]));
  const diff = repo.git([...DIFF, '-U0', '--src-prefix=a/', '--dst-prefix=b/', ...args]) ?? '';
  let file = '';
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) inHunk = false;
    else if (line.startsWith('@@')) inHunk = true;
    else if (!inHunk && line.startsWith('+++ ')) file = line.slice(4).replace(/^"?b\//, '').replace(/["\t]+$/, '');
    else if (inHunk && line.startsWith('+') && hasPrivatePath(line)) throw new Objection('private-path', file);
  }
}

function checkCommit(repo, opts, state) {
  if (!repo.top) return;
  const has = (short, long) => opts.short.includes(short) || opts.long.includes(long);
  const base = repo.base(opts.long.includes('--amend'));
  const named = opts.paths.length > 0;
  const unclear = opts.long.includes('--pathspec-from-file') || opts.paths.some((p) => isUnresolved(p) || /\{.*,.*\}/.test(p));
  if (unclear || has('a', '--all') || has('p', '--patch') || opts.long.includes('--interactive')) scanDiff(repo, [base, '--']);
  else {
    // Naming files commits those files only, unless --include adds them to what is staged.
    if (!named || has('i', '--include')) scanDiff(repo, ['--cached', base, '--']);
    if (named) scanDiff(repo, [base, '--', ...opts.paths]);
  }
  // `git add x && git commit` arrives as one command, so x is not staged yet.
  for (const add of state.adds) {
    if (add.repo.top !== repo.top) continue;
    scanDiff(add.repo, [base, '--', ...add.paths]);
    if (add.update) continue;
    for (const file of add.repo.untracked(add.paths, add.force)) {
      if (hasPrivatePath(readForCommit(path.join(repo.top, file)))) throw new Objection('private-path', file);
    }
  }
}

/** What Git would store for an untracked path: file text, or a symlink's target. */
function readForCommit(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) return `${fs.readlinkSync(file)}/`;
  if (!stat?.isFile()) return '';
  const data = fs.readFileSync(file);
  return data.subarray(0, 8000).includes(0) ? '' : data.toString('utf8');
}

// ---------- public API ----------

/**
 * Checks one shell command. `cwd` is where it would run.
 * Returns `{ blocked: false }` or `{ blocked: true, rule, reason }`, with a one-line reason.
 */
export function evaluateCommand(command, { cwd = process.cwd() } = {}) {
  if (typeof command !== 'string') throw new TypeError('command must be a string');
  const state = { cwd, vars: new Map(), env: new Map(), adds: [], deadline: Date.now() + 10_000 };
  try {
    runShell(command, state, 0);
    return { blocked: false };
  } catch (error) {
    if (error instanceof Objection) return { blocked: true, rule: error.rule, reason: error.message };
    throw error;
  }
}

const SHELL_TOOLS = new Set(['bash', 'run_terminal_command', 'shell_command', 'exec_command', 'shell', 'execute_bash']);

/** Reads the harness, tool and command out of a hook payload. */
export function extractCommand(payload) {
  const object = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : undefined);
  const text = (value) => (typeof value === 'string' && value ? value : undefined);
  const base = text(payload?.cwd) ?? process.cwd();

  if (payload && typeof payload === 'object' && 'toolCall' in payload) {
    const call = object(payload.toolCall);
    const args = object(call?.args);
    const isShell = !call || typeof call.name !== 'string' || call.name === 'run_command';
    return { format: 'antigravity', isShell, command: text(args?.CommandLine), cwd: path.resolve(base, text(args?.Cwd) ?? '') };
  }

  // Grok documents camelCase names; Claude Code and Codex send snake_case.
  const name = payload?.tool_name ?? payload?.toolName;
  const input = object(payload?.tool_input ?? payload?.toolInput);
  return {
    format: 'standard',
    isShell: typeof name !== 'string' || !name || SHELL_TOOLS.has(name.toLowerCase()),
    command: text(input?.command ?? input?.cmd ?? payload?.command),
    cwd: path.resolve(base, text(input?.workdir ?? input?.cwd) ?? ''),
  };
}

/** Decides on a whole hook payload. A shell call whose command cannot be read is blocked. */
export function evaluateHookPayload(payload) {
  const { format, isShell, command, cwd } = extractCommand(payload);
  if (!isShell) return { format, blocked: false };
  if (command === undefined) {
    return { format, blocked: true, rule: 'guard-input', reason: 'Blocked (guard-input): the hook input has no command to check, so nothing ran.' };
  }
  return { format, ...evaluateCommand(command, { cwd }) };
}

// ---------- command line ----------

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const raw = await readStdin();
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    fs.writeSync(2, 'Blocked (guard-input): the hook input is not valid JSON, so the command could not be checked and did not run.\n');
    return 2;
  }
  const result = evaluateHookPayload(payload);
  if (result.format === 'antigravity') {
    // Never answer "allow": Antigravity reads it as approval and skips its own prompt.
    fs.writeSync(1, `${JSON.stringify(result.blocked ? { decision: 'deny', reason: result.reason } : {})}\n`);
    return 0;
  }
  if (!result.blocked) return 0;
  fs.writeSync(2, `${result.reason}\n`);
  return 2;
}

function isMainModule() {
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    process.exitCode = await main();
  } catch (error) {
    // Exit 1 blocks where the hook sets onFailure (Claude Code, Grok). Name the error, not the command.
    fs.writeSync(2, `${oneLine(`Skilltome hard-rule guard failed (${error?.name ?? 'Error'}); the command was not checked.`)}\n`);
    process.exitCode = 1;
  }
}
