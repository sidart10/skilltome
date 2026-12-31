import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { evaluateCommand, evaluateHookPayload, extractCommand, hasPrivatePath, isForbiddenPath } from './guard-hard-rules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUARD = path.join(ROOT, 'scripts/guard-hard-rules.mjs');

// Fake private paths are assembled here so this file never holds one.
const MAC_HOME = ['', 'Users', 'testperson', 'repo'].join('/');
const LINUX_HOME = ['', 'home', 'testperson', 'repo'].join('/');
const WINDOWS_HOME = ['C:', 'Users', 'testperson', 'repo'].join('\\');

// The temporary repositories must not depend on the machine's Git setup, signing included.
for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) delete process.env[name];
process.env.GIT_CONFIG_GLOBAL = os.devNull;
process.env.GIT_CONFIG_NOSYSTEM = '1';

let scratch;
before(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'guard-hard-rules-')));
});
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function blocks(rule, commands, cwd = scratch) {
  for (const command of commands) {
    const result = evaluateCommand(command, { cwd });
    assert.equal(result.blocked, true, `should block: ${command}`);
    assert.equal(result.rule, rule, `wrong rule for: ${command}`);
    assert.doesNotMatch(result.reason, /\n/);
  }
}

function allows(commands, cwd = scratch) {
  for (const command of commands) {
    assert.deepEqual(evaluateCommand(command, { cwd }), { blocked: false }, `should allow: ${command}`);
  }
}

describe('wiring canary', () => {
  test('answers only the canary command', () => {
    assert.equal(
      evaluateCommand('true guard-canary').reason,
      'Blocked (guard-canary): Skilltome hard-rule guard is active; nothing ran.',
    );
    allows(['true', 'echo true guard-canary', 'true && echo guard-canary']);
  });
});

describe('rule 1: npm publish and unpublish', () => {
  test('blocks every package manager, with flags before the verb', () => {
    blocks('npm-publish', [
      'npm publish',
      'npm publish --access public --dry-run',
      'npm unpublish skilltome@1.0.0',
      'npm -w @skilltome/cli publish',
      'npm --workspace=@skilltome/cli publish',
      'npm --prefix packages/cli publish',
      'npm --some-new-flag value publish',
      'npm publ',
      'pnpm -r publish',
      'pnpm --filter cli publish',
      'yarn publish',
      'yarn npm publish',
      'yarn --cwd packages/cli publish',
      'yarn workspace @skilltome/cli npm publish',
      'bun publish',
    ]);
  });
  test('allows look-alikes', () => {
    allows([
      'npm run stage:npm -w @skilltome/cli',
      'npm pack --dry-run',
      'npm view skilltome',
      'npm view publish',
      'npm test',
      'npm ci',
      'npm run publish-docs',
      'npm --silent run build',
      'echo npm publish',
      'printf "%s" "npm publish"',
      'grep -rn "npm publish" docs',
      'rg "wrangler deploy|npm publish" DEPLOY.md',
      'npm test # then npm publish',
    ]);
  });
});

