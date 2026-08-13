import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, requireString, main } from '../src/cli.ts';

async function captureStdout(fn: () => Promise<number>): Promise<{ exitCode: number; stdout: string }> {
  const original = process.stdout.write.bind(process.stdout);
  let stdout = '';
  process.stdout.write = ((chunk: string) => {
    stdout += chunk;
    return true;
  }) as typeof process.stdout.write;
  try {
    const exitCode = await fn();
    return { exitCode, stdout };
  } finally {
    process.stdout.write = original;
  }
}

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

test('requireString returns the flag value when present', () => {
  assert.equal(requireString({ bindings: 'a.jsonc' }, 'bindings'), 'a.jsonc');
});

test('requireString throws InputError when the flag is missing', () => {
  assert.throws(() => requireString({}, 'bindings'), /missing required flag: --bindings/);
});

test('requireString throws InputError when the flag is a boolean', () => {
  assert.throws(() => requireString({ bindings: true }, 'bindings'), /missing required flag: --bindings/);
});

test('main returns 0 and emits a help envelope for no args', async () => {
  const { exitCode, stdout } = await captureStdout(() => main([]));
  assert.equal(exitCode, 0);
  const envelope = JSON.parse(stdout) as { command: string; verdict: string };
  assert.equal(envelope.command, 'help');
  assert.equal(envelope.verdict, 'OK');
});

test('main returns 0 and emits a help envelope for --help', async () => {
  const { exitCode, stdout } = await captureStdout(() => main(['--help']));
  assert.equal(exitCode, 0);
  const envelope = JSON.parse(stdout) as { command: string };
  assert.equal(envelope.command, 'help');
});

test('main returns 2 for `lint --baseline`, which is not implemented yet', async () => {
  const { exitCode, stdout } = await captureStdout(() =>
    main([
      'lint',
      '--bindings',
      'tests/fixtures/newproduct/writing/bindings.jsonc',
      '--baseline',
      '/does/not/exist/baseline.json',
    ]),
  );
  assert.equal(exitCode, 2);
  const envelope = JSON.parse(stdout) as { verdict: string; meta: { message: string } };
  assert.equal(envelope.verdict, 'ERROR');
  assert.match(envelope.meta.message, /--baseline is not implemented yet/);
});

test('main returns 2 and emits an error envelope for an unknown command', async () => {
  const { exitCode, stdout } = await captureStdout(() => main(['bogus']));
  assert.equal(exitCode, 2);
  const envelope = JSON.parse(stdout) as { verdict: string; meta: { message: string } };
  assert.equal(envelope.verdict, 'ERROR');
  assert.match(envelope.meta.message, /unknown command: bogus/);
});
