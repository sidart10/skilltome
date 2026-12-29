import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectConflicts } from '../src/conflicts.js';
import { mergeLedger } from '../src/conflict-review.js';
import { InspectionCache } from '../src/stage2.js';

const cli = fileURLToPath(new URL('../src/conflicts-cli.js', import.meta.url));
const skill = (name) => '---\nname: ' + name + '\ndescription: hello\n---\nRun the gate.';
const scan = (root, options) => inspectConflicts(root, { apiKey: '', ...options });
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'conflicts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function put(name, text) {
    const dest = path.join(root, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
    return dest;
  }
  function run(...flags) {
    const proc = spawnSync(process.execPath, [cli, ...flags], {
      cwd: root,
      env: { ...process.env, ANTHROPIC_API_KEY: '' },
      encoding: 'utf8',
    });
    assert.equal(proc.stderr, '');
    return {
      status: proc.status,
      ...JSON.parse(fs.readFileSync(path.join(root, 'conflict-report.json'))),
    };
  }
  return { root, put, run };
}

test('committed snapshot, settings variants, TOML, standalone skills and symmetric manifests', async (t) => {
  const { root, put } = fixture(t);
  put('.claude/settings.local.json', '{"enabledPlugins":{"one@market":true,"off":false}}');
  put('.codex/config.toml', '[plugins."two@market"]\nenabled = true\n[plugins.off]\nenabled=false');
  put('.agents/skills/local/SKILL.md', skill('local'));
  for (const name of ['one', 'two']) {
    put(name + '/.pi/plugin.json', JSON.stringify({ name }));
    put(name + '/.muse-plugin/plugin.json', '{}');
    put(name + '/skills/test/SKILL.md', skill('shared'));
  }
  fs.symlinkSync('one', path.join(root, 'mirror'));
  const git = (...args) => execFileSync('git', args, { cwd: root });
  git('init', '-q');
  git('add', '-f', '.');
  // Make a tree snapshot without creating an unsigned fixture commit.
  git('update-ref', 'refs/test/snapshot', git('write-tree').toString().trim());
  git('symbolic-ref', 'HEAD', 'refs/test/snapshot');
  put('two/skills/test/SKILL.md', skill('different'));
  put('one/script.sh', 'cat .env');
  const report = await scan(root);
  assert.deepEqual(report.enabled.sort(), ['one@market', 'two@market']);
  assert.equal(report.plugins.length, 3);
  assert.ok(!report.findings.some((f) => f.category === 'invalid-config'));
  assert.equal(report.descriptionChars, 15);
  assert.equal(report.descriptionBudget, 16000);
  assert.deepEqual(
    report.findings.filter((f) => f.severity === 'block'),
    [{ category: 'skill-collision', subjects: ['one', 'two'], message: 'shared', severity: 'block' }],
  );
  assert.equal(report.findings.filter((f) => f.category === 'missing-manifest').length, 10);
});

test('JSON extends harnesses, checks, categories and budget. Warnings exit zero', (t) => {
  const { put, run, root } = fixture(t);
  put('peer/.extra/info.json', '{"name":"peer"}');
  put('peer/skills/a/SKILL.md', skill('alpha') + ' /opt/example/bin');
  put(
    'rules.json',
    JSON.stringify({
      harnesses: [{ directory: '.extra', manifest: 'info.json' }, { directory: '.another' }],
      descriptionBudget: 4,
      checks: [{ category: 'new-rule', pattern: 'Run the gate' }],
    }),
  );
  const args = ['--registry', 'rules.json', '--markdown', 'comment.md', '--ledger', 'ledger.json'];
  const report = run(...args);
  assert.equal(report.status, 0);
  assert.ok(report.findings.some((f) => f.message === 'peer/.another/plugin.json'));
  for (const category of ['description-budget', 'new-rule', 'host-path']) {
    assert.ok(report.findings.some((f) => f.category === category && f.severity === 'warn'));
  }
  assert.match(fs.readFileSync(path.join(root, 'comment.md'), 'utf8'), /passed/);
  put('peer/scripts/read.sh', 'cat ~/.aws/credentials');
  assert.equal(run(...args).status, 1);
  put('peer/scripts/read.sh', 'echo safe');
  put('b/.agents/plugin.json', '{}');
  put('b/SKILL.md', skill('alpha'));
  assert.equal(run(...args).status, 1);
});

