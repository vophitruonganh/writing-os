import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBindings, type Bindings } from '../src/config/bindings.ts';
import { compileGlossary, glossaryHash } from '../src/glossary/compile.ts';

const NEWPRODUCT_BINDINGS = 'tests/fixtures/newproduct/writing/bindings.jsonc';
const FACTORY_LAYER = '../../../knowledge/factory/glossary.jsonc';

function makeBindings(root: string, layers: string[]): Bindings {
  return {
    product: 'test-product',
    locales: ['en', 'vi'],
    i18n: [{ path: 'locales/{locale}/*.json', format: 'nested-json' }],
    componentMap: {},
    budgets: {},
    glossary: { layers, componentTags: {} },
    lint: { severity: {} },
    content: { pack: null },
    placeholders: { optionalIn: {} },
    soul: null,
    toneMatrix: null,
    evidenceRefPatterns: [],
    keyNaming: null,
    ledger: null,
    root,
  };
}

test('a single layer compiles to its own terms, sorted by id regardless of file order', () => {
  // knowledge/factory/glossary.jsonc lists sign-out before cancel before
  // confirm; the compiled output must come back alphabetical.
  const glossary = compileGlossary(makeBindings('knowledge/factory', ['glossary.jsonc']));
  assert.deepEqual(
    glossary.terms.map((t) => t.id),
    ['cancel', 'confirm', 'sign-out'],
  );
});

test('a later layer overrides one locale of canonical while leaving the other intact, with per-field provenance', () => {
  const bindings = loadBindings(NEWPRODUCT_BINDINGS);
  const glossary = compileGlossary(bindings);
  const signOut = glossary.terms.find((t) => t.id === 'sign-out');
  assert.ok(signOut, 'expected a sign-out term in the compiled glossary');
  assert.equal(signOut!.canonical.en, 'Sign out');
  assert.equal(signOut!.canonical.vi, 'Đăng xuất');
  assert.equal(signOut!.provenance['canonical.en'], FACTORY_LAYER);
  assert.equal(signOut!.provenance['canonical.vi'], 'writing/glossary.jsonc');
});

test('a later layer replaces forbidden.vi instead of unioning it', () => {
  const bindings = loadBindings(NEWPRODUCT_BINDINGS);
  const glossary = compileGlossary(bindings);
  const signOut = glossary.terms.find((t) => t.id === 'sign-out');
  assert.ok(signOut);
  // The factory layer forbids "Log out"; the product layer replaces that
  // list wholesale with ["Thoát"] rather than adding to it.
  assert.deepEqual(signOut!.forbidden.vi, ['Thoát']);
});

test('a term present only in a later layer is added, not dropped', () => {
  const bindings = loadBindings(NEWPRODUCT_BINDINGS);
  const glossary = compileGlossary(bindings);
  const checkout = glossary.terms.find((t) => t.id === 'checkout');
  assert.ok(checkout, 'expected checkout, which only the product layer defines');
  assert.equal(checkout!.canonical.vi, 'Thanh toán');
});

test('hash is identical across two compiles of the same layers', () => {
  const bindings = loadBindings(NEWPRODUCT_BINDINGS);
  const first = compileGlossary(bindings);
  const second = compileGlossary(bindings);
  assert.equal(first.hash, second.hash);
});

test('hash changes on semantic edits but not on a note-only edit', () => {
  const noteA = compileGlossary(makeBindings('tests/fixtures/glossary', ['hash-note-a.jsonc']));
  const noteB = compileGlossary(makeBindings('tests/fixtures/glossary', ['hash-note-b.jsonc']));
  const canonicalChanged = compileGlossary(
    makeBindings('tests/fixtures/glossary', ['hash-canonical-changed.jsonc']),
  );
  assert.equal(noteA.hash, noteB.hash, 'a note-only edit must not change the hash');
  assert.notEqual(noteA.hash, canonicalChanged.hash, 'a canonical edit must change the hash');
  assert.equal(noteA.hash, glossaryHash(noteA.terms));
});

test('a layer path that does not exist raises InputError naming the path', () => {
  assert.throws(
    () => compileGlossary(makeBindings('tests/fixtures/glossary', ['does-not-exist.jsonc'])),
    /does-not-exist\.jsonc/,
  );
});

test('a layer whose JSON is malformed raises InputError naming the file', () => {
  assert.throws(
    () => compileGlossary(makeBindings('tests/fixtures/glossary', ['malformed.jsonc'])),
    /malformed\.jsonc/,
  );
});

test('a term with an empty id raises InputError', () => {
  assert.throws(
    () => compileGlossary(makeBindings('tests/fixtures/glossary', ['empty-id.jsonc'])),
    /id/,
  );
});

test('two terms with the same id within one layer raise InputError', () => {
  assert.throws(
    () => compileGlossary(makeBindings('tests/fixtures/glossary', ['duplicate-id.jsonc'])),
    /dup-term/,
  );
});

test('a forbidden value that is a string instead of an array raises InputError', () => {
  assert.throws(
    () => compileGlossary(makeBindings('tests/fixtures/glossary', ['forbidden-not-array.jsonc'])),
    /sign-out\.forbidden\.en must be an array of non-empty strings/,
  );
});

test('a canonical value that is a string instead of a locale map raises InputError', () => {
  assert.throws(
    () => compileGlossary(makeBindings('tests/fixtures/glossary', ['canonical-not-object.jsonc'])),
    /sign-out\.canonical must be an object of locale -> string/,
  );
});

test('a term authored in NFD (decomposed Unicode) compiles to the same canonical/forbidden values as its NFC-authored twin', () => {
  // The values are byte-identical text authored two ways -- a base letter
  // plus combining diacritic (NFD) versus a precomposed code point (NFC), as
  // a macOS filesystem round-trip or some editors can produce. Without
  // compile-time normalisation, mergeTerm would carry the NFD bytes straight
  // through, and term.ts's plain toLowerCase() comparison against
  // NFC-normalised corpus text (src/lint/run.ts) would never match.
  const nfd = compileGlossary(makeBindings('tests/fixtures/glossary', ['nfd-terms.jsonc']));
  const nfc = compileGlossary(makeBindings('tests/fixtures/glossary', ['nfc-terms.jsonc']));
  const nfdTerm = nfd.terms.find((t) => t.id === 'delete-nfd');
  const nfcTerm = nfc.terms.find((t) => t.id === 'delete-nfd');
  assert.ok(nfdTerm && nfcTerm);
  assert.equal(nfdTerm!.canonical.vi, nfcTerm!.canonical.vi);
  assert.deepEqual(nfdTerm!.forbidden.vi, nfcTerm!.forbidden.vi);
  assert.equal(nfdTerm!.canonical.vi, nfdTerm!.canonical.vi!.normalize('NFC'));
});

test('a null entry in a glossary layer array raises InputError naming the file and index', () => {
  assert.throws(
    () => compileGlossary(makeBindings('tests/fixtures/glossary', ['null-entry.jsonc'])),
    /null-entry\.jsonc: glossary layer entry 0 must be an object/,
  );
});

test('a misspelled term field ("forbiden" for "forbidden") raises InputError naming the term and field, instead of silently compiling to an empty section', () => {
  assert.throws(
    () => compileGlossary(makeBindings('tests/fixtures/glossary', ['unknown-field.jsonc'])),
    /unknown-field\.jsonc: sign-out has unrecognised field "forbiden"/,
  );
});
