import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { applyBaseline, baselineStatus, loadBaseline, pruneBaseline, writeBaseline } from '../src/lint/baseline.ts';
import type { Baseline } from '../src/lint/baseline.ts';
import { runLint } from '../src/lint/run.ts';
import { main } from '../src/cli.ts';
import type { Finding } from '../src/envelope.ts';
import type { LintTarget } from '../src/lint/types.ts';

function tmpFile(): string {
  return join(mkdtempSync(join(tmpdir(), 'wos-baseline-')), 'lint-baseline.json');
}

function makeTarget(overrides: Partial<LintTarget> = {}): LintTarget {
  return {
    product: 'p',
    locale: 'en',
    file: 'a.json',
    key: 'k',
    text: 'Click here',
    componentType: null,
    ...overrides,
  };
}

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    rule: 'content/banned-phrase',
    severity: 'warn',
    message: 'x',
    file: 'a.json',
    key: 'k',
    locale: 'en',
    ...overrides,
  };
}

test('a finding whose (rule, file, key, textHash) is in the baseline is suppressed', () => {
  const target = makeTarget();
  const finding = makeFinding();
  const baseline = writeBaseline([finding], [target], tmpFile());
  assert.deepEqual(applyBaseline([finding], baseline, [target]), []);
});

test('changing the text un-suppresses the finding -- same rule/file/key, different hash', () => {
  const originalTarget = makeTarget({ text: 'Click here' });
  const finding = makeFinding();
  const baseline = writeBaseline([finding], [originalTarget], tmpFile());

  const changedTarget = makeTarget({ text: 'Click there' });
  const survivors = applyBaseline([finding], baseline, [changedTarget]);
  assert.deepEqual(survivors, [finding]);
});

test('a finding not present in the baseline survives', () => {
  const target = makeTarget();
  const finding = makeFinding();
  const emptyBaseline: Baseline = { version: 1, entries: [] };
  assert.deepEqual(applyBaseline([finding], emptyBaseline, [target]), [finding]);
});

test('a baseline entry with no matching finding is silently ignored, not an error', () => {
  const target = makeTarget();
  const finding = makeFinding();
  const staleBaseline = writeBaseline([finding], [target], tmpFile());
  // Nothing fires this run -- the string the baseline remembers was deleted.
  assert.deepEqual(applyBaseline([], staleBaseline, [target]), []);
});

test('writeBaseline output is sorted by (rule, file, key, textHash) and stable across two runs', () => {
  const targetZ = makeTarget({ file: 'z.json', key: 'k2', text: 'Zed' });
  const targetA = makeTarget({ file: 'a.json', key: 'k1', text: 'Aye' });
  const findingZ = makeFinding({ rule: 'r/z', file: 'z.json', key: 'k2' });
  const findingA = makeFinding({ rule: 'r/a', file: 'a.json', key: 'k1' });

  const first = writeBaseline([findingZ, findingA], [targetZ, targetA], tmpFile());
  const second = writeBaseline([findingZ, findingA], [targetZ, targetA], tmpFile());

  assert.deepEqual(first.entries, second.entries);
  assert.deepEqual(
    first.entries.map((e) => [e.rule, e.file, e.key]),
    [
      ['r/a', 'a.json', 'k1'],
      ['r/z', 'z.json', 'k2'],
    ],
  );
});

test('loadBaseline round-trips what writeBaseline wrote', () => {
  const target = makeTarget();
  const finding = makeFinding();
  const path = tmpFile();
  const written = writeBaseline([finding], [target], path);
  assert.deepEqual(loadBaseline(path), written);
});

test('a baseline with an unknown version raises InputError', () => {
  const path = tmpFile();
  writeFileSync(path, JSON.stringify({ version: 2, entries: [] }));
  assert.throws(() => loadBaseline(path), /version/);
});

test('loadBaseline raises InputError naming the path when the file does not exist', () => {
  assert.throws(() => loadBaseline('/does/not/exist/baseline.json'), /cannot read baseline file/);
});

