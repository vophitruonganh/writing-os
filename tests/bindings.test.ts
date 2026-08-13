import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBindings } from '../src/config/bindings.ts';

const FIXTURE = 'tests/fixtures/corpus/writing/bindings.jsonc';

test('loads the fixture bindings', () => {
  const b = loadBindings(FIXTURE);
  assert.equal(b.product, 'fixture-product');
  assert.deepEqual(b.locales, ['en', 'vi']);
  assert.equal(b.i18n[0]!.format, 'nested-json');
  assert.equal(b.budgets.button, 25);
  assert.deepEqual(b.glossary.layers, []);
  assert.deepEqual(b.lint.severity, {});
  assert.equal(b.content.pack, null);
});

test('loads a glossary.layers array in order', () => {
  const b = loadBindings('tests/fixtures/newproduct/writing/bindings.jsonc');
  assert.deepEqual(b.glossary.layers, [
    '../../../knowledge/factory/glossary.jsonc',
    'writing/glossary.jsonc',
  ]);
});

test('rejects glossary.layers containing a non-string', () => {
  assert.throws(
    () => loadBindings('tests/fixtures/bad-bindings-glossary-layers.jsonc'),
    /glossary\.layers/,
  );
});

test('rejects bindings with no locales', () => {
  assert.throws(
    () => loadBindings('tests/fixtures/bad-bindings-no-locales.jsonc'),
    /locales/,
  );
});

test('rejects an unknown i18n format', () => {
  assert.throws(
    () => loadBindings('tests/fixtures/bad-bindings-format.jsonc'),
    /format/,
  );
});

test('rejects a budget value that is not a number', () => {
  assert.throws(
    () => loadBindings('tests/fixtures/bad-bindings-budget-string.jsonc'),
    /budgets\.button must be a number/,
  );
});

test('rejects a componentMap that is not an object', () => {
  assert.throws(
    () => loadBindings('tests/fixtures/bad-bindings-componentmap-array.jsonc'),
    /componentMap must be an object/,
  );
});

test('rejects a lint.severity value outside error, warn, off', () => {
  assert.throws(
    () => loadBindings('tests/fixtures/bad-bindings-lint-severity.jsonc'),
    /lint\.severity\.some\/rule must be one of error, warn, off/,
  );
});

test('loads a content.pack path', () => {
  const b = loadBindings('tests/fixtures/newproduct/writing/bindings.jsonc');
  assert.equal(b.content.pack, '../../../knowledge/factory/content.jsonc');
});

test('rejects a content.pack that is not a string', () => {
  assert.throws(
    () => loadBindings('tests/fixtures/bad-bindings-content-pack.jsonc'),
    /content\.pack must be a non-empty string/,
  );
});

test('keyNaming is null when the product has not configured it', () => {
  const b = loadBindings(FIXTURE);
  assert.equal(b.keyNaming, null);
});

test('loads a keyNaming pattern and slugMaxWords', () => {
  const b = loadBindings('tests/fixtures/delivery/writing/bindings.jsonc');
  assert.deepEqual(b.keyNaming, { pattern: '<domain>.<component>.<slug>', slugMaxWords: 4 });
});

test('rejects a keyNaming missing slugMaxWords', () => {
  assert.throws(
    () => loadBindings('tests/fixtures/bad-bindings-keynaming.jsonc'),
    /keyNaming\.slugMaxWords must be a positive integer/,
  );
});
