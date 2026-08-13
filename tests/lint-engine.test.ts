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