test('loadBaseline raises InputError on malformed JSON', () => {
  const path = tmpFile();
  writeFileSync(path, '{ not json');
  assert.throws(() => loadBaseline(path), /cannot parse baseline file/);
});

// Copies the dirty fixture's locale files into a fresh temp directory (kept
// three levels deep, matching tests/fixtures/dirty's own depth under the
// repo root) so this test can mutate a locale file without touching the
// shared fixture every other Phase B test also reads. The glossary and
// content-pack layers stay pointed at the real repo paths via relative(),
// which is depth-independent -- unlike copying bindings.jsonc's original
// "../../../knowledge/..." text verbatim, which only resolves correctly at
// the fixture's original depth.
function copyDirtyFixtureWithMutableLocales(): string {
  const root = join(mkdtempSync(join(tmpdir(), 'wos-baseline-dirty-')), 'a', 'b');
  cpSync('tests/fixtures/dirty/locales', join(root, 'locales'), { recursive: true });
  const writingDir = join(root, 'writing');
  cpSync('tests/fixtures/dirty/writing', writingDir, { recursive: true });

  const bindingsPath = join(writingDir, 'bindings.jsonc');
  const bindings = {
    product: 'dirty',
    locales: ['en', 'vi'],
    i18n: [{ path: 'locales/{locale}/*.json', format: 'nested-json' }],
    componentMap: { label: 'length.*', button: 'style.*' },
    budgets: { label: 15 },
    glossary: {
      layers: [
        relative(root, resolve('knowledge/factory/glossary.jsonc')),
        relative(root, resolve('tests/fixtures/dirty/writing/glossary.jsonc')),
      ],
    },
    content: { pack: relative(root, resolve('knowledge/factory/content.jsonc')) },
  };
  writeFileSync(bindingsPath, JSON.stringify(bindings));
  return bindingsPath;
}

test('errorCount after baselining reflects only surviving findings: green on a fully-baselined dirty corpus, red on one new violation', () => {
  const bindingsPath = copyDirtyFixtureWithMutableLocales();

  const before = runLint({ bindingsPath });
  assert.ok(before.errorCount > 0, 'sanity: the dirty fixture must start with error findings');

  const baselinePath = tmpFile();
  writeBaseline(before.envelope.findings, before.targets, baselinePath);

  const baselined = runLint({ bindingsPath, baselinePath });
  assert.equal(baselined.errorCount, 0, 'a full baseline must suppress every existing violation');
  assert.equal(baselined.warnCount, 0);
  assert.deepEqual(baselined.envelope.findings, []);

  // Add one violation the baseline has never seen -- a fresh key whose EN
  // text matches the factory content pack's placeholder marker "TODO".
  const localesRoot = join(bindingsPath, '..', '..', 'locales');
  const enPath = join(localesRoot, 'en', 'app.json');
  const en = JSON.parse(readFileSync(enPath, 'utf8')) as Record<string, Record<string, string>>;
  en.content!.newViolation = 'TODO fix this copy';
  writeFileSync(enPath, JSON.stringify(en));
  const viPath = join(localesRoot, 'vi', 'app.json');
  const vi = JSON.parse(readFileSync(viPath, 'utf8')) as Record<string, Record<string, string>>;
  vi.content!.newViolation = 'Da san sang';
  writeFileSync(viPath, JSON.stringify(vi));

  const after = runLint({ bindingsPath, baselinePath });
  assert.ok(after.errorCount > 0, 'a new violation absent from the baseline must flip the gate red');
});

// --- Baseline ratchet: status + prune (spec §4.6, Phase E task E2) ---
//
// A baseline that only ever grows is amnesty, not a ratchet. `baselineStatus`
// and `pruneBaseline` both answer the same question -- does this entry still
// match a finding the linter would report today -- and the tests below cover
// both ways an entry goes stale: the violating string was deleted outright,
// or its text changed underneath the same key.

