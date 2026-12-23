import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { readShortDoc } from '../src/compile.js';

function withDir(files, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-short-doc-'));
  try {
    for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
    return run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('readShortDoc', () => {
  it('uses each type\'s own instruction file when there is no SKILL.md', () => {
    withDir({ 'ROUTINE.md': '# R\r\nrun\r\n', 'PROFILE.md': '# P\n' }, (dir) => {
      assert.equal(readShortDoc({ type: 'routine' }, dir), '# R\nrun\n');
      assert.equal(readShortDoc({ type: 'agent' }, dir), '# P\n');
      assert.equal(readShortDoc({ type: 'plugin' }, dir), null);
    });
  });

  it('prefers SKILL.md and never publishes docs for MCP servers or marketplace listings', () => {
    withDir({ 'SKILL.md': '# S\n', 'ROUTINE.md': '# R\n' }, (dir) => {
      assert.equal(readShortDoc({ type: 'routine' }, dir), '# S\n');
      assert.equal(readShortDoc({ type: 'mcp' }, dir), null);
      assert.equal(readShortDoc({ type: 'agent', source: { kind: 'marketplace-listing' } }, dir), null);
    });
  });
});
