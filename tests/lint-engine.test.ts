import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLint } from '../src/lint/run.ts';
import type { Rule } from '../src/lint/types.ts';

// Builds a minimal, self-contained product (locale files + bindings.jsonc)
// under a fresh temp directory, the same way tests/index-build.test.ts does
// for its NFC-normalisation case. Engine tests inject their own rule set
// (per the plan: "so engine behaviour is tested independently of the real
// rule set"), so the corpus content itself barely matters -- what matters is
// that readCorpus has real files to walk and componentType resolution has a
// real componentMap to consult.
function makeProduct(options: {
  locales?: string[];
  extra?: Record<string, unknown>;
} = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'wos-lint-engine-'));
  const locales = options.locales ?? ['en', 'vi'];
  for (const locale of locales) {
    mkdirSync(join(root, 'locales', locale), { recursive: true });
    writeFileSync(
      join(root, 'locales', locale, 'app.json'),
      JSON.stringify({ greeting: `hello-${locale}` }),
    );
  }
  mkdirSync(join(root, 'writing'), { recursive: true });
  const bindingsPath = join(root, 'writing', 'bindings.jsonc');
  writeFileSync(
    bindingsPath,
    JSON.stringify({
      product: 'lint-engine-fixture',
      locales,
      i18n: [{ path: 'locales/{locale}/*.json', format: 'nested-json' }],
      componentMap: {},
      budgets: {},
      ...options.extra,
    }),
  );
  return bindingsPath;
}

const NOOP_RULE: Rule = { id: 'test/noop', defaultSeverity: 'error', check: () => [] };

const ALWAYS_FIRES: Rule = {
  id: 'test/always-fires',
  defaultSeverity: 'error',
  check: (ctx) =>
    ctx.targets.map((t) => ({
      rule: 'test/always-fires',
      message: 'fires',
      file: t.file,
      key: t.key,
      locale: t.locale,
    })),
};

test('a rule with no findings produces an OK envelope and zero errorCount', () => {
  const bindingsPath = makeProduct();
  const { envelope, errorCount, warnCount } = runLint({ bindingsPath, rules: [NOOP_RULE] });
  assert.equal(envelope.verdict, 'OK');
  assert.deepEqual(envelope.findings, []);
  assert.equal(errorCount, 0);
  assert.equal(warnCount, 0);
});

test("a rule's defaultSeverity is applied when config says nothing", () => {
  const bindingsPath = makeProduct();
  const { envelope, errorCount } = runLint({ bindingsPath, rules: [ALWAYS_FIRES] });
  assert.ok(envelope.findings.length > 0);
  assert.ok(envelope.findings.every((f) => f.severity === 'error'));
  assert.equal(errorCount, envelope.findings.length);
});

test('bindings.lint.severity overrides defaultSeverity', () => {
  const bindingsPath = makeProduct({
    extra: { lint: { severity: { 'test/always-fires': 'warn' } } },
  });
  const { envelope, errorCount, warnCount } = runLint({ bindingsPath, rules: [ALWAYS_FIRES] });
  assert.ok(envelope.findings.length > 0);
  assert.ok(envelope.findings.every((f) => f.severity === 'warn'));
  assert.equal(errorCount, 0);
  assert.equal(warnCount, envelope.findings.length);
});

test("severity 'off' removes a rule's findings entirely but the rule still runs", () => {
  let invoked = false;
  const rule: Rule = {
    id: 'test/off-target',
    defaultSeverity: 'error',
    check: (ctx) => {
      invoked = true;
      return ctx.targets.map((t) => ({
        rule: 'test/off-target',
        message: 'should not appear',
        file: t.file,
        key: t.key,
        locale: t.locale,
      }));
    },
  };
  const bindingsPath = makeProduct({
    extra: { lint: { severity: { 'test/off-target': 'off' } } },
  });
  const { envelope, errorCount, warnCount } = runLint({ bindingsPath, rules: [rule] });
  assert.ok(invoked, 'a rule set to off must still run its check');
  assert.equal(envelope.findings.filter((f) => f.rule === 'test/off-target').length, 0);
  assert.equal(errorCount, 0);
  assert.equal(warnCount, 0);
});