test('baseline status counts entries per rule and reports zero stale on a freshly-written baseline', () => {
  const bindingsPath = copyDirtyFixtureWithMutableLocales();
  const before = runLint({ bindingsPath });
  assert.ok(before.errorCount > 0, 'sanity: the dirty fixture must start with error findings');

  const baseline = writeBaseline(before.envelope.findings, before.targets, tmpFile());
  const status = baselineStatus(baseline, before.envelope.findings, before.targets);

  assert.equal(status.entries, baseline.entries.length);
  assert.equal(status.stale, 0, 'every entry was just derived from these exact findings');
  assert.ok(status.byRule.length > 1, 'the dirty fixture trips more than one rule');

  const totalAcrossRules = status.byRule.reduce((sum, r) => sum + r.entries, 0);
  assert.equal(totalAcrossRules, baseline.entries.length);
  for (const rule of status.byRule) {
    assert.equal(rule.stale, 0);
  }
  // Sorted by rule id, same discipline as writeBaseline's own ordering.
  const ruleIds = status.byRule.map((r) => r.rule);
  assert.deepEqual(ruleIds, [...ruleIds].sort());
});

test('baseline status reports an entry stale when the violating string is deleted outright', () => {
  const bindingsPath = copyDirtyFixtureWithMutableLocales();
  const before = runLint({ bindingsPath });
  const baseline = writeBaseline(before.envelope.findings, before.targets, tmpFile());

  const enPath = join(bindingsPath, '..', '..', 'locales', 'en', 'app.json');
  const en = JSON.parse(readFileSync(enPath, 'utf8')) as Record<string, Record<string, string>>;
  delete en.content!.placeholderTodo;
  writeFileSync(enPath, JSON.stringify(en));

  const after = runLint({ bindingsPath });
  const status = baselineStatus(baseline, after.envelope.findings, after.targets);

  assert.ok(status.stale > 0);
  const placeholderRule = status.byRule.find((r) => r.rule === 'content/placeholder');
  assert.ok(placeholderRule, 'content/placeholder must still appear in the per-rule breakdown');
  assert.ok(placeholderRule!.stale >= 1, 'the deleted key\'s entry must be counted stale');
});

test('baseline status reports an entry stale when the violating text changes under the same key', () => {
  const bindingsPath = copyDirtyFixtureWithMutableLocales();
  const before = runLint({ bindingsPath });
  const baseline = writeBaseline(before.envelope.findings, before.targets, tmpFile());

  const enPath = join(bindingsPath, '..', '..', 'locales', 'en', 'app.json');
  const en = JSON.parse(readFileSync(enPath, 'utf8')) as Record<string, Record<string, string>>;
  en.content!.bannedPhrase = 'Continue with your order';
  writeFileSync(enPath, JSON.stringify(en));

  const after = runLint({ bindingsPath });
  const status = baselineStatus(baseline, after.envelope.findings, after.targets);

  const bannedRule = status.byRule.find((r) => r.rule === 'content/banned-phrase');
  assert.ok(bannedRule, 'content/banned-phrase must still appear in the per-rule breakdown');
  assert.ok(bannedRule!.stale >= 1, 'the edited key\'s old-hash entry must be counted stale');
});

test('pruneBaseline removes exactly the stale entries and leaves survivors byte-identical', () => {
  const bindingsPath = copyDirtyFixtureWithMutableLocales();
  const before = runLint({ bindingsPath });
  const path = tmpFile();
  const original = writeBaseline(before.envelope.findings, before.targets, path);

  const enPath = join(bindingsPath, '..', '..', 'locales', 'en', 'app.json');
  const en = JSON.parse(readFileSync(enPath, 'utf8')) as Record<string, Record<string, string>>;
  delete en.content!.placeholderTodo;
  writeFileSync(enPath, JSON.stringify(en));

  const after = runLint({ bindingsPath });
  const { baseline: pruned, prunedCount } = pruneBaseline(original, after.envelope.findings, after.targets, path);

  // Independently derived expectation: every entry that named the deleted
  // key is gone, every other entry survives untouched -- not merely "some
  // entries were removed".
  const expectedSurvivors = original.entries.filter((e) => e.key !== 'content.placeholderTodo');
  assert.deepEqual(pruned.entries, expectedSurvivors);
  assert.equal(prunedCount, original.entries.length - expectedSurvivors.length);
  assert.ok(prunedCount > 0, 'sanity: deleting a violating key must actually prune something');

  // The write really happened, and reading it back matches what prune
  // returned in memory -- "byte-identical" means the file on disk, not just
  // the in-process value.
  assert.deepEqual(loadBaseline(path), pruned);
});

