import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runLint } from '../src/lint/run.ts';
import type { Finding } from '../src/envelope.ts';

const DIRTY_BINDINGS = 'tests/fixtures/dirty/writing/bindings.jsonc';
const NEWPRODUCT_BINDINGS = 'tests/fixtures/newproduct/writing/bindings.jsonc';
const LOCALE_REGION_BINDINGS = 'tests/fixtures/locale-region/writing/bindings.jsonc';

// Same pattern as tests/rules-i18n.test.ts and tests/rules-term.test.ts:
// filter to one rule's findings so this file does not have to know about the
// rest of the registry.
function findingsFor(bindingsPath: string, ruleId: string): Finding[] {
  const { envelope } = runLint({ bindingsPath });
  return envelope.findings.filter((f) => f.rule === ruleId);
}

test('style/en/sentence-case-button: "Save Changes" fires -- a capitalised word after the first', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'style/en/sentence-case-button');
  const forKey = findings.filter((f) => f.key === 'style.sentenceCase');
  assert.equal(forKey.length, 1);
  assert.equal(forKey[0]!.locale, 'en');
  assert.equal(forKey[0]!.data?.word, 'Changes');
});

test('style/en/sentence-case-button: "Save changes" passes -- only the first word is capitalised', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'style/en/sentence-case-button');
  assert.deepEqual(
    findings.filter((f) => f.key === 'style.sentenceCaseClean'),
    [],
  );
});

test('style/en/sentence-case-button: "Export to PDF" passes -- an all-caps word is an acronym, not a violation', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'style/en/sentence-case-button');
  assert.deepEqual(
    findings.filter((f) => f.key === 'style.acronym'),
    [],
  );
});

test('style/en/sentence-case-button: "Save {count} items" passes -- the placeholder is not a word to judge', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'style/en/sentence-case-button');
  assert.deepEqual(
    findings.filter((f) => f.key === 'style.placeholder'),
    [],
  );
});

test('style/en/punctuation-button: "Save changes." fires -- a button-like string ending with a period', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'style/en/punctuation-button');
  const forKey = findings.filter((f) => f.key === 'style.punctuation');
  assert.equal(forKey.length, 1);
  assert.equal(forKey[0]!.locale, 'en');
});

test('style/en/punctuation-button: "Save changes" (no trailing period) passes', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'style/en/punctuation-button');
  assert.deepEqual(
    findings.filter((f) => f.key === 'style.sentenceCaseClean'),
    [],
  );
});

test('style/en rules: a VI string on a button-like component is untouched by both rules', () => {
  // "Xóa Ngay" would trip sentence-case-button (a capitalised word after the
  // first) if the locale gate were missing -- this is the case that proves
  // the gate is actually applied, not merely that Vietnamese text happens
  // not to trigger the heuristic.
  const sentenceCase = findingsFor(DIRTY_BINDINGS, 'style/en/sentence-case-button');
  const punctuation = findingsFor(DIRTY_BINDINGS, 'style/en/punctuation-button');
  assert.deepEqual(
    sentenceCase.filter((f) => f.key === 'style.localeGuard'),
    [],
  );
  assert.deepEqual(
    punctuation.filter((f) => f.key === 'style.localeGuard'),
    [],
  );
});

test('style/en rules: the new-product fixture (clean corpus) produces no findings', () => {
  assert.deepEqual(findingsFor(NEWPRODUCT_BINDINGS, 'style/en/sentence-case-button'), []);
  assert.deepEqual(findingsFor(NEWPRODUCT_BINDINGS, 'style/en/punctuation-button'), []);
});

test('style/en rules: a region-qualified locale (en-US) still trips both rules -- an exact compare against "en" must not lose the whole rule family', () => {
  const sentenceCase = findingsFor(LOCALE_REGION_BINDINGS, 'style/en/sentence-case-button');
  const punctuation = findingsFor(LOCALE_REGION_BINDINGS, 'style/en/punctuation-button');
  assert.equal(sentenceCase.filter((f) => f.key === 'style.titleCase').length, 1);
  assert.equal(punctuation.filter((f) => f.key === 'style.period').length, 1);
});

test('style/en rules: "Save {count, plural, one {Delete item} other {Delete items}}" passes -- casing inside an ICU sub-pattern is not judged', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'style/en/sentence-case-button');
  assert.deepEqual(
    findings.filter((f) => f.key === 'style.icuButton'),
    [],
  );
});
