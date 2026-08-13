import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { applyBaseline, loadBaseline, writeBaseline } from '../src/lint/baseline.ts';
import type { Baseline } from '../src/lint/baseline.ts';
import { runLint } from '../src/lint/run.ts';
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
