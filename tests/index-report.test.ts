import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIndex } from '../src/index/build.ts';
import { buildReport } from '../src/index/report.ts';

const BINDINGS = 'tests/fixtures/corpus/writing/bindings.jsonc';
let dbPath = '';

before(() => {
  dbPath = join(mkdtempSync(join(tmpdir(), 'wos-')), 'corpus.db');
  buildIndex({ bindingsPath: BINDINGS, dbPath });
});

after(() => rmSync(dbPath, { force: true }));

test('finds the near-duplicate timeout pair in both locales', () => {
  const { model } = buildReport(dbPath, BINDINGS, 0.6, 1);
  const keysPerCluster = model.nearDuplicates.map((c) => c.variants.map((v) => v.key).sort());
  assert.ok(
    keysPerCluster.some((keys) => keys.join(',') === 'errors.timeout,errors.timeoutRetry'),
  );
});

test('reports onboarding.skip as missing from vi', () => {
  const { model } = buildReport(dbPath, BINDINGS, 0.6, 1);
  const entry = model.missingLocale.find((m) => m.key === 'onboarding.skip');
  assert.ok(entry);
  assert.deepEqual(entry.missingIn, ['vi']);
});

test('reports the {count} placeholder missing from vi', () => {
  const { model } = buildReport(dbPath, BINDINGS, 0.6, 1);
  const entry = model.missingVariables.find((m) => m.key === 'cart.count');
  assert.ok(entry);
  assert.equal(entry.variable, '{count}');
  assert.equal(entry.missingIn, 'vi');
});

test('flags the over-budget checkout button in both locales', () => {
  const { model } = buildReport(dbPath, BINDINGS, 0.6, 1);
  const outliers = model.lengthOutliers.filter((o) => o.key === 'cart.cta.checkout');
  assert.equal(outliers.length, 2);
  assert.ok(outliers.every((o) => o.charLen > o.budget));
});

test('the envelope carries one finding per reported item', () => {
  const { envelope, model } = buildReport(dbPath, BINDINGS, 0.6, 1);
  const expected =
    model.nearDuplicates.length +
    model.missingLocale.length +
    model.missingVariables.length +
    model.lengthOutliers.length;
  assert.equal(envelope.findings.length, expected);
  assert.equal(envelope.verdict, 'FINDINGS');
});

test('two runs over the same database produce identical output', () => {
  const a = buildReport(dbPath, BINDINGS, 0.6, 1);
  const b = buildReport(dbPath, BINDINGS, 0.6, 1);
  assert.equal(JSON.stringify(a.model), JSON.stringify(b.model));
});