describe('rule 2: Cloudflare writes and release dispatch', () => {
  test('blocks live wrangler commands', () => {
    blocks('cloudflare-write', [
      'wrangler deploy',
      '/opt/homebrew/bin/wrangler deploy',
      './node_modules/.bin/wrangler deploy',
      'node node_modules/wrangler/bin/wrangler.js deploy',
      'pnpm exec wrangler deploy',
      'yarn wrangler deploy',
      'wrangler publish',
      'wrangler rollback abc --yes',
      'wrangler delete',
      'wrangler --env prod deploy',
      'wrangler --config apps/mcp-worker/wrangler.jsonc deploy',
      'wrangler dev --remote',
      'wrangler triggers deploy',
      'wrangler pages deploy apps/web/dist --project-name skilltome --branch main',
      'wrangler pages publish dist',
      'wrangler pages secret put TOKEN',
      'wrangler pages project delete skilltome',
      'wrangler pages deployment create dist',
      'wrangler versions deploy',
      'wrangler versions upload',
      'wrangler versions secret bulk secrets.json',
      'wrangler secret put TOKEN',
      'wrangler secret delete TOKEN',
      'wrangler secret bulk secrets.json',
      'wrangler r2 bucket create skilltome-bundles',
      'wrangler r2 bucket lifecycle add skilltome-bundles',
      'wrangler r2 object put bucket/key --file x',
      'wrangler r2 object delete bucket/key --local --remote',
      'wrangler r2 object put bucket/key --file x --local=false',
      'wrangler kv key put a b --binding KV',
      'wrangler kv key put a b --binding KV --local --preview',
      'wrangler kv bulk delete keys.json --remote',
      'wrangler kv:key put a b --binding KV',
      'wrangler kv namespace create KV',
    ]);
  });
  test('blocks release dispatch', () => {
    blocks('release-dispatch', [
      'gh workflow run release.yml',
      'gh workflow run .github/workflows/release.yml -f skip_deploy=false',
      'gh workflow run -R owner/repo --ref main release',
      'gh -R owner/repo workflow run RELEASE.YML',
      'gh workflow run "Skilltome Release (Cloudflare Pages + Worker)"',
      'gh api -X POST repos/owner/repo/actions/workflows/release.yml/dispatches -f ref=main',
      'gh api /repos/owner/repo/actions/workflows/123/dispatches --input body.json',
    ]);
  });
  test('allows read-only and local work', () => {
    allows([
      'wrangler whoami',
      'wrangler --version',
      'wrangler dev',
      'wrangler dev --env deploy',
      'wrangler pages dev apps/web/dist',
      'wrangler tail',
      'wrangler secret list',
      'wrangler pages project list',
      'wrangler pages deployment list',
      'wrangler versions list',
      'wrangler r2 bucket list',
      'wrangler r2 object get bucket/key',
      'wrangler r2 object put bucket/key --file x --local',
      'wrangler kv key put a b --binding KV --local',
      'wrangler kv key get a --binding KV --remote',
      'gh workflow list',
      'gh workflow view release.yml',
      'gh workflow run discover-catalog.yml -f dry_run=true',
      'gh workflow run pr-gate.yml --ref release',
      'gh run list --workflow release.yml',
      'gh api repos/owner/repo/actions/workflows/release.yml/runs',
      "gh pr create --title 'wrangler deploy' --body 'gh workflow run release.yml'",
      'gh issue list --search "npm publish"',
      'which wrangler',
    ]);
  });
});

describe('rule 3: live D1', () => {
  test('blocks remote changes', () => {
    blocks('d1-remote', [
      'wrangler d1 execute skilltome-db --remote --command "UPDATE t SET a=1"',
      'wrangler d1 execute skilltome-db --command "SELECT 1" --remote=true',
      'wrangler d1 execute DB --preview --file x.sql',
      'cd apps/mcp-worker && wrangler d1 migrations apply skilltome-db --remote',
      'wrangler d1 create other-db',
      'wrangler d1 delete skilltome-db',
      'wrangler d1 time-travel restore skilltome-db --timestamp 1',
    ]);
  });
  test('allows local changes and remote reads of metadata', () => {
    allows([
      'wrangler d1 execute skilltome-db --local --file x.sql',
      'wrangler d1 execute skilltome-db --command "SELECT 1"',
      'wrangler d1 migrations apply skilltome-db --local',
      'wrangler d1 migrations list skilltome-db --remote',
      'wrangler d1 time-travel info skilltome-db',
      'wrangler d1 list',
    ]);
  });
});

