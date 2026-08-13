import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBindings } from '../src/config/bindings.ts';
import { validateContract } from '../src/delivery/contract.ts';
import { main } from '../src/cli.ts';

const BINDINGS = 'tests/fixtures/delivery/writing/bindings.jsonc';
const VALID_BRIEF = 'tests/fixtures/delivery/briefs/valid.json';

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

test('a valid contract passes and carries the brief it validated', () => {
  const bindings = loadBindings(BINDINGS);
  const { contract, brief } = validateContract({
    contractPath: 'tests/fixtures/delivery/contracts/valid.json',
    briefPath: VALID_BRIEF,
    bindings,
  });
  assert.equal(contract.briefId, 'brief-payment-timeout-001');
  assert.equal(brief.id, 'brief-payment-timeout-001');
  assert.deepEqual(contract.structureContract, ['what_happened', 'reassurance', 'next_action']);
  assert.equal(contract.lengthBudget.charsMax, 160);
  assert.deepEqual(contract.tone, { context: 'error', register: 'calm-direct' });
});

test('a contract whose brief_id does not match its brief fails', () => {
  const bindings = loadBindings(BINDINGS);
  assert.throws(
    () =>
      validateContract({
        contractPath: 'tests/fixtures/delivery/contracts/brief-id-mismatch.json',
        briefPath: VALID_BRIEF,
        bindings,
      }),
    /brief_id "brief-does-not-match-anything" does not match .* id "brief-payment-timeout-001"/,
  );
});

test('a contract with an empty structure_contract fails', () => {
  const bindings = loadBindings(BINDINGS);
  assert.throws(
    () =>
      validateContract({
        contractPath: 'tests/fixtures/delivery/contracts/empty-structure.json',
        briefPath: VALID_BRIEF,
        bindings,
      }),
    /structure_contract must be a non-empty array/,
  );
});

// Phase D review finding 2: a contract narrower than its brief's locales is
// how a two-locale brief could otherwise qualify on candidates for one
// locale -- refusing it here, at the earliest point a contract is read,
// closes the route at `run submit` as well as at `delivery validate`.
test('a contract whose locales do not cover its brief locales fails', () => {
  const bindings = loadBindings(BINDINGS);
  assert.throws(
    () =>
      validateContract({
        contractPath: 'tests/fixtures/delivery/contracts/narrower-than-brief.json',
        briefPath: VALID_BRIEF,
        bindings,
      }),
    /locales must be a superset of .* missing vi/,
  );
});

test('an invalid referenced brief fails contract validation too, not just a mismatched id', () => {
  const bindings = loadBindings(BINDINGS);
  assert.throws(
    () =>
      validateContract({
        contractPath: 'tests/fixtures/delivery/contracts/valid.json',
        briefPath: 'tests/fixtures/delivery/briefs/empty-evidence.json',
        bindings,
      }),
    /evidence_refs must be a non-empty array/,
  );
});

test('`wos contract validate` exits 0 on a valid contract', async () => {
  const { exitCode, stdout } = await captureStdout(() =>
    main([
      'contract',
      'validate',
      '--bindings',
      BINDINGS,
      '--brief',
      VALID_BRIEF,
      '--contract',
      'tests/fixtures/delivery/contracts/valid.json',
    ]),
  );
  assert.equal(exitCode, 0);
  const envelope = JSON.parse(stdout) as { verdict: string; meta: { contract: { briefId: string } } };
  assert.equal(envelope.verdict, 'OK');
  assert.equal(envelope.meta.contract.briefId, 'brief-payment-timeout-001');
});

test('`wos contract validate` exits 2 when brief_id does not match', async () => {
  const { exitCode, stdout } = await captureStdout(() =>
    main([
      'contract',
      'validate',
      '--bindings',
      BINDINGS,
      '--brief',
      VALID_BRIEF,
      '--contract',
      'tests/fixtures/delivery/contracts/brief-id-mismatch.json',
    ]),
  );
  assert.equal(exitCode, 2);
  const envelope = JSON.parse(stdout) as { verdict: string; meta: { message: string } };
  assert.equal(envelope.verdict, 'ERROR');
  assert.match(envelope.meta.message, /does not match/);
});
