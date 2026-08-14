// Every `--out` flag names a file the caller wants written. Creating the file
// but not the directory holding it is a distinction no caller cares about, and
// it broke both plugin commands on their first run against any product:
// `/copy-learn` and `/copy-audit` both build into `.wos/copy-<name>/index.db`,
// a path whose parent has never existed the first time anyone runs them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli.ts';

// The corpus fixture, not newproduct: newproduct's glossary layers reach out
// of the fixture with `../../../knowledge/...`, which resolves to nothing once
// the fixture is copied to a temp directory, so every command would fail for a
// reason that has nothing to do with what these tests measure.
function freshProduct(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  cpSync('tests/fixtures/corpus', root, { recursive: true });
  return root;
}

// main() writes its envelope to stdout; silence it so a passing run does not
// bury the test output in JSON.
async function run(argv: string[]): Promise<number> {
  const original = process.stdout.write.bind(process.stdout);
  process.stdout.write = (() => true) as typeof process.stdout.write;
  try {
    return await main(argv);
  } finally {
    process.stdout.write = original;
  }
}

test('index build creates the parent directory of --out', async () => {
  const root = freshProduct('wos-outdir-index-');
  const out = join(root, '.wos', 'copy-learn', 'index.db');
  const code = await run([
    'index',
    'build',
    '--bindings',
    join(root, 'writing', 'bindings.jsonc'),
    '--out',
    out,
  ]);
  assert.equal(code, 0, 'index build should not fail on a not-yet-existing --out directory');
  assert.ok(existsSync(out), 'the database file should exist at --out');
});

test('glossary compile creates the parent directory of --out', async () => {
  const root = freshProduct('wos-outdir-glossary-');
  const out = join(root, 'build', 'nested', 'glossary.json');
  const code = await run([
    'glossary',
    'compile',
    '--bindings',
    join(root, 'writing', 'bindings.jsonc'),
    '--out',
    out,
  ]);
  assert.equal(code, 0);
  assert.ok(existsSync(out));
});

test('baseline write creates the parent directory of --out', async () => {
  const root = freshProduct('wos-outdir-baseline-');
  const out = join(root, 'writing', 'generated', 'lint-baseline.json');
  const code = await run([
    'baseline',
    'write',
    '--bindings',
    join(root, 'writing', 'bindings.jsonc'),
    '--out',
    out,
  ]);
  assert.equal(code, 0);
  assert.ok(existsSync(out));
});

test('an --out path whose parent already exists still works', async () => {
  const root = freshProduct('wos-outdir-existing-');
  const out = join(root, 'writing', 'lint-baseline.json');
  const code = await run([
    'baseline',
    'write',
    '--bindings',
    join(root, 'writing', 'bindings.jsonc'),
    '--out',
    out,
  ]);
  assert.equal(code, 0);
  assert.ok(existsSync(out));
});