test('findings sort by (file, key, locale, rule) regardless of rule return order or registry order', () => {
  const ruleB: Rule = {
    id: 'test/rule-b',
    defaultSeverity: 'warn',
    check: () => [
      { rule: 'test/rule-b', message: 'x', file: 'z.json', key: 'k1', locale: 'en' },
      { rule: 'test/rule-b', message: 'x', file: 'a.json', key: 'k1', locale: 'en' },
    ],
  };
  const ruleA: Rule = {
    id: 'test/rule-a',
    defaultSeverity: 'warn',
    check: () => [{ rule: 'test/rule-a', message: 'x', file: 'a.json', key: 'k1', locale: 'en' }],
  };
  const bindingsPath = makeProduct();
  // Registry order is [ruleB, ruleA] -- the reverse of id order -- so a pass
  // would be a coincidence if the engine did not sort explicitly.
  const { envelope } = runLint({ bindingsPath, rules: [ruleB, ruleA] });
  const observed = envelope.findings.map((f) => [f.file, f.key, f.locale, f.rule]);
  assert.deepEqual(observed, [
    ['a.json', 'k1', 'en', 'test/rule-a'],
    ['a.json', 'k1', 'en', 'test/rule-b'],
    ['z.json', 'k1', 'en', 'test/rule-b'],
  ]);
});

test('two runs over the same corpus produce identical envelopes', () => {
  const bindingsPath = makeProduct();
  const first = runLint({ bindingsPath, rules: [ALWAYS_FIRES] });
  const second = runLint({ bindingsPath, rules: [ALWAYS_FIRES] });
  assert.deepEqual(first.envelope, second.envelope);
});

test('an unknown rule id in bindings.lint.severity raises InputError', () => {
  const bindingsPath = makeProduct({
    extra: { lint: { severity: { 'test/does-not-exist': 'warn' } } },
  });
  assert.throws(
    () => runLint({ bindingsPath, rules: [NOOP_RULE] }),
    /unknown rule id.*test\/does-not-exist/,
  );
});

test('the engine stamps its own resolved severity even if a rule smuggles one into its return value', () => {
  // src/lint/types.ts now makes this a compile error for real rules (severity
  // is typed `never` on RuleFinding), but the runtime defense -- run.ts
  // spreading the finding *before* stamping severity -- is what actually
  // enforces spec invariant 8. Casting through `any` here pins that runtime
  // ordering independently of the type-level guard.
  const sneaky: Rule = {
    id: 'test/sneaky',
    defaultSeverity: 'error',
    check: () =>
      [
        {
          rule: 'test/sneaky',
          message: 'smuggled',
          file: 'a.json',
          key: 'k',
          locale: 'en',
          severity: 'error',
        },
      ] as unknown as ReturnType<Rule['check']>,
  };
  const bindingsPath = makeProduct({
    extra: { lint: { severity: { 'test/sneaky': 'warn' } } },
  });
  const { envelope, errorCount, warnCount } = runLint({ bindingsPath, rules: [sneaky] });
  assert.ok(envelope.findings.length > 0);
  assert.ok(envelope.findings.every((f) => f.severity === 'warn'));
  assert.equal(errorCount, 0);
  assert.equal(warnCount, envelope.findings.length);
});

// Builds a two-file-per-locale product so `--file` filtering has something
// real to distinguish: makeProduct above writes exactly one file per
// locale, which can never demonstrate exclusion.
function makeTwoFileProduct(): { bindingsPath: string; fileA: string; fileB: string } {
  const root = mkdtempSync(join(tmpdir(), 'wos-lint-engine-file-'));
  mkdirSync(join(root, 'locales', 'en'), { recursive: true });
  mkdirSync(join(root, 'locales', 'vi'), { recursive: true });
  const fileA = join(root, 'locales', 'en', 'a.json');
  const fileB = join(root, 'locales', 'en', 'b.json');
  writeFileSync(fileA, JSON.stringify({ fromA: 'a-text' }));
  writeFileSync(fileB, JSON.stringify({ fromB: 'b-text' }));
  writeFileSync(join(root, 'locales', 'vi', 'a.json'), JSON.stringify({ fromA: 'a-text-vi' }));
  writeFileSync(join(root, 'locales', 'vi', 'b.json'), JSON.stringify({ fromB: 'b-text-vi' }));
  mkdirSync(join(root, 'writing'), { recursive: true });
  const bindingsPath = join(root, 'writing', 'bindings.jsonc');
  writeFileSync(
    bindingsPath,
    JSON.stringify({
      product: 'two-file-fixture',
      locales: ['en', 'vi'],
      i18n: [{ path: 'locales/{locale}/*.json', format: 'nested-json' }],
      componentMap: {},
      budgets: {},
    }),
  );
  return { bindingsPath, fileA, fileB };
}

