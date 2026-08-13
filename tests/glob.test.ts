import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expandPattern, substituteLocale } from '../src/corpus/glob.ts';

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

test('sorts the full result across sibling directories, not just within one', () => {
  // '/' (0x2F) sorts after '-' (0x2D), so a naive per-directory sort groups
  // by parent and yields 'en' before 'en-GB' — the wrong, non-code-unit order.
  const root = mkdtempSync(join(tmpdir(), 'wos-glob-'));
  try {
    mkdirSync(join(root, 'locales', 'en-GB'), { recursive: true });
    mkdirSync(join(root, 'locales', 'en'), { recursive: true });
    writeFileSync(join(root, 'locales', 'en-GB', 'app.json'), '{}');
    writeFileSync(join(root, 'locales', 'en', 'app.json'), '{}');
    assert.deepEqual(expandPattern(root, 'locales/*/app.json'), [
      join(root, 'locales', 'en-GB', 'app.json'),
      join(root, 'locales', 'en', 'app.json'),
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('substituteLocale replaces every occurrence of {locale}', () => {
  assert.equal(substituteLocale('locales/{locale}/{locale}.json', 'en'), 'locales/en/en.json');
});

test('substituteLocale leaves a pattern with no placeholder unchanged', () => {
  assert.equal(substituteLocale('locales/en/app.json', 'vi'), 'locales/en/app.json');
});
