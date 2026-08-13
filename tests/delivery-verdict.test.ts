// Task 5: the verdict. Every test here is a forged- or incomplete-run
// fixture that must NOT produce QUALIFIED, plus one genuinely clean run
// that must. Test 1 (a hand-edited lint report claiming zero findings) is
// the one that matters most -- see src/delivery/verdict.ts's header comment
// for why the manifest condition, not the report's own content, is what
// catches it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runStart, verifyManifest } from '../src/delivery/run.ts';
import { submitCandidates, submitCurator } from '../src/delivery/submit.ts';
import { checkBudget } from '../src/delivery/budget.ts';
import { runLintForRun } from '../src/lint/run.ts';
import { validateDelivery } from '../src/delivery/verdict.ts';
import { main } from '../src/cli.ts';

const CONTRACT = 'tests/fixtures/delivery/contracts/valid.json';
const CANDIDATES_VALID = 'tests/fixtures/delivery/candidates/valid.json';
const CANDIDATES_OVER_BUDGET = 'tests/fixtures/delivery/candidates/over-budget.json';
const CANDIDATES_SINGLE_LOCALE = 'tests/fixtures/delivery/candidates/single-locale.json';
const CURATOR_OPEN = 'tests/fixtures/delivery/curator/valid.json';
const CURATOR_RESOLVED = 'tests/fixtures/delivery/curator/all-resolved.json';

type Run = { root: string; bindingsPath: string; briefPath: string; runId: string; dir: string };

// Mirrors the freshRun helper already established in
// tests/delivery-budget.test.ts and tests/delivery-submit.test.ts: every
// test needs its own throwaway copy of the fixture product, since a run
// writes filesystem state.
function freshRun(prefix: string): Run {
  const root = mkdtempSync(join(tmpdir(), prefix));
  cpSync('tests/fixtures/delivery/writing', join(root, 'writing'), { recursive: true });
  const briefPath = join(root, 'brief.json');
  cpSync('tests/fixtures/delivery/briefs/valid.json', briefPath);
  const bindingsPath = join(root, 'writing', 'bindings.jsonc');
  const { runId, dir } = runStart({ briefPath, bindingsPath });
  return { root, bindingsPath, briefPath, runId, dir };
}

function freshRunWithCandidates(prefix: string, candidatesPath: string): Run {
  const run = freshRun(prefix);
  submitCandidates({
    runId: run.runId,
    bindingsPath: run.bindingsPath,
    briefPath: run.briefPath,
    contractPath: CONTRACT,
    candidatesPath,
  });
  return run;
}

function lint(run: Run): ReturnType<typeof runLintForRun> {
  return runLintForRun({ runId: run.runId, bindingsPath: run.bindingsPath, briefPath: run.briefPath });
}

function budget(run: Run): ReturnType<typeof checkBudget> {
  return checkBudget({ runId: run.runId, bindingsPath: run.bindingsPath, briefPath: run.briefPath, contractPath: CONTRACT });
}

function curator(run: Run, curatorPath: string): ReturnType<typeof submitCurator> {
  return submitCurator({ runId: run.runId, bindingsPath: run.bindingsPath, curatorPath });
}

function validate(run: Run): ReturnType<typeof validateDelivery> {
  return validateDelivery({
    runId: run.runId,
    bindingsPath: run.bindingsPath,
    briefPath: run.briefPath,
    contractPath: CONTRACT,
  });
}

function condition(record: ReturnType<typeof validateDelivery>['record'], id: string) {
  const found = record.conditions.find((c) => c.id === id);
  assert.ok(found, `expected a condition named ${id}`);
  return found!;
}

// Builds a run that is clean by every condition delivery validate checks --
// the one fixture every rejection test in this file starts from and
// deliberately breaks exactly one thing.
function buildCleanRun(prefix: string): Run {
  const run = freshRunWithCandidates(prefix, CANDIDATES_VALID);
  const round = lint(run);
  assert.equal(round.errorCount, 0, 'fixture candidates were expected to lint clean');
  budget(run);
  curator(run, CURATOR_RESOLVED);
  return run;
}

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

test('a genuinely clean run is QUALIFIED', () => {
  const run = buildCleanRun('wos-verdict-clean-');
  const { record, findings } = validate(run);
  assert.equal(record.verdict, 'QUALIFIED');
  assert.deepEqual(findings, []);
  for (const c of record.conditions) {
    assert.equal(c.ok, true, `expected condition ${c.id} to pass on a clean run`);
  }
  assert.ok(existsSync(join(run.dir, 'qualification-record.json')));
  const written = JSON.parse(readFileSync(join(run.dir, 'qualification-record.json'), 'utf8')) as { verdict: string };
  assert.equal(written.verdict, 'QUALIFIED');
  assert.deepEqual(verifyManifest(run.dir), { ok: true, tampered: [], unknown: [], missing: [] });
});

