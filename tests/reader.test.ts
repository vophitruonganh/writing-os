import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBindings } from '../src/config/bindings.ts';
import { readCorpus } from '../src/corpus/reader.ts';

test('reads both locales from the fixture corpus', () => {
  const records = readCorpus(loadBindings('tests/fixtures/corpus/writing/bindings.jsonc'));
  const locales = [...new Set(records.map((r) => r.locale))].sort();
  assert.deepEqual(locales, ['en', 'vi']);
  assert.equal(records.length, 21);
});

test('records are sorted by locale then file then key, byte order not locale-aware collation', () => {
  const records = readCorpus(loadBindings('tests/fixtures/corpus/writing/bindings.jsonc'));
  const actual = records.map((r) => `${r.locale}:${r.file}:${r.key}`);
  assert.deepEqual(actual, [
    'en:locales/en/app.json:auth.logOutButton',
    'en:locales/en/app.json:auth.sessionExpired',
    'en:locales/en/app.json:auth.signOut',
    'en:locales/en/app.json:auth.signOutConfirm',
    'en:locales/en/app.json:cart.count',
    'en:locales/en/app.json:cart.cta.checkout',
    'en:locales/en/app.json:errors.timeout',
    'en:locales/en/app.json:errors.timeoutRetry',
    'en:locales/en/app.json:errors.unknown',
    'en:locales/en/app.json:onboarding.skip',
    'en:locales/en/app.json:onboarding.welcome',
    'vi:locales/vi/app.json:auth.logOutButton',
    'vi:locales/vi/app.json:auth.sessionExpired',
    'vi:locales/vi/app.json:auth.signOut',
    'vi:locales/vi/app.json:auth.signOutConfirm',
    'vi:locales/vi/app.json:cart.count',
    'vi:locales/vi/app.json:cart.cta.checkout',
    'vi:locales/vi/app.json:errors.timeout',
    'vi:locales/vi/app.json:errors.timeoutRetry',
    'vi:locales/vi/app.json:errors.unknown',
    'vi:locales/vi/app.json:onboarding.welcome',
  ]);
});

test('every record carries the product name from bindings', () => {
  const records = readCorpus(loadBindings('tests/fixtures/corpus/writing/bindings.jsonc'));
  assert.ok(records.every((r) => r.product === 'fixture-product'));
});

test('rejects an i18n path pattern containing **', () => {
  assert.throws(
    () => readCorpus(loadBindings('tests/fixtures/corpus/writing/bindings-double-star.jsonc')),
    /\*\*/,
  );
});

test('rejects an i18n path with no {locale} placeholder when multiple locales are configured', () => {
  assert.throws(
    () => readCorpus(loadBindings('tests/fixtures/corpus/writing/bindings-no-placeholder.jsonc')),
    /\{locale\}/,
  );
});

test('rejects a corpus file that cannot be parsed as JSON', () => {
  assert.throws(
    () => readCorpus(loadBindings('tests/fixtures/corpus/writing/bindings-malformed.jsonc')),
    /cannot parse/,
  );
});

test('rejects an i18n path that matches no files instead of reading as an empty corpus', () => {
  assert.throws(
    () => readCorpus(loadBindings('tests/fixtures/corpus/writing/bindings-typo-path.jsonc')),
    /i18n source matched no files: loclaes\/\{locale\}\/\*\.json/,
  );
});

test('the new-product fixture has a non-empty, real corpus', () => {
  const records = readCorpus(loadBindings('tests/fixtures/newproduct/writing/bindings.jsonc'));
  assert.ok(records.length > 0, 'the DoD fixture must not pass vacuously on zero strings');
});
