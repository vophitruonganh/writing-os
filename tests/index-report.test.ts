import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIndex } from '../src/index/build.ts';
import { buildMergedIndex } from '../src/index/merge.ts';
import { buildReport } from '../src/index/report.ts';
import { InputError } from '../src/errors.ts';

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
    model.exactDuplicates.length +
    model.nearDuplicates.length +
    model.oversizedClusters.length +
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

test('the default cluster cap leaves the fixture clusters in the main table', () => {
  const { model } = buildReport(dbPath, BINDINGS, 0.6, 1);
  assert.deepEqual(model.oversizedClusters, []);
  assert.ok(model.nearDuplicates.length > 0);
});

test('a cluster above the cap moves out of the main table without being dropped', () => {
  const capped = buildReport(dbPath, BINDINGS, 0.6, 1, 1);
  const uncapped = buildReport(dbPath, BINDINGS, 0.6, 1, 8);
  assert.equal(capped.model.nearDuplicates.length, 0);
  assert.equal(capped.model.oversizedClusters.length, uncapped.model.nearDuplicates.length);
  assert.ok(capped.model.oversizedClusters.every((c) => c.size === 2));
});

test('an oversized cluster keeps every key sorted plus a bounded sample', () => {
  const { model } = buildReport(dbPath, BINDINGS, 0.6, 1, 1);
  const cluster = model.oversizedClusters.find((c) => c.locale === 'en');
  assert.ok(cluster);
  assert.deepEqual(cluster.keys, ['errors.timeout', 'errors.timeoutRetry']);
  assert.equal(cluster.distinctTexts, 2);
  assert.ok(cluster.sample.length <= 3);
  assert.ok(cluster.sample.length > 0);
});

test('oversized clusters get their own finding rule and vacate the near-duplicate rule', () => {
  const { envelope } = buildReport(dbPath, BINDINGS, 0.6, 1, 1);
  const rules = envelope.findings.map((f) => f.rule);
  assert.ok(rules.includes('corpus/oversized-cluster'));
  assert.ok(!rules.includes('corpus/near-duplicate'));
});

test('rejects a cluster cap that is not a positive integer', () => {
  for (const bad of [0, -1, 2.5, Number.NaN]) {
    assert.throws(() => buildReport(dbPath, BINDINGS, 0.6, 1, bad), /max cluster size/);
  }
});

// Regression: buildReport keyed every lookup on `key` alone, so a merged
// multi-product index (src/index/merge.ts, spec §7.2) silently dropped real
// findings whenever two products shared a key -- e.g. a key missing a
// locale in one product was masked by the same key having every locale in
// the other. Refusing outright is safer than reporting a wrong answer.
test('refuses to report over a merged multi-product index', () => {
  const mergedPath = join(mkdtempSync(join(tmpdir(), 'wos-report-merged-')), 'merged.db');
  buildMergedIndex({
    bindingsPaths: [
      'tests/fixtures/newproduct/writing/bindings.jsonc',
      'tests/fixtures/product-b/writing/bindings.jsonc',
    ],
    dbPath: mergedPath,
  });
  assert.throws(
    () => buildReport(mergedPath, 'tests/fixtures/newproduct/writing/bindings.jsonc', 0.6, 1),
    (error: unknown) => error instanceof InputError && /merged multi-product index/.test(error.message),
  );
});
