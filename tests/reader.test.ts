import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBindings } from '../src/config/bindings.ts';
import { readCorpus } from '../src/corpus/reader.ts';

test('reads both locales from the fixture corpus', () => {
  const records = readCorpus(loadBindings('tests/fixtures/corpus/writing/bindings.jsonc'));
  const locales = [...new Set(records.map((r) => r.locale))].sort();
  assert.deepEqual(locales, ['en', 'vi']);
  assert.ok(records.length >= 12);
});

test('records are sorted by locale then file then key', () => {
  const records = readCorpus(loadBindings('tests/fixtures/corpus/writing/bindings.jsonc'));
  const sorted = [...records].sort((a, b) =>
    a.locale.localeCompare(b.locale) || a.file.localeCompare(b.file) || a.key.localeCompare(b.key),
  );
  assert.deepEqual(records, sorted);
});

test('every record carries the product name from bindings', () => {
  const records = readCorpus(loadBindings('tests/fixtures/corpus/writing/bindings.jsonc'));
  assert.ok(records.every((r) => r.product === 'fixture-product'));
});