test('pruning an already-clean baseline is a no-op', () => {
  const bindingsPath = copyDirtyFixtureWithMutableLocales();
  const before = runLint({ bindingsPath });
  const path = tmpFile();
  const original = writeBaseline(before.envelope.findings, before.targets, path);

  const { baseline: pruned, prunedCount } = pruneBaseline(original, before.envelope.findings, before.targets, path);
  assert.equal(prunedCount, 0);
  assert.deepEqual(pruned, original);
  assert.deepEqual(loadBaseline(path), original);
});

// --- Stale must track the corpus, not today's config (Phase E-F review
// findings 2/3) ---
//
// Spec §4.6 defines stale as "string bị xoá hoặc sửa" -- deleted or edited
// text -- and says nothing about rule configuration. A baseline entry whose
// underlying string is untouched must survive any config change: turning a
// rule's severity off, loosening a budget. The two tests below reproduce
// the review's REPRO A and REPRO B, each proving a config-only change used
// to empty entries out of the baseline that had never gone stale by the
// spec's own definition.

test('turning a rule severity off does not make its baseline entries stale, and prune must not drop them (REPRO A)', () => {
  const bindingsPath = copyDirtyFixtureWithMutableLocales();
  const before = runLint({ bindingsPath });
  const path = tmpFile();
  const original = writeBaseline(before.envelope.findings, before.targets, path);

  const casingEntries = original.entries.filter((e) => e.rule === 'term/canonical-casing');
  assert.ok(casingEntries.length > 0, 'sanity: the dirty fixture must trip term/canonical-casing');

  const bindings = JSON.parse(readFileSync(bindingsPath, 'utf8')) as Record<string, unknown>;
  bindings.lint = { severity: { 'term/canonical-casing': 'off' } };
  writeFileSync(bindingsPath, JSON.stringify(bindings));

  const withRuleOff = runLint({ bindingsPath });
  assert.equal(
    withRuleOff.envelope.findings.filter((f) => f.rule === 'term/canonical-casing').length,
    0,
    'sanity: the rule must actually stop firing once turned off',
  );

  const status = baselineStatus(original, withRuleOff.envelope.findings, withRuleOff.targets);
  assert.equal(status.stale, 0, 'a severity change must not mark entries stale -- the corpus text is unchanged');

  const { baseline: pruned, prunedCount } = pruneBaseline(
    original,
    withRuleOff.envelope.findings,
    withRuleOff.targets,
    path,
  );
  assert.equal(prunedCount, 0, 'prune must not drop entries whose only "violation" is a config toggle');
  assert.deepEqual(pruned.entries, original.entries);

  // Restore the rule and confirm the (unpruned) baseline still suppresses
  // the original violations -- a wrongly-pruned entry would resurface here
  // as an unbaselined error.
  bindings.lint = { severity: {} };
  writeFileSync(bindingsPath, JSON.stringify(bindings));
  const restored = runLint({ bindingsPath, baselinePath: path });
  assert.equal(
    restored.envelope.findings.filter((f) => f.rule === 'term/canonical-casing').length,
    0,
    'entries wrongly pruned by a severity toggle would resurface here as unbaselined errors',
  );
});