describe('rule 4: wrangler through a package runner', () => {
  test('blocks every runner', () => {
    blocks('npx-wrangler', [
      'npx wrangler whoami',
      'npx -y wrangler@4 deploy',
      'npx --yes -- wrangler dev',
      'npx -p wrangler wrangler whoami',
      'npx --package=wrangler@latest -c "wrangler whoami"',
      'bunx wrangler whoami',
      'bun x wrangler whoami',
      'pnpm dlx wrangler whoami',
      'yarn dlx wrangler whoami',
      'npm exec -- wrangler whoami',
      'npm exec --yes wrangler@4 whoami',
    ]);
    assert.match(evaluateCommand('npx wrangler dev').reason, /installed `wrangler` binary on PATH \(`\/opt\/homebrew\/bin\/wrangler`/);
  });
  test('allows other packages, and checks what they run', () => {
    allows(['npx skilltome', 'npx -y astro check', 'npx eslint -c wrangler', 'npm exec -- astro check']);
    blocks('npm-publish', ['npx npm@11 publish', 'npx -c "npm publish"']);
  });
});

describe('rule 5: commit signing', () => {
  test('blocks flags, config and environment', () => {
    blocks('commit-signing', [
      'git commit --no-gpg-sign -m x',
      'git commit -m x --no-gpg-sign',
      'git commit --no-gpg -m x',
      'git merge --no-gpg-sign topic',
      'git rebase --no-gpg-sign main',
      'git cherry-pick --no-gpg-sign abc',
      'git revert --no-gpg-sign abc',
      'git am -c --no-gpg-sign x.patch',
      'git pull --no-gpg-sign',
      'git commit-tree --no-gpg-sign HEAD',
      'git tag --no-sign v1',
      'git -c commit.gpgsign=false commit -m x',
      'git -ccommit.gpgsign=false commit -m x',
      'git -c COMMIT.GPGSIGN=Off commit -m x',
      'git -c commit.gpgSign= commit -m x',
      'git -C dir -c tag.gpgsign=0 tag v1',
      'git config commit.gpgsign false',
      'git config --global commit.gpgsign no',
      'git config --local --add tag.gpgsign off',
      'git config set commit.gpgsign 0',
      'git config commit.gpgsign ""',
      'git config --unset commit.gpgsign',
      'git config --global --unset-all tag.gpgsign',
      'git config unset commit.gpgsign',
      'git config --remove-section commit',
      'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=commit.gpgsign GIT_CONFIG_VALUE_0=false git commit -m x',
      'export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=commit.gpgsign GIT_CONFIG_VALUE_0=false; git commit -m x',
      `GIT_CONFIG_PARAMETERS="'commit.gpgsign=false'" git commit -m x`,
      `env GIT_CONFIG_PARAMETERS="'tag.gpgsign'='off'" git tag v1`,
      'OFF=false git --config-env=commit.gpgsign=OFF commit -m x',
      "git -c alias.ci='commit --no-gpg-sign' ci -m x",
    ]);
  });
  test('allows look-alikes and turning signing on', () => {
    allows([
      'git commit -m "mentions --no-gpg-sign npm publish"',
      'git commit -m --no-gpg-sign',
      'git log --grep=--no-gpg-sign',
      'git log --grep --no-gpg-sign',
      'git grep -e --no-gpg-sign',
      'git commit -S -m x',
      'git -c commit.gpgsign=true commit -m x',
      'git config commit.gpgsign true',
      'git config commit.gpgsign',
      'git config --get commit.gpgsign',
      'git config get tag.gpgsign',
      'git config user.name false',
      'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=commit.gpgsign GIT_CONFIG_VALUE_0=true git commit -m x',
      'echo GIT_CONFIG_KEY_0=commit.gpgsign',
    ]);
  });
});

describe('shell parsing', () => {
  test('finds commands wherever the shell would run them', () => {
    blocks('npm-publish', [
      'npm test && npm publish',
      'npm test; npm publish',
      'npm test || npm publish',
      'npm test | npm publish',
      'npm test |& npm publish',
      'npm test & npm publish',
      'npm test\nnpm publish',
      '(cd .cache/npm-stage/skilltome && npm publish --access public)',
      '{ npm publish; }',
      'echo "$(npm publish)"',
      'echo `npm publish`',
      'cat <(npm publish)',
      'if true; then npm publish; fi',
      'for p in a b; do npm publish; done',
      'case x in a) npm publish;; esac',
      'f() { npm publish; }; f',
      'sh -c "npm publish"',
      "bash -lc 'npm publish'",
      'bash -o pipefail -c "npm publish"',
      'zsh -c "cd x && npm publish"',
      'eval "npm publish"',
      "bash -c \"sh -c 'npm publish'\"",
      'env -i PATH=x npm publish',
      'env -S "npm publish"',
      'command npm publish',
      'exec npm publish',
      'nohup npm publish &',
      'time npm publish',
      'builtin command npm publish',
      'sudo -u root npm publish',
      'nice -n 5 npm publish',
      'timeout 30 npm publish',
      'timeout -k 5 30 npm publish',
      'xargs -n 1 npm publish',
      'find . -name x -exec npm publish \\;',
      'op run --env-file x -- npm publish',
      'NPM_TOKEN=x npm publish',
      'arr[0]=x npm publish',
      'n"p"m pub\\lish',
      "$'npm' publish",
      'npm \\\n  publish',
      'npm publish > out.txt 2>&1',
      '2>/dev/null npm publish',
      'PM=npm; $PM publish',
      'CMD="npm publish"; $CMD',
      '$SUDO npm publish',
      '$(which npm) publish',
      'echo $((1 << 2)); npm publish',
    ]);
  });
  test('reads heredocs as text unless a shell runs them', () => {
    allows([
      "cat <<'EOF' > notes.md\nnpm publish\nwrangler deploy\nEOF",
      'cat <<"EOF"\nnpm publish\nEOF\necho done',
      'cat <<EOF\nnpm publish\nEOF',
      "cat <<-EOF\n\tnpm publish\n\tEOF\necho ok",
      "git commit -m \"$(cat <<'EOF'\nit's a message (with an open paren and `npm publish`\nEOF\n)\"",
    ]);
    blocks('npm-publish', [
      "cat <<'EOF' && npm publish\nhello\nEOF",
      "cat <<'EOF'\nhello\nEOF\nnpm publish",
      'cat <<-EOF\n\thello\n\tEOF\nnpm publish',
      "bash <<'EOF'\nnpm publish\nEOF",
      "cat <<'EOF' | sh\nnpm publish\nEOF",
      'cat <<EOF\n$(npm publish)\nEOF',
      'bash <<< "npm publish"',
      'echo "npm publish" | bash',
      "git commit -m \"$(cat <<'EOF'\nmessage (\nEOF\n)\" && npm publish",
    ]);
  });
  test('stops at too many nested shells', () => {
    let deep = 'true';
    for (let i = 0; i < 14; i += 1) deep = `bash -c ${JSON.stringify(deep)}`;
    assert.equal(evaluateCommand(deep).rule, 'guard-inspect');
    assert.equal(evaluateCommand('( '.repeat(5000)).rule, 'guard-inspect');
  });
  test('refuses a command that is not a string', () => {
    assert.throws(() => evaluateCommand(undefined), TypeError);
  });
});

describe('rule 6: path and content matchers', () => {
  test('sorts forbidden from allowed paths', () => {
    const forbidden = [
      '.env', '.env.local', 'apps/web/.env.production', '.dev.vars', 'apps/mcp-worker/.dev.vars', '.claude/settings.local.json',
      '.claude/langfuse.json', '.claude/notes.local.md', '.codex/config.toml', '.codex/langfuse.json', '.codex/rules/notes.md',
      '.pi/langfuse.json', '.pi/settings.json', '.antigravity', '.antigravity/langfuse.json', '.mcpregistry_token', 'x/.mcpregistry_key',
      '.cache', '.cache/npm-stage/x', 'apps/web/public/bundles', 'apps/web/public/bundles/a.zip', './docs/../.env', '.ENV',
    ];
    const allowed = [
      '.env.example', 'apps/web/.env.example', 'apps/mcp-worker/.dev.vars.example', '.claude/settings.json', '.codex', '.codex/hooks.json',
      '.codex/rules/hard-rules.rules', '.pi/extensions/guard-hard-rules.ts', '.agents/hooks.json', 'docs/env.md', 'src/environment.js',
      'apps/web/public/bundle.js', '.',
    ];
    for (const file of forbidden) assert.equal(isForbiddenPath(file), true, file);
    for (const file of allowed) assert.equal(isForbiddenPath(file), false, file);
  });
  test('tells personal home folders from placeholders', () => {
    for (const home of [MAC_HOME, LINUX_HOME, WINDOWS_HOME, WINDOWS_HOME.replaceAll('\\', '\\\\')]) assert.equal(hasPrivatePath(`x ${home} y`), true);
    for (const user of ['example', 'username', 'user', 'your-username', 'yourname', 'runner', 'you', 'me', 'name', 'placeholder', '<user>', '...']) {
      assert.equal(hasPrivatePath(MAC_HOME.replace('testperson', user)), false, user);
    }
  });
});

describe('rule 6: git add and git commit', () => {
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (repo, file, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  let count = 0;
  function newRepo({ unborn = false } = {}) {
    const repo = path.join(scratch, `repo-${(count += 1)}`);
    fs.mkdirSync(repo);
    git(repo, 'init', '-q');
    fs.copyFileSync(path.join(ROOT, '.gitignore'), path.join(repo, '.gitignore'));
    if (!unborn) {
      write(repo, 'README.md', 'hello\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'first');
    }
    return repo;
  }

  test('git add: explicit and forced paths', () => {
    const repo = newRepo();
    write(repo, '.env', 'A=1\n');
    write(repo, '.codex/config.toml', 'x\n');
    write(repo, '.codex/hooks.json', '{}\n');
    write(repo, 'apps/web/public/bundles/a.zip', 'x');
    write(repo, 'docs/a.md', 'x\n');
    blocks('forbidden-file', [
      'git add .env',
      'git add -- .env',
      'git add ./docs/../.env',
      `git add ${path.join(repo, '.env')}`,
      'git add :/.env',
      'git add -f .env',
      'git add --force .',
      'git add -fA',
      'git add -f .codex',
      'git add -f "$FILE"',
      'git add -f .e{nv,xtra}',
      'git stage .env',
      'git update-index --add .env',
      'git add .cache',
      'git add apps/web/public/bundles/',
      'cd docs && git add ../.env',
    ], repo);
    blocks('forbidden-file', [`git -C ${repo} add -f .env`, `cd ${repo} && git add -f .env`]);
    allows(['git add .', 'git add -A', 'git add -u', 'git add docs/a.md', 'git add .codex', 'git add .codex/hooks.json', 'git add -f docs/a.md', 'git add .env.example'], repo);
  });

  test('git add: a forbidden file that .gitignore misses', () => {
    const repo = newRepo();
    write(repo, '.claude/notes.local.json', '{}\n');
    blocks('forbidden-file', ['git add .', 'git add -A'], repo);
  });

  test('git commit: staged forbidden files, from any folder', () => {
    const repo = newRepo();
    write(repo, '.env', 'A=1\n');
    git(repo, 'add', '-f', '.env');
    blocks('forbidden-file', ['git commit -m x', 'npm test && git commit -qm x'], repo);
    blocks('forbidden-file', [
      `git -C ${repo} commit -m x`,
      `cd ${repo} && git commit -m x`,
      `(cd ${repo}; git commit -m x)`,
      `GIT_DIR=${repo}/.git GIT_WORK_TREE=${repo} git commit -m x`,
      `git --git-dir=${repo}/.git --work-tree=${repo} commit -m x`,
      `R=${repo}; git -C "$R" commit -m x`,
      `env -C ${repo} git commit -m x`,
      `bash -c 'cd ${repo} && git commit -m x'`,
    ]);
    git(repo, 'config', 'alias.ci', 'commit');
    blocks('forbidden-file', ['git ci -m x'], repo);
    assert.match(evaluateCommand('git commit -m x', { cwd: repo }).reason, /^Blocked \(forbidden-file\): \.env: /);
  });

  test('git commit: allowed local-config files pass', () => {
    const repo = newRepo();
    write(repo, '.env.example', 'A=\n');
    write(repo, '.codex/hooks.json', '{}\n');
    write(repo, '.codex/rules/hard-rules.rules', '\n');
    write(repo, '.pi/extensions/x.ts', '\n');
    git(repo, 'add', '.env.example', '.codex', '.pi');
    allows(['git commit -m x'], repo);
  });

  test('git commit: a forbidden file can always be removed', () => {
    const repo = newRepo();
    write(repo, '.env', 'A=1\n');
    git(repo, 'add', '-f', '.env');
    git(repo, 'commit', '-qm', 'mistake');
    git(repo, 'rm', '-q', '--cached', '.env');
    allows(['git commit -m "remove it"', 'git commit --amend --no-edit'], repo);
  });

  test('git commit -a, -am and --amend', () => {
    const repo = newRepo();
    write(repo, 'README.md', `see ${MAC_HOME}/x\n`);
    allows(['git commit -m "nothing staged"'], repo);
    blocks('private-path', ['git commit -am x', 'git commit -a -m x', 'git commit --all -m x', 'git commit -qam x'], repo);
    git(repo, 'commit', '-qam', 'mistake');
    blocks('private-path', ['git commit --amend --no-edit'], repo);
    write(repo, 'README.md', 'clean\n');
    allows(['git commit -a --amend --no-edit', 'git commit -am "remove the path"'], repo);
  });

  test('git commit: named files only', () => {
    const repo = newRepo();
    write(repo, 'a.md', 'a\n');
    git(repo, 'add', 'a.md');
    git(repo, 'commit', '-qm', 'a');
    write(repo, 'a.md', `${LINUX_HOME}/x\n`);
    write(repo, 'README.md', 'fine\n');
    blocks('private-path', ['git commit a.md -m x', 'git commit -m x -- a.md', 'git commit -m x .', 'git commit -m x "$FILE"'], repo);
    allows(['git commit README.md -m x'], repo);
    git(repo, 'add', 'a.md');
    allows(['git commit README.md -m x'], repo);
    blocks('private-path', ['git commit -i README.md -m x'], repo);
  });

  test('git commit: private paths in staged lines', () => {
    for (const home of [MAC_HOME, LINUX_HOME, WINDOWS_HOME]) {
      const repo = newRepo();
      write(repo, 'docs/a b.md', `one\n++ see ${home}${home.includes('\\') ? '\\' : '/'}x\n`);
      git(repo, 'add', '.');
      blocks('private-path', ['git commit -m x'], repo);
      const { reason } = evaluateCommand('git commit -m x', { cwd: repo });
      assert.match(reason, /docs\/a b\.md/);
      assert.doesNotMatch(reason, /testperson/);
    }
    const repo = newRepo();
    write(repo, 'a.md', `${MAC_HOME.replace('testperson', 'your-username')}/x\n`);
    git(repo, 'add', '.');
    allows(['git commit -m x'], repo);
    assert.equal(hasPrivatePath('https://example.com/home/dashboard/'), false);
    assert.equal(hasPrivatePath('src/home/dashboard/index.js'), false);
    assert.equal(hasPrivatePath(`file://${MAC_HOME}/file.txt`), true);
  });

  test('git commit: a repository without commits', () => {
    const repo = newRepo({ unborn: true });
    write(repo, 'a.md', 'fine\n');
    git(repo, 'add', '.');
    allows(['git commit -m x', 'git commit -am x'], repo);
    write(repo, 'a.md', `${MAC_HOME}/x\n`);
    blocks('private-path', ['git commit -am x', 'git commit -m x a.md'], repo);
    git(repo, 'add', '.');
    blocks('private-path', ['git commit -m x'], repo);
  });

  test('git add and git commit in one command', () => {
    const repo = newRepo();
    write(repo, 'new.md', `${MAC_HOME}/x\n`);
    write(repo, 'fine.md', 'fine\n');
    blocks('private-path', ['git add new.md && git commit -m x', 'git add -A; git commit -m x', `cd ${repo} && git add . && git commit -m x`], repo);
    allows(['git add fine.md && git commit -m x', 'git add new.md', 'git add -u && git commit -m x'], repo);
    fs.rmSync(path.join(repo, 'new.md'));
    fs.symlinkSync(MAC_HOME, path.join(repo, 'link'));
    blocks('private-path', ['git add link && git commit -m x'], repo);
  });

  test('a folder without a repository is left to git', () => {
    allows(['git commit -m x', 'git add .', 'git -C missing commit -m x', 'cd missing && git commit -m x']);
  });
});

describe('hook payloads', () => {
  const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });

  test('reads each harness', () => {
    const cwd = path.resolve('/x');
    assert.deepEqual(extractCommand({ cwd, ...bash('ls') }), { format: 'standard', isShell: true, command: 'ls', cwd });
    assert.deepEqual(extractCommand({ cwd, toolName: 'run_terminal_command', toolInput: { command: 'ls' } }), { format: 'standard', isShell: true, command: 'ls', cwd });
    assert.deepEqual(extractCommand({ cwd, tool_name: 'exec_command', tool_input: { cmd: 'ls', workdir: 'sub' } }), { format: 'standard', isShell: true, command: 'ls', cwd: path.join(cwd, 'sub') });
    assert.deepEqual(extractCommand({ cwd, toolCall: { name: 'run_command', args: { CommandLine: 'ls' } } }), { format: 'antigravity', isShell: true, command: 'ls', cwd });
  });

  test('blocks a shell call without a command and leaves other tools alone', () => {
    for (const name of ['Bash', 'run_terminal_command', 'shell_command', 'exec_command', 'shell', 'bash', 'execute_bash']) {
      assert.equal(evaluateHookPayload({ tool_name: name, tool_input: {} }).blocked, true, name);
    }
    for (const payload of [{ tool_input: {} }, {}, null, [], 'x', { tool_name: 'Bash', tool_input: { command: ['npm', 'publish'] } }, { toolCall: null }]) {
      assert.equal(evaluateHookPayload(payload).blocked, true, JSON.stringify(payload));
    }
    for (const name of ['Read', 'Write', 'Edit']) assert.equal(evaluateHookPayload({ tool_name: name, tool_input: { content: 'npm publish' } }).blocked, false);
    assert.equal(evaluateHookPayload({ toolName: 'read_file', toolInput: {} }).blocked, false);
  });

  const run = (input, script = GUARD) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [script], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', cwd: scratch });
    return { status, stdout, stderr };
  };

  test('standard contract: exit 2 and one line on stderr', () => {
    assert.deepEqual(run(bash('echo ok')), { status: 0, stdout: '', stderr: '' });
    assert.deepEqual(run({ tool_name: 'Read', tool_input: { file_path: 'x' } }), { status: 0, stdout: '', stderr: '' });
    for (const input of [bash('npm publish'), bash(undefined), '{not json', '']) {
      const result = run(input);
      assert.equal(result.status, 2);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /^Blocked \([a-z0-9-]+\): [^\n]+\n$/);
    }
  });

  test('standard contract: an unexpected failure exits 1 with one line', () => {
    const copy = path.join(scratch, 'broken-guard.mjs');
    fs.writeFileSync(copy, fs.readFileSync(GUARD, 'utf8').replace('  const raw = await readStdin();', "  throw new RangeError('a\\nb');"));
    const result = run(bash('echo ok'), copy);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^Skilltome hard-rule guard failed \(RangeError\)[^\n]+\n$/);
  });

  test('Antigravity contract: exit 0 with {} or a deny, never an allow', () => {
    const call = (name, args) => ({ cwd: scratch, toolCall: { name, args } });
    assert.deepEqual(run(call('run_command', { CommandLine: 'echo ok' })), { status: 0, stdout: '{}\n', stderr: '' });
    assert.deepEqual(run(call('view_file', { Path: 'x' })), { status: 0, stdout: '{}\n', stderr: '' });
    for (const args of [{ CommandLine: 'npm publish' }, {}, { CommandLine: 7 }, undefined]) {
      const result = run(call('run_command', args));
      assert.equal(result.status, 0);
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /^[^\n]+\n$/);
      const answer = JSON.parse(result.stdout);
      assert.deepEqual(Object.keys(answer), ['decision', 'reason']);
      assert.equal(answer.decision, 'deny');
    }
  });

  test('runs through a symlink', () => {
    const link = path.join(scratch, 'linked-guard.mjs');
    fs.symlinkSync(GUARD, link);
    assert.equal(run(bash('true guard-canary'), link).status, 2);
  });
});

