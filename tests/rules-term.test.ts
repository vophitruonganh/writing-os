import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runLint } from '../src/lint/run.ts';
import { canonicalCasingRule, forbiddenSynonymRule } from '../src/lint/rules/term.ts';
import { compileGlossary } from '../src/glossary/compile.ts';
import type { Bindings } from '../src/config/bindings.ts';
import type { CompiledGlossary } from '../src/glossary/types.ts';
import type { Finding } from '../src/envelope.ts';
import type { RuleContext } from '../src/lint/types.ts';

const DIRTY_BINDINGS = 'tests/fixtures/dirty/writing/bindings.jsonc';
const NEWPRODUCT_BINDINGS = 'tests/fixtures/newproduct/writing/bindings.jsonc';

// Same pattern as tests/rules-i18n.test.ts and tests/rules-length.test.ts:
// filter to one rule's findings so this file does not have to know about the
// rest of the registry.
function findingsFor(bindingsPath: string, ruleId: string): Finding[] {
  const { envelope } = runLint({ bindingsPath });
  return envelope.findings.filter((f) => f.rule === ruleId);
}

test('term/forbidden-synonym: a VI string using the forbidden variant fires, naming both the forbidden term and the canonical', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'term/forbidden-synonym');
  const forKey = findings.filter((f) => f.key === 'term.signOutForbidden');
  assert.equal(forKey.length, 1);
  assert.equal(forKey[0]!.locale, 'vi');
  assert.equal(forKey[0]!.data?.forbidden, 'Thoát');
  assert.equal(forKey[0]!.data?.canonical, 'Đăng xuất');
});

test('term/forbidden-synonym: the same key using the canonical term instead produces no finding', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'term/forbidden-synonym');
  assert.deepEqual(
    findings.filter((f) => f.key === 'term.signOutCanonical'),
    [],
  );
});

test('term/forbidden-synonym: a forbidden term appearing only as a substring of a longer VI word does not fire', () => {
  // "thoátkhỏi" tokenizes as one word, distinct from the standalone word
  // "Thoát" the glossary forbids -- an ASCII `\b` would get this wrong the
  // moment it met a Vietnamese diacritic, which is exactly why this rule
  // matches on tokenizer output instead.
  const findings = findingsFor(DIRTY_BINDINGS, 'term/forbidden-synonym');
  assert.deepEqual(
    findings.filter((f) => f.key === 'term.signOutSubstringSafe'),
    [],
  );
});

test('term/forbidden-synonym: a term forbidden in vi only does not fire on an en string that happens to contain it', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'term/forbidden-synonym');
  assert.deepEqual(
    findings.filter((f) => f.key === 'term.forbiddenGuardEnglish'),
    [],
  );
});

test('term/canonical-casing: "sign out" fires when the canonical is "Sign out"', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'term/canonical-casing');
  const forKey = findings.filter((f) => f.key === 'term.signOutCasing');
  assert.equal(forKey.length, 1);
  assert.equal(forKey[0]!.locale, 'en');
  assert.equal(forKey[0]!.data?.canonical, 'Sign out');
  assert.equal(forKey[0]!.data?.found, 'sign out');
});

test('term/canonical-casing: the canonical term itself does not fire', () => {
  const findings = findingsFor(DIRTY_BINDINGS, 'term/canonical-casing');
  assert.deepEqual(
    findings.filter((f) => f.key === 'term.signOutCanonical' && f.locale === 'en'),
    [],
  );
});

test('term rules: the new-product fixture (clean corpus, glossary-compliant) produces no findings', () => {
  assert.deepEqual(findingsFor(NEWPRODUCT_BINDINGS, 'term/forbidden-synonym'), []);
  assert.deepEqual(findingsFor(NEWPRODUCT_BINDINGS, 'term/canonical-casing'), []);
});

// --- direct RuleContext tests --------------------------------------------
//
// Same pattern as tests/rules-content.test.ts's content-pack-loading-error
// cases: exercised directly against a hand-built RuleContext rather than
// routing through a full on-disk product, because what is under test here
// is the rule's tolerance of an empty `forbidden` map, not corpus wiring.

function makeBindings(): Bindings {
  return {
    product: 'test-product',
    locales: ['en', 'vi'],
    i18n: [{ path: 'locales/{locale}/*.json', format: 'nested-json' }],
    componentMap: {},
    budgets: {},
    glossary: { layers: [], componentTags: {} },
    lint: { severity: {} },
    content: { pack: null },
    placeholders: { optionalIn: {} },
    soul: null,
    toneMatrix: null,
    evidenceRefPatterns: [],
    keyNaming: null,
    ledger: null,
    root: '.',
  };
}

test('term/forbidden-synonym: a glossary term with no forbidden entries for a locale produces no findings rather than throwing', () => {
  const glossary: CompiledGlossary = {
    terms: [
      {
        id: 'cancel',
        canonical: { en: 'Cancel', vi: 'Hủy' },
        forbidden: {},
        note: '',
        provenance: {},
      },
    ],
    layers: [],
    hash: 'sha256:test',
  };
  const ctx: RuleContext = {
    bindings: makeBindings(),
    glossary,
    targets: [
      {
        product: 'test-product',
        locale: 'en',
        file: 'app.json',
        key: 'action.cancel',
        text: 'Cancel',
        componentType: null,
      },
      {
        product: 'test-product',
        locale: 'vi',
        file: 'app.json',
        key: 'action.cancel',
        text: 'Hủy',
        componentType: null,
      },
    ],
    content: { placeholderMarkers: [], bannedPhrases: {}, styleGroups: {} },
  };
  assert.deepEqual(forbiddenSynonymRule.check(ctx), []);
  assert.deepEqual(canonicalCasingRule.check(ctx), []);
});

test('term/forbidden-synonym: fires the same whether the glossary term is authored in NFC or NFD Unicode', () => {
  // tests/fixtures/glossary/{nfc,nfd-terms}.jsonc author the same forbidden
  // variant two ways. Target text is always NFC (src/lint/run.ts normalises
  // it), so an unnormalised NFD-authored glossary must not silently turn
  // this error-severity rule off.
  const glossaryFromNfd = compileGlossary({
    ...makeBindings(),
    glossary: { layers: ['nfd-terms.jsonc'], componentTags: {} },
    root: 'tests/fixtures/glossary',
  });
  const glossaryFromNfc = compileGlossary({
    ...makeBindings(),
    glossary: { layers: ['nfc-terms.jsonc'], componentTags: {} },
    root: 'tests/fixtures/glossary',
  });
  const target = {
    product: 'test-product',
    locale: 'vi',
    file: 'app.json',
    key: 'action.deleteForever',
    text: 'Loại bỏ vĩnh viễn'.normalize('NFC'),
    componentType: null,
  };
  const baseCtx = {
    bindings: makeBindings(),
    targets: [target],
    content: { placeholderMarkers: [], bannedPhrases: {}, styleGroups: {} },
  };
  const findingsFromNfd = forbiddenSynonymRule.check({ ...baseCtx, glossary: glossaryFromNfd });
  const findingsFromNfc = forbiddenSynonymRule.check({ ...baseCtx, glossary: glossaryFromNfc });
  assert.equal(findingsFromNfd.length, 1);
  assert.deepEqual(findingsFromNfd, findingsFromNfc);
});