test('raising a budget does not make over-budget baseline entries stale, and prune must not drop them (REPRO B)', () => {
  const bindingsPath = copyDirtyFixtureWithMutableLocales();
  const before = runLint({ bindingsPath });
  const path = tmpFile();
  const original = writeBaseline(before.envelope.findings, before.targets, path);

  const overBudgetEntries = original.entries.filter((e) => e.rule === 'length/over-budget');
  assert.ok(overBudgetEntries.length > 0, 'sanity: the dirty fixture must trip length/over-budget');

  const bindings = JSON.parse(readFileSync(bindingsPath, 'utf8')) as { budgets: Record<string, number> };
  bindings.budgets.label = 500;
  writeFileSync(bindingsPath, JSON.stringify(bindings));

  const withRaisedBudget = runLint({ bindingsPath });
  assert.equal(
    withRaisedBudget.envelope.findings.filter((f) => f.rule === 'length/over-budget').length,
    0,
    'sanity: raising the budget must actually stop the rule from firing',
  );

  const status = baselineStatus(original, withRaisedBudget.envelope.findings, withRaisedBudget.targets);
  assert.equal(status.stale, 0, 'a budget change must not mark entries stale -- the corpus text is unchanged');

  const { prunedCount } = pruneBaseline(original, withRaisedBudget.envelope.findings, withRaisedBudget.targets, path);
  assert.equal(prunedCount, 0, 'prune must not drop entries whose only "violation" is a config toggle');

  // Restore the budget and confirm the (unpruned) baseline still suppresses
  // the original violations.
  bindings.budgets.label = 15;
  writeFileSync(bindingsPath, JSON.stringify(bindings));
  const restored = runLint({ bindingsPath, baselinePath: path });
  assert.equal(
    restored.envelope.findings.filter((f) => f.rule === 'length/over-budget').length,
    0,
    'entries wrongly pruned by a budget tweak would resurface here as unbaselined errors',
  );
});

// --- Prune is a strict shrink, never a regeneration (Phase E-F review
// finding 3) ---
//
// The property that makes `--prune` a ratchet rather than amnesty is that
// it can only ever shrink a baseline. Swapping pruneBaseline's filter for a
// full `findings.map(deriveEntry).sort()` regeneration -- exactly the
// failure mode the surrounding source comment warns against -- passed the
// whole suite before this test existed, because nothing asserted the
// subset property or exercised a *new*, never-baselined violation across a
// prune call.

test('prune never introduces an entry absent from the input baseline, and a violation the baseline never saw still gates after prune', () => {
  const bindingsPath = copyDirtyFixtureWithMutableLocales();
  const before = runLint({ bindingsPath });
  const path = tmpFile();
  const original = writeBaseline(before.envelope.findings, before.targets, path);

  // A brand-new violation the baseline has never seen.
  const localesRoot = join(bindingsPath, '..', '..', 'locales');
  const enPath = join(localesRoot, 'en', 'app.json');
  const en = JSON.parse(readFileSync(enPath, 'utf8')) as Record<string, Record<string, string>>;
  en.content!.newViolation = 'TODO fix this copy';
  writeFileSync(enPath, JSON.stringify(en));
  const viPath = join(localesRoot, 'vi', 'app.json');
  const vi = JSON.parse(readFileSync(viPath, 'utf8')) as Record<string, Record<string, string>>;
  vi.content!.newViolation = 'Da san sang';
  writeFileSync(viPath, JSON.stringify(vi));

  const withNewViolation = runLint({ bindingsPath });
  assert.ok(
    withNewViolation.envelope.findings.some((f) => f.key === 'content.newViolation'),
    'sanity: the new key must actually produce a finding',
  );

  const { baseline: pruned, prunedCount } = pruneBaseline(
    original,
    withNewViolation.envelope.findings,
    withNewViolation.targets,
    path,
  );

  // Nothing in the original baseline went stale merely because a new,
  // unrelated violation appeared elsewhere in the corpus -- a regenerating
  // prune would instead report prunedCount = -1 (one more entry than it
  // started with) and silently absorb the new violation.
  assert.equal(prunedCount, 0);
  assert.equal(pruned.entries.length, original.entries.length);
  assert.deepEqual(pruned.entries, original.entries);

  // Strict subset, checked independently of the equality above: every
  // surviving entry must have existed in the original baseline.
  const originalIdentities = new Set(original.entries.map((e) => `${e.rule} ${e.file} ${e.key} ${e.textHash}`));
  for (const entry of pruned.entries) {
    assert.ok(
      originalIdentities.has(`${entry.rule} ${entry.file} ${entry.key} ${entry.textHash}`),
      `pruned baseline contains an entry absent from the input baseline: ${JSON.stringify(entry)}`,
    );
  }

  // The new violation must not have been granted amnesty: lint against the
  // (freshly re-written) baseline still reports it as an error.
  const afterPrune = runLint({ bindingsPath, baselinePath: path });
  assert.ok(
    afterPrune.envelope.findings.some((f) => f.key === 'content.newViolation'),
    'a violation the baseline never saw must not be pruned away',
  );
  assert.ok(afterPrune.errorCount > 0);
});

