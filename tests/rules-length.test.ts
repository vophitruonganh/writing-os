import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runLint } from '../src/lint/run.ts';
import type { Finding } from '../src/envelope.ts';

const DIRTY_BINDINGS = 'tests/fixtures/dirty/writing/bindings.jsonc';
const NEWPRODUCT_BINDINGS = 'tests/fixtures/newproduct/writing/bindings.jsonc';

// Same pattern as tests/rules-i18n.test.ts: filter to one rule's findings so
// this file does not have to know about the rest of the registry.
function findingsFor(bindingsPath: string, ruleId: string): Finding[] {
  const { envelope } = runLint({ bindingsPath });
  return envelope.findings.filter((f) => f.rule === ruleId);
}

test('length/over-budget: text exceeding the budget for its component type fires', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'length/over-budget');
  const forKey = findings.filter((f) => f.key === 'length.overBudget' && f.locale === 'en');
  assert.equal(forKey.length, 1);
  assert.equal(forKey[0]!.data?.componentType, 'label');
  assert.equal(forKey[0]!.data?.budget, 15);
});

test('length/over-budget: both locales of an over-budget key fire independently', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'length/over-budget');
  const forKey = findings.filter((f) => f.key === 'length.overBudget');
  assert.deepEqual(
    forKey.map((f) => f.locale).sort(),
    ['en', 'vi'],
  );
});

test('length/over-budget: text within budget produces no finding', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'length/over-budget');
  assert.deepEqual(
    findings.filter((f) => f.key === 'length.withinBudget'),
    [],
  );
});

test('length/over-budget: NFC-normalised code-point count is measured, not the pre-normalisation length (regression guard)', () => {
  // tests/fixtures/dirty/locales/vi/app.json stores this string in NFD form:
  // 17 code points as authored, 13 once normalised to NFC. Budget is 15, so
  // only the NFC count keeps this under budget. If a rule ever reintroduced
  // `.length` (UTF-16 code units) or read pre-normalisation text, this key
  // would flip to a false over-budget finding -- the same class of bug spec
  // §4.7 already names for index/build.ts.
  const findings = findingsFor(DIRTY_BINDINGS, 'length/over-budget');
  assert.deepEqual(
    findings.filter((f) => f.key === 'length.nfdRegression'),
    [],
  );
});

test('length/over-budget: a key whose component type resolves to null is never budget-checked', () => {
  // i18n.enOnly is 33 characters -- well over the "label" budget of 15 -- but
  // componentMap only matches "length.*", so this key's componentType is
  // null and must be exempt rather than falling back to some default budget.
  const findings = findingsFor(DIRTY_BINDINGS, 'length/over-budget');
  assert.deepEqual(
    findings.filter((f) => f.key!.startsWith('i18n.')),
    [],
  );
});

test('length/over-budget: the new-product fixture (every string within its budget) produces no findings', () => {
  assert.deepEqual(findingsFor(NEWPRODUCT_BINDINGS, 'length/over-budget'), []);
});