test('missing constitution and malformed inputs warn and preserve prior ledger', (t) => {
  const { put, run } = fixture(t);
  put('.claude/settings.json', '{');
  put('.codex/config.toml', '[plugins.');
  put('.pi/plugin.json', 'false');
  const ledger = put('old.json', 'broken');
  const report = run('--constitution', 'absent', '--registry', 'absent', '--ledger', ledger);
  assert.equal(report.status, 0);
  assert.equal(report.findings.filter((f) => f.category === 'invalid-config').length, 4);
  assert.ok(report.findings.some((f) => f.category === 'missing-constitution'));
  assert.equal(fs.readFileSync(ledger, 'utf8'), 'broken');
});

test('open discovery covers all pairs and constitution, reuses disk cache, and merges history', async (t) => {
  const { root, put } = fixture(t);
  for (const name of ['one', 'two', 'three']) put(name + '/SKILL.md', skill(name));
  const constitution = put('policy.md', 'Review first');
  const cachePath = path.join(root, 'cache.json');
  let calls = 0;
  const options = {
    constitution,
    registry: { categories: ['hint'] },
    fetchImpl: async (_, { body }) => {
      calls++;
      assert.equal(JSON.parse(body).model, 'claude-haiku-5-5');
      assert.match(body, /hint/);
      const findings = [
        { category: 'previously unseen', severity: 'block', message: 'Ambiguous order' },
      ];
      return Response.json({ content: [{ text: JSON.stringify({ findings }) }] });
    },
  };
  const fallback = await scan(root, options);
  assert.equal(fallback.stage2.mode, 'deterministic');
  assert.deepEqual(await scan(root, options), fallback);
  assert.equal(calls, 0);
  const paid = () => scan(root, { ...options, apiKey: 'mock', cache: new InspectionCache(cachePath) });
  const { stage2, blocked } = await paid();
  assert.equal(blocked, false);
  assert.equal(calls, 6);
  assert.equal(stage2.findings.length, 6);
  assert.equal(stage2.findings.filter((f) => f.subjects.includes('constitution')).length, 3);
  assert.ok(stage2.findings.every((f) => f.severity === 'warn' && f.category === 'previously unseen'));
  assert.equal((await paid()).stage2.hits, 6);
  put('one/SKILL.md', skill('one') + ' changed');
  assert.equal((await paid()).stage2.hits, 3);
  const ledger = mergeLedger(undefined, stage2.findings);
  const row = stage2.findings[0];
  assert.deepEqual(mergeLedger(ledger, [{ ...row, subjects: [...row.subjects].reverse() }]), ledger);
  assert.equal(mergeLedger(ledger, [{ ...row, category: 'fresh' }]).findings.length, 7);
});

test('failed responses still reserve cost and the default half-dollar cap limits calls', async (t) => {
  const { root, put } = fixture(t);
  for (let n = 0; n < 18; n++) put(n + '/SKILL.md', skill('s' + n) + 'x'.repeat(6000));
  let calls = 0;
  const report = await scan(root, {
    apiKey: 'mock',
    fetchImpl: async () => {
      calls++;
      return Response.json({});
    },
  });
  assert.ok(calls > 0 && calls < report.stage2.pairs);
  assert.equal(report.stage2.skipped, report.stage2.pairs);
  assert.ok(report.stage2.reservedUsd > 0.45 && report.stage2.reservedUsd <= 0.5);
  assert.equal(report.blocked, false);
});

test('rule context and edits beyond the evidence window invalidate cached comparisons', async (t) => {
  const { root, put } = fixture(t);
  put('.agents/rules/scope.md', 'Initial scope');
  put('a/SKILL.md', skill('a') + 'x'.repeat(7000));
  put('b/SKILL.md', skill('b'));
  const bodies = [];
  const options = {
    apiKey: 'mock',
    cache: new InspectionCache(),
    fetchImpl: async (_, { body }) => {
      bodies.push(body);
      return Response.json({ content: [{ text: '{"findings":[]}' }] });
    },
  };
  await scan(root, options);
  put('a/SKILL.md', skill('a') + 'x'.repeat(7001));
  await scan(root, options);
  put('.agents/rules/scope.md', 'Changed scope');
  await scan(root, options);
  assert.equal(bodies.length, 3);
  assert.match(bodies[2], /Changed scope/);
});