describe('Pi extension', () => {
  async function loadHandler() {
    const source = path.join(ROOT, '.pi/extensions/guard-hard-rules.ts');
    let extension;
    try {
      extension = await import(pathToFileURL(source).href);
    } catch (error) {
      if (error.code !== 'ERR_UNKNOWN_FILE_EXTENSION') throw error;
      const copy = path.join(scratch, 'pi-extension.mjs'); // Node 20 cannot import .ts
      fs.writeFileSync(copy, fs.readFileSync(source, 'utf8').replace('../../scripts/guard-hard-rules.mjs', pathToFileURL(GUARD).href));
      extension = await import(pathToFileURL(copy).href);
    }
    const handlers = new Map();
    extension.default({ on: (event, handler) => handlers.set(event, handler) });
    assert.deepEqual([...handlers.keys()], ['tool_call']);
    return (event) => handlers.get('tool_call')(event, { cwd: scratch });
  }

  test('allows, blocks and fails closed', async () => {
    const call = await loadHandler();
    assert.equal(await call({ toolName: 'bash', input: { command: 'echo ok' } }), undefined);
    assert.equal(await call({ toolName: 'read', input: { path: 'x' } }), undefined);
    for (const toolName of ['bash', 'powershell']) {
      const blocked = await call({ toolName, input: { command: 'npm publish' } });
      assert.equal(blocked.block, true);
      assert.match(blocked.reason, /npm-publish/);
    }
    assert.equal((await call({ toolName: 'bash', input: {} })).block, true);
    assert.equal((await call({ toolName: 'bash' })).block, true);
    const throwing = Object.defineProperty({}, 'command', { get() { throw new Error('boom'); } });
    const failed = await call({ toolName: 'bash', input: throwing });
    assert.equal(failed.block, true);
    assert.match(failed.reason, /guard-error/);
  });
});

