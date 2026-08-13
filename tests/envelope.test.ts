import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnvelope } from '../src/envelope.ts';

test('makeEnvelope defaults to OK with no findings', () => {
  const e = makeEnvelope('index build', [], { files: 3 });
  assert.equal(e.command, 'index build');
  assert.equal(e.verdict, 'OK');
  assert.deepEqual(e.findings, []);
  assert.deepEqual(e.meta, { files: 3 });
});

test('makeEnvelope reports FINDINGS when findings exist', () => {
  const e = makeEnvelope('index report', [
    { rule: 'corpus/near-duplicate', severity: 'warn', message: 'x' },
  ], {});
  assert.equal(e.verdict, 'FINDINGS');
});

test('makeEnvelope serialises to stable JSON key order', () => {
  const e = makeEnvelope('index build', [], {});
  assert.equal(Object.keys(e).join(','), 'command,verdict,findings,meta');
});