test('hand-edited lint/000.json claiming zero findings is rejected as tampered', () => {
  const run = freshRunWithCandidates('wos-verdict-tamper-lint-', CANDIDATES_OVER_BUDGET);
  const round = lint(run);
  assert.ok(round.errorCount > 0, 'fixture was expected to genuinely fail lint first');
  const lintPath = join(run.dir, 'lint', '000.json');
  const forged = JSON.parse(readFileSync(lintPath, 'utf8')) as { findings: unknown[]; meta: Record<string, unknown> };
  forged.findings = [];
  forged.meta.errorCount = 0;
  writeFileSync(lintPath, JSON.stringify(forged, null, 2) + '\n');

  const { record } = validate(run);
  assert.notEqual(record.verdict, 'QUALIFIED');
  const manifest = condition(record, 'manifest/intact');
  assert.equal(manifest.ok, false);
  assert.deepEqual(manifest.detail.tampered, ['lint/000.json']);
});

test('a hand-written lint/003.json added outside writeOwned is rejected as unknown', () => {
  const run = freshRunWithCandidates('wos-verdict-unknown-lint-', CANDIDATES_VALID);
  lint(run);
  lint(run);
  lint(run);
  // Planted directly with writeFileSync, bypassing writeOwned -- exactly
  // the forgery an agent could attempt to fake a fourth repair round.
  writeFileSync(
    join(run.dir, 'lint', '003.json'),
    JSON.stringify({ command: 'lint', verdict: 'OK', findings: [], meta: {} }, null, 2) + '\n',
  );

  const { record } = validate(run);
  assert.notEqual(record.verdict, 'QUALIFIED');
  const manifest = condition(record, 'manifest/intact');
  assert.equal(manifest.ok, false);
  assert.deepEqual(manifest.detail.unknown, ['lint/003.json']);
});

test('a deleted lint report is rejected as missing', () => {
  const run = freshRunWithCandidates('wos-verdict-missing-lint-', CANDIDATES_VALID);
  lint(run);
  unlinkSync(join(run.dir, 'lint', '000.json'));

  const { record } = validate(run);
  assert.notEqual(record.verdict, 'QUALIFIED');
  const manifest = condition(record, 'manifest/intact');
  assert.equal(manifest.ok, false);
  assert.deepEqual(manifest.detail.missing, ['lint/000.json']);
});

test('four genuine lint rounds are rejected on repair_rounds, not on manifest', () => {
  const run = freshRunWithCandidates('wos-verdict-rounds-', CANDIDATES_VALID);
  lint(run);
  lint(run);
  lint(run);
  lint(run);
  budget(run);
  curator(run, CURATOR_RESOLVED);

  const { record } = validate(run);
  assert.notEqual(record.verdict, 'QUALIFIED');
  assert.equal(condition(record, 'manifest/intact').ok, true, 'four legitimate rounds must not look tampered');
  const rounds = condition(record, 'lint/repair-rounds-within-cap');
  assert.equal(rounds.ok, false);
  assert.deepEqual(rounds.detail, { rounds: 4, cap: 3 });
});

test('a contract with two locales but candidates for only one is rejected', () => {
  const run = freshRunWithCandidates('wos-verdict-locale-gap-', CANDIDATES_SINGLE_LOCALE);
  lint(run);
  budget(run);
  curator(run, CURATOR_RESOLVED);

  const { record } = validate(run);
  assert.notEqual(record.verdict, 'QUALIFIED');
  const locales = condition(record, 'candidates/all-contract-locales-present');
  assert.equal(locales.ok, false);
  assert.deepEqual(locales.detail.missing, ['vi']);
});

test('a brief whose evidence file was deleted after run start is BLOCKED_BY_EVIDENCE', () => {
  const run = buildCleanRun('wos-verdict-evidence-');
  const evidencePath = join(run.root, 'writing', 'evidence', 'payment-timeout.md');
  assert.ok(existsSync(evidencePath));
  unlinkSync(evidencePath);

  const { record } = validate(run);
  assert.equal(record.verdict, 'BLOCKED_BY_EVIDENCE');
  const evidence = condition(record, 'brief/evidence-resolves');
  assert.equal(evidence.ok, false);
  assert.deepEqual(evidence.detail.unresolved, ['writing/evidence/payment-timeout.md']);
});

