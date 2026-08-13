import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runLint } from '../src/lint/run.ts';
import type { Finding } from '../src/envelope.ts';

const DIRTY_BINDINGS = 'tests/fixtures/dirty/writing/bindings.jsonc';
const NEWPRODUCT_BINDINGS = 'tests/fixtures/newproduct/writing/bindings.jsonc';
const DUPLICATE_KEY_BINDINGS = 'tests/fixtures/duplicate-key/writing/bindings.jsonc';

// Filters to one rule's findings so a test does not have to know about the
// rest of the registry -- later Phase B tasks add more rules to the same
// dirty fixture, and this file must keep passing unchanged when they do.
function findingsFor(bindingsPath: string, ruleId: string): Finding[] {
  const { envelope } = runLint({ bindingsPath });
  return envelope.findings.filter((f) => f.rule === ruleId);
}

test('i18n/missing-locale: a key present only in English fires once, naming the missing locale', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'i18n/missing-locale');
  const forKey = findings.filter((f) => f.key === 'i18n.enOnly');
  assert.equal(forKey.length, 1);
  assert.equal(forKey[0]!.locale, 'vi');
});

test('i18n/missing-locale: a complete corpus (new-product fixture) produces no findings', () => {
  assert.deepEqual(findingsFor(NEWPRODUCT_BINDINGS, 'i18n/missing-locale'), []);
});

test('i18n/missing-variable: {count} present in en but absent from vi fires once, naming the variable', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'i18n/missing-variable');
  const forKey = findings.filter((f) => f.key === 'i18n.missingVariable');
  assert.equal(forKey.length, 1);
  assert.equal(forKey[0]!.locale, 'vi');
  assert.equal(forKey[0]!.data?.variable, '{count}');
});

test('i18n/missing-variable: the same placeholder present in both locales produces no finding', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'i18n/missing-variable');
  assert.deepEqual(
    findings.filter((f) => f.key === 'i18n.sharedVariable'),
    [],
  );
});

test('i18n/missing-variable: presence not arity -- twice in one locale, once in the other, does not fire', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'i18n/missing-variable');
  assert.deepEqual(
    findings.filter((f) => f.key === 'i18n.doubleVariable'),
    [],
  );
});

test('i18n/missing-variable: an ICU plural placeholder present in en but absent from vi fires once for the variable, not for its sub-pattern literals', () => {
  // en: "Save {count, plural, one {Item} other {Items}}", vi: "Lưu" -- a
  // regex that cannot see the ICU construct as a whole matches "{Item}" and
  // "{Items}" as if they were their own placeholders and reports two bogus
  // findings on top of (or instead of) the real one on {count}.
  const findings = findingsFor(DIRTY_BINDINGS, 'i18n/missing-variable');
  const forKey = findings.filter((f) => f.key === 'i18n.icuParity');
  assert.equal(forKey.length, 1);
  assert.equal(forKey[0]!.data?.variable, '{count}');
});

test('i18n/missing-variable: a dotted placeholder name ({user.name}) is recognised, not silently missed', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'i18n/missing-variable');
  const forKey = findings.filter((f) => f.key === 'i18n.dottedVariable');
  assert.equal(forKey.length, 1);
  assert.equal(forKey[0]!.data?.variable, '{user.name}');
});

test('i18n/missing-variable: the new-product fixture\'s ICU pair (parity held in both locales) produces no findings', () => {
  const findings = findingsFor(NEWPRODUCT_BINDINGS, 'i18n/missing-variable');
  assert.deepEqual(
    findings.filter((f) => f.key === 'notifications.unreadCount'),
    [],
  );
});

test('i18n/concatenation-trap: a trailing space fires', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'i18n/concatenation-trap');
  const forKey = findings.filter((f) => f.key === 'i18n.trailingSpace' && f.locale === 'en');
  assert.equal(forKey.length, 1);
});

test('i18n/concatenation-trap: a trailing colon fires', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'i18n/concatenation-trap');
  const forKey = findings.filter((f) => f.key === 'i18n.trailingColon' && f.locale === 'en');
  assert.equal(forKey.length, 1);
});

test('i18n/concatenation-trap: a normal sentence ending in a period does not fire', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'i18n/concatenation-trap');
  assert.deepEqual(
    findings.filter((f) => f.key === 'i18n.endsWithPeriod'),
    [],
  );
});

test('i18n/concatenation-trap: a normal sentence ending in a question mark does not fire', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'i18n/concatenation-trap');
  assert.deepEqual(
    findings.filter((f) => f.key === 'i18n.endsWithQuestion'),
    [],
  );
});

test('i18n/duplicate-key: the same key defined in two files for one locale fires, naming both files', () => {
  // locales/en/a.json and locales/en/b.json both define shared.msg -- the
  // i18n glob legitimately matches both, so this is not a config error, but
  // it must not resolve silently by last-file-wins either.
  const findings = findingsFor(DUPLICATE_KEY_BINDINGS, 'i18n/duplicate-key');
  const forKey = findings.filter((f) => f.key === 'shared.msg');
  assert.equal(forKey.length, 1);
  assert.equal(forKey[0]!.locale, 'en');
  assert.deepEqual(forKey[0]!.data?.files, ['locales/en/a.json', 'locales/en/b.json']);
});

test('i18n/duplicate-key: a key defined in exactly one file per locale produces no findings', () => {
  assert.deepEqual(findingsFor(NEWPRODUCT_BINDINGS, 'i18n/duplicate-key'), []);
  assert.deepEqual(findingsFor(DIRTY_BINDINGS, 'i18n/duplicate-key'), []);
});
