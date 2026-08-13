// Exercises the *built* dist/cli.js, not the TypeScript source, because the
// package.json `bin` field and npm's `node_modules/.bin` symlinking only
// touch the compiled artifact. A green source-level test suite does not
// prove the shipped binary starts or survives being invoked through a
// symlink (exactly how npm installs `bin` entries).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const CLI = resolve('dist/cli.js');

before(() => {
  execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });
  assert.ok(existsSync(CLI), `expected build to emit ${CLI}`);
});

test('the built entry point prints a help envelope and exits 0', () => {
  const result = spawnSync('node', [CLI, '--help'], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  const envelope = JSON.parse(result.stdout) as { command: string; verdict: string };
  assert.equal(envelope.command, 'help');
  assert.equal(envelope.verdict, 'OK');
});

test('invoking the built entry point through a symlink still runs (npm bin install shape)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wos-binlink-'));
  try {
    const link = join(dir, 'wos');
    symlinkSync(CLI, link);
    const result = spawnSync('node', [link, '--help'], { encoding: 'utf8' });
    assert.equal(result.status, 0);
    assert.notEqual(result.stdout.trim(), '', 'symlinked invocation must not silently no-op');
    const envelope = JSON.parse(result.stdout) as { command: string; verdict: string };
    assert.equal(envelope.command, 'help');
    assert.equal(envelope.verdict, 'OK');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
