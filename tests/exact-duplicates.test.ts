// Exact duplicates are the cheapest consolidation a corpus offers: the same
// string already defined under several keys, so there is no canonical to
// choose and no judgement to make -- only a key to reuse. The report used to
// drop them, because a cluster whose variants all share one text has
// `distinctTexts < 2` and was skipped as having nothing to ratify. On the
// first real corpus this tool ever saw, that silently hid 17% of the keys.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIndex } from '../src/index/build.ts';
import { buildReport } from '../src/index/report.ts';
import { renderMarkdown } from '../src/index/markdown.ts';

const BINDINGS = 'tests/fixtures/exact-dup/writing/bindings.jsonc';
let dbPath = '';

before(() => {
  dbPath = join(mkdtempSync(join(tmpdir(), 'wos-exactdup-')), 'index.db');
  buildIndex({ bindingsPath: BINDINGS, dbPath });
});

after(() => rmSync(dbPath, { force: true }));

test('three keys sharing one English string are reported as one exact duplicate', () => {
  const { model } = buildReport(dbPath, BINDINGS, 0.6, 1);
  const cancel = model.exactDuplicates.find((d) => d.locale === 'en' && d.text === 'Cancel');
  assert.ok(cancel, 'expected the repeated "Cancel" string to be reported');
  assert.deepEqual(cancel.keys, [
    'dialog.confirm.cancel',
    'form.actions.cancel',
    'wizard.step.cancel',
  ]);
});

test('a duplicate in one locale is not assumed in the other', () => {
  const { model } = buildReport(dbPath, BINDINGS, 0.6, 1);
  // wizard.step.cancel says "Bỏ qua" in Vietnamese, so the VI group is a pair
  // even though the EN group of the same keys is a triple.
  const viCancel = model.exactDuplicates.find((d) => d.locale === 'vi' && d.text === 'Huỷ');
  assert.ok(viCancel);
  assert.deepEqual(viCancel.keys, ['dialog.confirm.cancel', 'form.actions.cancel']);
});

test('a string used once is never reported', () => {
  const { model } = buildReport(dbPath, BINDINGS, 0.6, 1);
  assert.ok(!model.exactDuplicates.some((d) => d.text === 'Settings'));
  assert.ok(!model.exactDuplicates.some((d) => d.text === 'Cài đặt'));
});

test('exact duplicates carry their own finding rule', () => {
  const { envelope } = buildReport(dbPath, BINDINGS, 0.6, 1);
  const rules = envelope.findings.map((f) => f.rule);
  assert.ok(rules.includes('corpus/exact-duplicate'));
  const finding = envelope.findings.find((f) => f.rule === 'corpus/exact-duplicate');
  assert.equal(finding?.severity, 'warn');
});

test('near-duplicates and exact duplicates are separate sections', () => {
  const { model } = buildReport(dbPath, BINDINGS, 0.6, 1);
  // errors.timeout / errors.timeoutRetry differ by a word, so they belong to
  // the near-duplicate table where a human picks a canonical -- not here.
  const texts = new Set(model.exactDuplicates.map((d) => d.text));
  assert.ok(!texts.has('The request timed out. Nothing was saved.'));
  assert.ok(model.nearDuplicates.length > 0, 'the fixture should still produce a near-duplicate');
});

test('output is deterministic and sorted', () => {
  const a = buildReport(dbPath, BINDINGS, 0.6, 1);
  const b = buildReport(dbPath, BINDINGS, 0.6, 1);
  assert.equal(JSON.stringify(a.model.exactDuplicates), JSON.stringify(b.model.exactDuplicates));
  const locales = a.model.exactDuplicates.map((d) => d.locale);
  assert.deepEqual(locales, [...locales].sort());
});

test('the markdown report leads with exact duplicates', () => {
  const { model } = buildReport(dbPath, BINDINGS, 0.6, 1);
  const md = renderMarkdown(model);
  const exactAt = md.indexOf('## Exact duplicates');
  const variantsAt = md.indexOf('## Term variants to ratify');
  assert.ok(exactAt > -1, 'markdown should have an exact-duplicates section');
  assert.ok(
    exactAt < variantsAt,
    'exact duplicates need no judgement, so they come before the table that does',
  );
  assert.ok(md.includes('Cancel'));
});