async function captureStdout(fn: () => Promise<number>): Promise<{ exitCode: number; stdout: string }> {
  const original = process.stdout.write.bind(process.stdout);
  let stdout = '';
  process.stdout.write = ((chunk: string) => {
    stdout += chunk;
    return true;
  }) as typeof process.stdout.write;
  try {
    const exitCode = await fn();
    return { exitCode, stdout };
  } finally {
    process.stdout.write = original;
  }
}

test('CLI: `baseline status` on a missing baseline file exits 2, naming the path', async () => {
  const { exitCode, stdout } = await captureStdout(() =>
    main([
      'baseline',
      'status',
      '--bindings',
      'tests/fixtures/dirty/writing/bindings.jsonc',
      '--baseline',
      '/does/not/exist/lint-baseline.json',
    ]),
  );
  assert.equal(exitCode, 2);
  const envelope = JSON.parse(stdout) as { verdict: string; meta: { message: string } };
  assert.equal(envelope.verdict, 'ERROR');
  assert.match(envelope.meta.message, /cannot read baseline file/);
  assert.match(envelope.meta.message, /\/does\/not\/exist\/lint-baseline\.json/);
});

test('CLI: `baseline status` reports entries/stale and always exits 0 on a readable baseline', async () => {
  const write = await captureStdout(() =>
    main([
      'baseline',
      'write',
      '--bindings',
      'tests/fixtures/dirty/writing/bindings.jsonc',
      '--out',
      tmpFile(),
    ]),
  );
  const outPath = (JSON.parse(write.stdout) as { meta: { out: string } }).meta.out;

  const status = await captureStdout(() =>
    main([
      'baseline',
      'status',
      '--bindings',
      'tests/fixtures/dirty/writing/bindings.jsonc',
      '--baseline',
      outPath,
    ]),
  );
  assert.equal(status.exitCode, 0);
  const envelope = JSON.parse(status.stdout) as {
    meta: { entries: number; stale: number; byRule: unknown[] };
  };
  assert.ok(envelope.meta.entries > 0);
  assert.equal(envelope.meta.stale, 0);
  assert.ok(Array.isArray(envelope.meta.byRule));
});

test('CLI: `baseline write --prune` rewrites the baseline in place and reports how many entries were dropped', async () => {
  const outPath = tmpFile();
  await captureStdout(() =>
    main(['baseline', 'write', '--bindings', 'tests/fixtures/dirty/writing/bindings.jsonc', '--out', outPath]),
  );
  const before = loadBaseline(outPath);
  assert.ok(before.entries.length > 0);

  const prune = await captureStdout(() =>
    main([
      'baseline',
      'write',
      '--prune',
      '--bindings',
      'tests/fixtures/dirty/writing/bindings.jsonc',
      '--baseline',
      outPath,
      '--out',
      outPath,
    ]),
  );
  assert.equal(prune.exitCode, 0);
  const envelope = JSON.parse(prune.stdout) as { meta: { entries: number; pruned: number } };
  // Nothing in the corpus changed between write and prune, so nothing is
  // stale yet -- prune is a no-op here, which is itself the assertion that
  // `--prune` does not silently regenerate the baseline from scratch.
  assert.equal(envelope.meta.pruned, 0);
  assert.equal(envelope.meta.entries, before.entries.length);
  assert.deepEqual(loadBaseline(outPath), before);
});
