import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBindings } from '../src/config/bindings.ts';
import { validateBrief } from '../src/delivery/brief.ts';
import { main } from '../src/cli.ts';

const BINDINGS = 'tests/fixtures/delivery/writing/bindings.jsonc';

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

test('a valid brief passes and resolves its file-based evidence', () => {
  const bindings = loadBindings(BINDINGS);
  const brief = validateBrief('tests/fixtures/delivery/briefs/valid.json', bindings);
  assert.equal(brief.id, 'brief-payment-timeout-001');
  assert.equal(brief.componentType, 'error-message');
  assert.deepEqual(brief.locales, ['en', 'vi']);
  assert.deepEqual(brief.evidenceRefs, ['writing/evidence/payment-timeout.md']);
  assert.equal(brief.productTruth.whatHappened, 'gateway timed out after 30s');
});

test('an empty evidence_refs array fails', () => {
  const bindings = loadBindings(BINDINGS);
  assert.throws(
    () => validateBrief('tests/fixtures/delivery/briefs/empty-evidence.json', bindings),
    /evidence_refs must be a non-empty array/,
  );
});

test('an evidence ref naming a missing file fails and the message names the path', () => {
  const bindings = loadBindings(BINDINGS);
  assert.throws(
    () => validateBrief('tests/fixtures/delivery/briefs/missing-evidence-file.json', bindings),
    /writing\/evidence\/does-not-exist\.md/,
  );
});

test('an evidence ref matching a configured ticket pattern passes without a file existing', () => {
  const bindings = loadBindings(BINDINGS);
  const brief = validateBrief('tests/fixtures/delivery/briefs/ticket-evidence.json', bindings);
  assert.deepEqual(brief.evidenceRefs, ['ticket-4521']);
});

test('a locale in the brief that is not in bindings.locales fails', () => {
  const bindings = loadBindings(BINDINGS);
  assert.throws(
    () => validateBrief('tests/fixtures/delivery/briefs/unknown-locale.json', bindings),
    /locale not configured in bindings: fr/,
  );
});

test('an unknown component_type fails', () => {
  const bindings = loadBindings(BINDINGS);
  assert.throws(
    () => validateBrief('tests/fixtures/delivery/briefs/unknown-component-type.json', bindings),
    /unknown component type: not-a-real-component/,
  );
});

test('`wos brief validate` exits 0 on a valid brief', async () => {
  const { exitCode, stdout } = await captureStdout(() =>
    main(['brief', 'validate', '--bindings', BINDINGS, '--brief', 'tests/fixtures/delivery/briefs/valid.json']),
  );
  assert.equal(exitCode, 0);
  const envelope = JSON.parse(stdout) as { verdict: string; meta: { brief: { id: string } } };
  assert.equal(envelope.verdict, 'OK');
  assert.equal(envelope.meta.brief.id, 'brief-payment-timeout-001');
});

test('`wos brief validate` exits 2 on an invalid brief', async () => {
  const { exitCode, stdout } = await captureStdout(() =>
    main([
      'brief',
      'validate',
      '--bindings',
      BINDINGS,
      '--brief',
      'tests/fixtures/delivery/briefs/empty-evidence.json',
    ]),
  );
  assert.equal(exitCode, 2);
  const envelope = JSON.parse(stdout) as { verdict: string; meta: { message: string } };
  assert.equal(envelope.verdict, 'ERROR');
  assert.match(envelope.meta.message, /evidence_refs must be a non-empty array/);
});
