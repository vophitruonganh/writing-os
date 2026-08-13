import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../src/cli.ts';

test('parseArgs splits positionals and long flags', () => {
  const r = parseArgs(['index', 'build', '--bindings', 'a.jsonc', '--verbose']);
  assert.deepEqual(r.positionals, ['index', 'build']);
  assert.equal(r.flags.bindings, 'a.jsonc');
  assert.equal(r.flags.verbose, true);
});

test('parseArgs supports --key=value', () => {
  const r = parseArgs(['index', 'report', '--format=md']);
  assert.equal(r.flags.format, 'md');
});

test('parseArgs rejects short flags', () => {
  assert.throws(() => parseArgs(['index', '-v']), /unsupported/);
});
