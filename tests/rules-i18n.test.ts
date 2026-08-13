import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runLint } from '../src/lint/run.ts';
import type { Finding } from '../src/envelope.ts';

const DIRTY_BINDINGS = 'tests/fixtures/dirty/writing/bindings.jsonc';
const NEWPRODUCT_BINDINGS = 'tests/fixtures/newproduct/writing/bindings.jsonc';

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
