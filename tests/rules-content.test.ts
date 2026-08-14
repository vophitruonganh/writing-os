import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runLint } from '../src/lint/run.ts';
import { loadContentPack } from '../src/lint/rules/content.ts';
import type { Bindings } from '../src/config/bindings.ts';
import type { Finding } from '../src/envelope.ts';

const DIRTY_BINDINGS = 'tests/fixtures/dirty/writing/bindings.jsonc';
const NEWPRODUCT_BINDINGS = 'tests/fixtures/newproduct/writing/bindings.jsonc';

// Same pattern as tests/rules-i18n.test.ts: filter to one rule's findings so
// this file does not have to know about the rest of the registry.
function findingsFor(bindingsPath: string, ruleId: string): Finding[] {
  const { envelope } = runLint({ bindingsPath });
  return envelope.findings.filter((f) => f.rule === ruleId);
}

test('content/placeholder: an alphanumeric marker fires as its own word', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'content/placeholder');
  const forKey = findings.filter((f) => f.key === 'content.placeholderTodo');
  assert.equal(forKey.length, 1);
  assert.equal(forKey[0]!.data?.marker, 'TODO');
});

test('content/placeholder: an alphanumeric marker does not fire as a substring of a longer word', () => {
  // "xxx" must not fire inside "xxxlarge" -- matching is word-boundary aware,
  // not substring, for alphanumeric markers.
  const findings = findingsFor(DIRTY_BINDINGS, 'content/placeholder');
  assert.deepEqual(
    findings.filter((f) => f.key === 'content.placeholderSubstring'),
    [],
  );
});

test('content/placeholder: the same alphanumeric marker fires when it is its own word', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'content/placeholder');
  const forKey = findings.filter((f) => f.key === 'content.placeholderXxx');
  assert.equal(forKey.length, 1);
  assert.equal(forKey[0]!.data?.marker, 'xxx');
});

test('content/placeholder: a bracketed marker matches literally', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'content/placeholder');
  const forKey = findings.filter((f) => f.key === 'content.placeholderBracket');
  assert.equal(forKey.length, 1);
  assert.equal(forKey[0]!.data?.marker, '[placeholder]');
});

test('content/placeholder: the bracketed marker does not fire on the bare word without brackets', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'content/placeholder');
  assert.deepEqual(
    findings.filter((f) => f.key === 'content.placeholderWordOnly'),
    [],
  );
});

test('content/placeholder: clean text produces no finding', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'content/placeholder');
  assert.deepEqual(
    findings.filter((f) => f.key === 'content.clean'),
    [],
  );
});

test('content/banned-phrase: a banned phrase for the string\'s locale fires', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'content/banned-phrase');
  const forKey = findings.filter((f) => f.key === 'content.bannedPhrase');
  assert.equal(forKey.length, 1);
  assert.equal(forKey[0]!.locale, 'en');
});

test('content/banned-phrase: clean text produces no finding', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'content/banned-phrase');
  assert.deepEqual(
    findings.filter((f) => f.key === 'content.clean'),
    [],
  );
});

test('content rules: the new-product fixture (clean corpus, factory pack wired in) produces no findings', () => {
  assert.deepEqual(findingsFor(NEWPRODUCT_BINDINGS, 'content/placeholder'), []);
  assert.deepEqual(findingsFor(NEWPRODUCT_BINDINGS, 'content/banned-phrase'), []);
});

// --- content pack loading errors -------------------------------------------
//
// Exercised directly against loadContentPack, the same way
// tests/glossary-compile.test.ts calls compileGlossary against a
// hand-built Bindings rather than routing every case through a full
// on-disk product and runLint.

function makeBindings(root: string, pack: string | null): Bindings {
  return {
    product: 'test-product',
    locales: ['en', 'vi'],
    i18n: [{ path: 'locales/{locale}/*.json', format: 'nested-json' }],
    componentMap: {},
    budgets: {},
    glossary: { layers: [], componentTags: {} },
    lint: { severity: {} },
    content: { pack },
    placeholders: { optionalIn: {} },
    soul: null,
    toneMatrix: null,
    evidenceRefPatterns: [],
    keyNaming: null,
    ledger: null,
    root,
  };
}

test('a content.pack path that does not exist raises InputError naming the path', () => {
  const bindings = makeBindings('tests/fixtures/content-pack', 'does-not-exist.jsonc');
  assert.throws(() => loadContentPack(bindings), /content pack.*does-not-exist\.jsonc/);
});

test('a content.pack whose JSON is malformed raises InputError naming the file', () => {
  const bindings = makeBindings('tests/fixtures/content-pack', 'malformed.jsonc');
  assert.throws(() => loadContentPack(bindings), /malformed\.jsonc/);
});

test('a content.pack with a misspelled field ("placeholderMarker" for "placeholderMarkers") raises InputError naming the field, instead of silently compiling to an empty section', () => {
  const bindings = makeBindings('tests/fixtures/content-pack', 'unknown-field.jsonc');
  assert.throws(
    () => loadContentPack(bindings),
    /unknown-field\.jsonc: unrecognised field "placeholderMarker"/,
  );
});

test('no content.pack configured yields an empty pack rather than throwing', () => {
  const bindings = makeBindings('tests/fixtures/content-pack', null);
  assert.deepEqual(loadContentPack(bindings), {
    placeholderMarkers: [],
    bannedPhrases: {},
    styleGroups: {},
  });
});