test('lint --file matches a finding that carries its own file directly, excluding other files', () => {
  const { bindingsPath, fileA } = makeTwoFileProduct();
  // Fires once per target, so both a.json and b.json targets produce a
  // file-tagged finding -- the shape every real rule that sets `file` uses.
  const { envelope } = runLint({ bindingsPath, rules: [ALWAYS_FIRES], filePath: fileA });
  assert.ok(envelope.findings.length > 0);
  assert.ok(envelope.findings.every((f) => f.file === 'locales/en/a.json'));
});

test('lint --file attributes a file-less, cross-record finding to a file by matching its key against that file\'s targets', () => {
  const crossRecordRule: Rule = {
    id: 'test/cross-record',
    defaultSeverity: 'error',
    // Mirrors i18n/missing-locale's shape: no `file`, because the finding is
    // about a locale/key pair, not any one file.
    check: () => [{ rule: 'test/cross-record', message: 'missing somewhere', key: 'fromA' }],
  };
  const { bindingsPath, fileA, fileB } = makeTwoFileProduct();

  const forA = runLint({ bindingsPath, rules: [crossRecordRule], filePath: fileA });
  assert.equal(forA.envelope.findings.length, 1, 'key "fromA" has a target row in a.json');

  const forB = runLint({ bindingsPath, rules: [crossRecordRule], filePath: fileB });
  assert.equal(forB.envelope.findings.length, 0, 'key "fromA" has no target row in b.json');
});

test('lint --file: two runs filtering the same file produce identical envelopes', () => {
  const { bindingsPath, fileA } = makeTwoFileProduct();
  const first = runLint({ bindingsPath, rules: [ALWAYS_FIRES], filePath: fileA });
  const second = runLint({ bindingsPath, rules: [ALWAYS_FIRES], filePath: fileA });
  assert.deepEqual(first.envelope, second.envelope);
});

// The plan's required test: a cross-record rule that needs the whole corpus
// to be correct must not lose its finding when --file narrows the *report*
// to one file -- i18n/missing-locale's finding for a key present only in
// English is attributed to the English file, because that is the file
// holding the one target row that key actually has.
test('lint --file: i18n/missing-locale for a key missing from VI still reports when filtered to the EN file that defines it', () => {
  const bindingsPath = 'tests/fixtures/dirty/writing/bindings.jsonc';
  const enFile = 'tests/fixtures/dirty/locales/en/app.json';
  const { envelope } = runLint({ bindingsPath, filePath: enFile });
  const finding = envelope.findings.find(
    (f) => f.rule === 'i18n/missing-locale' && f.key === 'i18n.enOnly',
  );
  assert.ok(finding, 'expected i18n/missing-locale for i18n.enOnly when filtered to the EN file');
  assert.equal(finding!.locale, 'vi');

  // Filtering to the VI file instead must not surface it: no target row for
  // that key lives there.
  const viFile = 'tests/fixtures/dirty/locales/vi/app.json';
  const filteredToVi = runLint({ bindingsPath, filePath: viFile });
  assert.equal(
    filteredToVi.envelope.findings.filter(
      (f) => f.rule === 'i18n/missing-locale' && f.key === 'i18n.enOnly',
    ).length,
    0,
  );
});

test('lint --file outside the i18n source globs raises InputError rather than reporting a clean run', () => {
  const bindingsPath = 'tests/fixtures/dirty/writing/bindings.jsonc';
  assert.throws(
    () => runLint({ bindingsPath, filePath: '/nonexistent/typo.json' }),
    /--file is not an i18n source file/,
  );
});

test('errorCount counts only error findings; warnCount counts only warn findings', () => {
  const errorRule: Rule = {
    id: 'test/err',
    defaultSeverity: 'error',
    check: () => [{ rule: 'test/err', message: 'x', file: 'a.json', key: 'k', locale: 'en' }],
  };
  const warnRule: Rule = {
    id: 'test/warn',
    defaultSeverity: 'warn',
    check: () => [
      { rule: 'test/warn', message: 'y1', file: 'a.json', key: 'k', locale: 'en' },
      { rule: 'test/warn', message: 'y2', file: 'b.json', key: 'k', locale: 'en' },
    ],
  };
  const bindingsPath = makeProduct();
  const { errorCount, warnCount } = runLint({ bindingsPath, rules: [errorRule, warnRule] });
  assert.equal(errorCount, 1);
  assert.equal(warnCount, 2);
});