describe('repository wiring', () => {
  const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

  test('no package.json script does what the guard forbids', () => {
    const manifests = ['package.json'];
    for (const dir of ['apps', 'packages']) {
      for (const name of fs.readdirSync(path.join(ROOT, dir))) {
        if (fs.existsSync(path.join(ROOT, dir, name, 'package.json'))) manifests.push(`${dir}/${name}/package.json`);
      }
    }
    assert.ok(manifests.length > 5);
    for (const manifest of manifests) {
      for (const [name, script] of Object.entries(JSON.parse(read(manifest)).scripts ?? {})) {
        assert.equal(evaluateCommand(script, { cwd: scratch }).blocked, false, `${manifest}: ${name}`);
        assert.doesNotMatch(script, /npm publish|wrangler (pages )?deploy|--remote/, `${manifest}: ${name}`);
      }
    }
  });

  test('every harness config calls the shared guard', () => {
    const claudeSettings = JSON.parse(read('.claude/settings.json'));
    const claude = claudeSettings.hooks.PreToolUse;
    assert.deepEqual(claude, [
      { matcher: 'Bash', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/scripts/guard-hard-rules.mjs'], timeout: 15, onFailure: 'block' }] },
    ]);
    const deny = claudeSettings.permissions.deny;
    for (const rule of ['Bash(git commit --no-gpg-sign *)', 'Bash(git -c commit.gpgsign=false *)', 'Bash(git -c tag.gpgsign=false *)']) {
      assert.ok(deny.includes(rule), `missing prefix deny rule: ${rule}`);
    }
    for (const bad of ['Bash(git commit *--no-gpg-sign*)', 'Bash(git *-c commit.gpgsign=false*)', 'Bash(git *-c tag.gpgsign=false*)']) {
      assert.equal(deny.includes(bad), false, `unexpected infix deny rule: ${bad}`);
    }
    const codex = JSON.parse(read('.codex/hooks.json')).hooks.PreToolUse;
    assert.equal(codex[0].matcher, 'Bash');
    assert.equal(codex[0].hooks[0].command, 'node "$(git rev-parse --show-toplevel)/scripts/guard-hard-rules.mjs"');
    const antigravity = JSON.parse(read('.agents/hooks.json'))['skilltome-hard-rules'].PreToolUse;
    assert.equal(antigravity[0].matcher, 'run_command');
    assert.equal(antigravity[0].hooks[0].command, 'node ../scripts/guard-hard-rules.mjs');
  });

  test('.gitignore keeps local configs out and shared configs in', () => {
    const repo = path.join(scratch, 'ignore-check');
    fs.mkdirSync(repo);
    execFileSync('git', ['init', '-q'], { cwd: repo });
    fs.copyFileSync(path.join(ROOT, '.gitignore'), path.join(repo, '.gitignore'));
    const ignored = (file) => spawnSync('git', ['check-ignore', '-q', file], { cwd: repo }).status === 0;
    for (const file of ['.codex/langfuse.json', '.codex/config.toml', '.codex/rules/notes.md', '.pi/langfuse.json', '.antigravity/langfuse.json', '.antigravity/other.json', '.claude/langfuse.json', '.claude/settings.local.json', '.env']) {
      assert.equal(ignored(file), true, file);
    }
    for (const file of ['.codex/hooks.json', '.codex/rules/hard-rules.rules', '.pi/extensions/guard-hard-rules.ts', '.claude/settings.json', '.agents/hooks.json', '.env.example']) {
      assert.equal(ignored(file), false, file);
    }
  });
});
