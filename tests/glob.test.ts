import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expandPattern } from '../src/corpus/glob.ts';

const ROOT = 'tests/fixtures/corpus';

test('expands a wildcard basename into sorted file paths', () => {
  const files = expandPattern(ROOT, 'locales/en/*.json');
  assert.deepEqual(files, ['tests/fixtures/corpus/locales/en/app.json']);
});

test('returns empty for a directory that does not exist', () => {
  assert.deepEqual(expandPattern(ROOT, 'nope/*.json'), []);
});

test('matches literal segments exactly', () => {
  assert.deepEqual(expandPattern(ROOT, 'locales/e*/app.json'), [
    'tests/fixtures/corpus/locales/en/app.json',
  ]);
});
