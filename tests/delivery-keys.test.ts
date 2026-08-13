// Task 6: key naming and collision. `checkKey` runs before a run directory
// even exists -- a writer choosing a key needs to know two independent
// things: does its shape conform to `bindings.keyNaming`, and does an
// existing string in the corpus already carry near-identical meaning. The
// second question depends on an index that may not exist yet, and the
// required behaviour there is graceful degradation, not a throw -- a writer
// without a built index must still get the naming answer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadBindings } from '../src/config/bindings.ts';
import { buildIndex } from '../src/index/build.ts';
import { checkKey } from '../src/delivery/keys.ts';
import { main } from '../src/cli.ts';

const BINDINGS = loadBindings('tests/fixtures/delivery/writing/bindings.jsonc');

let dbPath = '';

before(() => {
  dbPath = join(mkdtempSync(join(tmpdir(), 'wos-key-check-')), 'corpus.db');
  buildIndex({ bindingsPath: 'tests/fixtures/corpus/writing/bindings.jsonc', dbPath });
});

after(() => rmSync(dbPath, { recursive: true, force: true }));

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

test('a key conforming to the naming pattern and slug limit passes', () => {
  const { result, findings } = checkKey({ bindings: BINDINGS, key: 'errors.checkout.timeout-retry' });
  assert.equal(result.shapeOk, true);
  assert.equal(result.slugWordCount, 2);
  assert.equal(result.slugOk, true);
  assert.deepEqual(findings, []);
});

test('a key with too many slug words fails', () => {
  const { result, findings } = checkKey({
    bindings: BINDINGS,
    key: 'errors.checkout.this-slug-has-way-too-many-words',
  });
  assert.equal(result.shapeOk, true);
  assert.equal(result.slugWordCount, 7);
  assert.equal(result.slugOk, false);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.rule, 'key/slug-too-long');
  assert.equal(findings[0]!.severity, 'error');
});

test('a key not matching the pattern fails, and the message names the pattern', () => {
  const { result, findings } = checkKey({ bindings: BINDINGS, key: 'errors.timeout' });
  assert.equal(result.shapeOk, false);
  assert.equal(result.slugWordCount, null);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.rule, 'key/pattern-mismatch');
  assert.match(findings[0]!.message, /<domain>\.<component>\.<slug>/);
});

test('checking a key without keyNaming configured is invalid input', () => {
  const bare = loadBindings('tests/fixtures/corpus/writing/bindings.jsonc');
  assert.throws(
    () => checkKey({ bindings: bare, key: 'errors.checkout.timeout-retry' }),
    /keyNaming/,
  );
});

test('text near-identical to an existing string reports the existing key as a warn finding', () => {
  const { result, findings } = checkKey({
    bindings: BINDINGS,
    key: 'errors.checkout.gateway-timeout',
    text: 'The payment gateway timed out. You have not been charged.',
    indexPath: dbPath,
  });
  assert.equal(result.similarity.requested, true);
  assert.ok(result.similarity.available);
  if (result.similarity.available) {
    assert.ok(result.similarity.matches.some((m) => m.key === 'errors.timeoutRetry'));
  }
  const dup = findings.find((f) => f.rule === 'key/near-duplicate');
  assert.ok(dup, 'expected a key/near-duplicate finding');
  assert.equal(dup!.severity, 'warn');
  assert.equal(dup!.data?.existingKey, 'errors.timeoutRetry');
});

test('with no index configured, the naming check still works and similarity is reported unavailable, not thrown', () => {
  const { result, findings } = checkKey({
    bindings: BINDINGS,
    key: 'errors.checkout.gateway-timeout',
    text: 'The payment gateway timed out. You have not been charged.',
  });
  assert.equal(result.shapeOk, true);
  assert.equal(result.slugOk, true);
  assert.deepEqual(result.similarity, { requested: true, available: false, reason: 'no index configured' });
  assert.deepEqual(findings, []);
});

test('an --index path that does not resolve to a file is also reported unavailable, not thrown', () => {
  const { result } = checkKey({
    bindings: BINDINGS,
    key: 'errors.checkout.gateway-timeout',
    text: 'The payment gateway timed out.',
    indexPath: join(tmpdir(), 'wos-key-check-does-not-exist.db'),
  });
  assert.equal(result.similarity.requested, true);
  assert.equal(result.similarity.available, false);
});

test('unrelated text reports no near-duplicate findings', () => {
  const { findings } = checkKey({
    bindings: BINDINGS,
    key: 'errors.checkout.gateway-timeout',
    text: 'quantum chromodynamics lecture notes',
    indexPath: dbPath,
  });
  assert.deepEqual(findings, []);
});

test('`wos key check` exits 0 for a conforming key with no findings', async () => {
  const { exitCode, stdout } = await captureStdout(() =>
    main([
      'key',
      'check',
      '--bindings',
      'tests/fixtures/delivery/writing/bindings.jsonc',
      '--key',
      'errors.checkout.timeout-retry',
    ]),
  );
  assert.equal(exitCode, 0);
  const envelope = JSON.parse(stdout) as { verdict: string };
  assert.equal(envelope.verdict, 'OK');
});

test('`wos key check` exits 1 for a key that does not match the pattern', async () => {
  const { exitCode, stdout } = await captureStdout(() =>
    main([
      'key',
      'check',
      '--bindings',
      'tests/fixtures/delivery/writing/bindings.jsonc',
      '--key',
      'errors.timeout',
    ]),
  );
  assert.equal(exitCode, 1);
  const envelope = JSON.parse(stdout) as { verdict: string; findings: { rule: string }[] };
  assert.equal(envelope.verdict, 'FINDINGS');
  assert.equal(envelope.findings[0]!.rule, 'key/pattern-mismatch');
});

test('`wos key check` exits 0 for a near-duplicate warn finding -- warn does not gate the exit code', async () => {
  const { exitCode, stdout } = await captureStdout(() =>
    main([
      'key',
      'check',
      '--bindings',
      'tests/fixtures/delivery/writing/bindings.jsonc',
      '--key',
      'errors.checkout.gateway-timeout',
      '--text',
      'The payment gateway timed out. You have not been charged.',
      '--index',
      dbPath,
    ]),
  );
  assert.equal(exitCode, 0);
  const envelope = JSON.parse(stdout) as { verdict: string; findings: { rule: string; severity: string }[] };
  assert.equal(envelope.verdict, 'FINDINGS');
  assert.ok(envelope.findings.every((f) => f.severity === 'warn'));
});