test('a glossary edited after run start is rejected on drift', () => {
  const root = mkdtempSync(join(tmpdir(), 'wos-verdict-glossary-'));
  cpSync('tests/fixtures/delivery/writing', join(root, 'writing'), { recursive: true });
  // bindings.root is the product repo root (two levels above bindings.jsonc,
  // per src/config/bindings.ts), the same root evidence_refs like
  // "writing/evidence/..." are already resolved against -- so a glossary
  // layer path is relative to `root` here, not `root/writing`.
  const layerPath = join(root, 'glossary', 'factory.jsonc');
  mkdirSync(dirname(layerPath), { recursive: true });
  writeFileSync(layerPath, JSON.stringify([{ id: 'verdict-drift-term', canonical: { en: 'Verdict Term' } }]) + '\n');
  const bindingsPath = join(root, 'writing', 'bindings.jsonc');
  // Rewritten wholesale rather than edited in place: bindings.jsonc carries
  // comments a plain JSON.parse/stringify round-trip would destroy, and this
  // test only needs one field added on top of the fixture's known shape.
  writeFileSync(
    bindingsPath,
    JSON.stringify(
      {
        product: 'fixture-delivery',
        locales: ['en', 'vi'],
        i18n: [{ path: 'locales/{locale}/*.json', format: 'nested-json' }],
        componentMap: { 'error-message': 'errors.*' },
        budgets: { 'error-message': 160 },
        evidenceRefPatterns: ['^ticket-\\d+$'],
        glossary: { layers: ['glossary/factory.jsonc'] },
      },
      null,
      2,
    ) + '\n',
  );
  const briefPath = join(root, 'brief.json');
  cpSync('tests/fixtures/delivery/briefs/valid.json', briefPath);
  const { runId, dir } = runStart({ briefPath, bindingsPath });
  const run: Run = { root, bindingsPath, briefPath, runId, dir };
  submitCandidates({ runId, bindingsPath, briefPath, contractPath: CONTRACT, candidatesPath: CANDIDATES_VALID });
  lint(run);
  budget(run);
  curator(run, CURATOR_RESOLVED);

  // Edited after run start: meta.json's glossaryHash was pinned before this
  // write, so the next recompute must disagree with it.
  writeFileSync(
    layerPath,
    JSON.stringify([{ id: 'verdict-drift-term', canonical: { en: 'Verdict Term Edited' } }]) + '\n',
  );

  const { record } = validate(run);
  assert.notEqual(record.verdict, 'QUALIFIED');
  const glossary = condition(record, 'glossary/no-drift');
  assert.equal(glossary.ok, false);
  assert.notEqual(glossary.detail.current, glossary.detail.pinnedAtRunStart);
});

test('an open curator finding is rejected', () => {
  const run = freshRunWithCandidates('wos-verdict-curator-open-', CANDIDATES_VALID);
  lint(run);
  budget(run);
  curator(run, CURATOR_OPEN);

  const { record } = validate(run);
  assert.notEqual(record.verdict, 'QUALIFIED');
  const curatorCondition = condition(record, 'curator/all-resolved');
  assert.equal(curatorCondition.ok, false);
  assert.equal(curatorCondition.detail.open, 1);
});

test('`wos delivery validate` exits 0 for a clean run', async () => {
  const run = buildCleanRun('wos-verdict-cli-ok-');
  const { exitCode, stdout } = await captureStdout(() =>
    main([
      'delivery',
      'validate',
      '--bindings',
      run.bindingsPath,
      '--run',
      run.runId,
      '--brief',
      run.briefPath,
      '--contract',
      CONTRACT,
    ]),
  );
  assert.equal(exitCode, 0);
  const envelope = JSON.parse(stdout) as { verdict: string; findings: unknown[]; meta: { record: { verdict: string } } };
  assert.equal(envelope.verdict, 'OK');
  assert.deepEqual(envelope.findings, []);
  assert.equal(envelope.meta.record.verdict, 'QUALIFIED');
});

test('`wos delivery validate` exits 1 for a run with an open curator finding', async () => {
  const run = freshRunWithCandidates('wos-verdict-cli-reject-', CANDIDATES_VALID);
  lint(run);
  budget(run);
  curator(run, CURATOR_OPEN);
  const { exitCode, stdout } = await captureStdout(() =>
    main([
      'delivery',
      'validate',
      '--bindings',
      run.bindingsPath,
      '--run',
      run.runId,
      '--brief',
      run.briefPath,
      '--contract',
      CONTRACT,
    ]),
  );
  assert.equal(exitCode, 1);
  const envelope = JSON.parse(stdout) as { verdict: string; meta: { record: { verdict: string } } };
  assert.equal(envelope.verdict, 'FINDINGS');
  assert.equal(envelope.meta.record.verdict, 'DRAFT_WITH_CONCERNS');
});
