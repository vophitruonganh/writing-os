// Task 4: kernel-produced evidence. Both `wos lint --run` and `wos budget
// check --run` write into a run directory purely from artefacts the kernel
// itself already owns (the run's submitted candidates, the brief, the
// contract, bindings.jsonc) -- no field an agent could set changes what
// gets written. The two things every test here cares about proving: the
// lint round index comes from counting `lint/` on disk (spec §4.5's
// `repair_rounds`), and budget.json never gets written as an empty pass
// when there is nothing to check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runStart, verifyManifest, writeOwned } from '../src/delivery/run.ts';
import { submitCandidates } from '../src/delivery/submit.ts';
import { checkBudget } from '../src/delivery/budget.ts';
import { runLintForRun } from '../src/lint/run.ts';
import { main } from '../src/cli.ts';

const CONTRACT = 'tests/fixtures/delivery/contracts/valid.json';

// Mirrors tests/delivery-submit.test.ts's freshRun: every test needs its own
// throwaway copy of the fixture product, since both lint and budget write
// filesystem state into the run directory.
function freshRun(prefix: string): { root: string; bindingsPath: string; briefPath: string; runId: string; dir: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  cpSync('tests/fixtures/delivery/writing', join(root, 'writing'), { recursive: true });
  const briefPath = join(root, 'brief.json');
  cpSync('tests/fixtures/delivery/briefs/valid.json', briefPath);
  const bindingsPath = join(root, 'writing', 'bindings.jsonc');
  const { runId, dir } = runStart({ briefPath, bindingsPath });
  return { root, bindingsPath, briefPath, runId, dir };
}

function freshRunWithCandidates(
  prefix: string,
  candidatesPath: string,
): { root: string; bindingsPath: string; briefPath: string; runId: string; dir: string } {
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

test('two successive lint --run calls produce lint/000.json and lint/001.json', () => {
  const run = freshRunWithCandidates('wos-lint-run-rounds-', 'tests/fixtures/delivery/candidates/valid.json');
  const first = runLintForRun({ runId: run.runId, bindingsPath: run.bindingsPath, briefPath: run.briefPath });
  const second = runLintForRun({ runId: run.runId, bindingsPath: run.bindingsPath, briefPath: run.briefPath });
  assert.equal(first.index, 0);
  assert.equal(second.index, 1);
  assert.ok(existsSync(join(run.dir, 'lint', '000.json')));
  assert.ok(existsSync(join(run.dir, 'lint', '001.json')));
  assert.equal(first.errorCount, 0);
  assert.equal(second.errorCount, 0);
  assert.deepEqual(verifyManifest(run.dir), { ok: true, tampered: [], unknown: [], missing: [] });
});

test('the lint round index is derived from the lint directory, not from any field a caller supplies', () => {
  const run = freshRunWithCandidates('wos-lint-run-derived-', 'tests/fixtures/delivery/candidates/valid.json');
  const first = runLintForRun({ runId: run.runId, bindingsPath: run.bindingsPath, briefPath: run.briefPath });
  assert.equal(first.index, 0);
  // Plant a lint round through the same sanctioned writeOwned path but
  // outside runLintForRun -- simulating a round the function did not itself
  // just produce. If the index came from an internal counter instead of
  // counting the directory, the next call would still say 1.
  writeOwned(run.dir, 'lint/001.json', JSON.stringify({ command: 'lint', verdict: 'OK', findings: [], meta: {} }));
  const third = runLintForRun({ runId: run.runId, bindingsPath: run.bindingsPath, briefPath: run.briefPath });
  assert.equal(third.index, 2);
  assert.ok(existsSync(join(run.dir, 'lint', '002.json')));
});

test('lint --run on a run with no submitted candidates fails clearly rather than writing an empty pass', () => {
  const run = freshRun('wos-lint-run-empty-');
  assert.throws(
    () => runLintForRun({ runId: run.runId, bindingsPath: run.bindingsPath, briefPath: run.briefPath }),
    /no submitted candidates/,
  );
  assert.ok(!existsSync(join(run.dir, 'lint')));
});

test('a candidate over budget appears in budget.json with the measured and allowed lengths', () => {
  const run = freshRunWithCandidates('wos-budget-over-', 'tests/fixtures/delivery/candidates/over-budget.json');
  const { report, findings } = checkBudget({
    runId: run.runId,
    bindingsPath: run.bindingsPath,
    briefPath: run.briefPath,
    contractPath: CONTRACT,
  });
  assert.equal(report.allowed, 160);
  const en = report.entries.find((e) => e.locale === 'en')!;
  const vi = report.entries.find((e) => e.locale === 'vi')!;
  assert.equal(en.overBudget, true);
  assert.equal(en.length, 188);
  assert.equal(en.allowed, 160);
  assert.equal(vi.overBudget, false);
  assert.equal(vi.length, 71);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.locale, 'en');
  assert.ok(existsSync(join(run.dir, 'budget.json')));
  const written = JSON.parse(readFileSync(join(run.dir, 'budget.json'), 'utf8')) as { allowed: number };
  assert.equal(written.allowed, 160);
  assert.deepEqual(verifyManifest(run.dir), { ok: true, tampered: [], unknown: [], missing: [] });
});

test('a candidate within budget reports overBudget false and no findings', () => {
  const run = freshRunWithCandidates('wos-budget-within-', 'tests/fixtures/delivery/candidates/valid.json');
  const { report, findings } = checkBudget({
    runId: run.runId,
    bindingsPath: run.bindingsPath,
    briefPath: run.briefPath,
    contractPath: CONTRACT,
  });
  assert.equal(findings.length, 0);
  assert.ok(report.entries.every((e) => e.overBudget === false));
});

test('budget check on a run with no candidates fails clearly rather than writing an empty pass', () => {
  const run = freshRun('wos-budget-empty-');
  assert.throws(
    () =>
      checkBudget({
        runId: run.runId,
        bindingsPath: run.bindingsPath,
        briefPath: run.briefPath,
        contractPath: CONTRACT,
      }),
    /no submitted candidates/,
  );
  assert.ok(!existsSync(join(run.dir, 'budget.json')));
});

test('lint --run refuses to add evidence to a run that already fails manifest verification', () => {
  const run = freshRunWithCandidates('wos-lint-run-tampered-', 'tests/fixtures/delivery/candidates/valid.json');
  const metaPath = join(run.dir, 'meta.json');
  writeFileSync(metaPath, readFileSync(metaPath, 'utf8').replace('"runId"', '"runId "'));
  assert.throws(
    () => runLintForRun({ runId: run.runId, bindingsPath: run.bindingsPath, briefPath: run.briefPath }),
    new RegExp(`run ${run.runId} failed manifest verification`),
  );
});

test('budget check refuses to add evidence to a run that already fails manifest verification', () => {
  const run = freshRunWithCandidates('wos-budget-tampered-', 'tests/fixtures/delivery/candidates/valid.json');
  const metaPath = join(run.dir, 'meta.json');
  writeFileSync(metaPath, readFileSync(metaPath, 'utf8').replace('"runId"', '"runId "'));
  assert.throws(
    () =>
      checkBudget({
        runId: run.runId,
        bindingsPath: run.bindingsPath,
        briefPath: run.briefPath,
        contractPath: CONTRACT,
      }),
    new RegExp(`run ${run.runId} failed manifest verification`),
  );
});

// Phase D review finding 2: componentType (and therefore which budget entry
// governs the run) must come from the exact brief `run start` pinned, not
// from whatever `--brief` file a later `lint --run`/`budget check` call
// happens to be given. A brief that differs from the pin by even an
// unrelated field (here: `surface`, not `component_type`) must still be
// refused -- the check is a byte-for-byte pin, not a semantic diff.
test('lint --run refuses a --brief that does not match the one pinned at run start', () => {
  const run = freshRunWithCandidates('wos-lint-run-brief-swap-', 'tests/fixtures/delivery/candidates/valid.json');
  const swapped = JSON.parse(readFileSync(run.briefPath, 'utf8')) as Record<string, unknown>;
  swapped.surface = 'a different surface, same declared id';
  const swappedBriefPath = join(run.root, 'brief-swapped.json');
  writeFileSync(swappedBriefPath, JSON.stringify(swapped, null, 2));
  assert.throws(
    () => runLintForRun({ runId: run.runId, bindingsPath: run.bindingsPath, briefPath: swappedBriefPath }),
    new RegExp(`run ${run.runId} was started from a different brief`),
  );
  assert.ok(!existsSync(join(run.dir, 'lint')));
});

test('budget check refuses a --brief that does not match the one pinned at run start', () => {
  const run = freshRunWithCandidates('wos-budget-brief-swap-', 'tests/fixtures/delivery/candidates/valid.json');
  const swapped = JSON.parse(readFileSync(run.briefPath, 'utf8')) as Record<string, unknown>;
  swapped.surface = 'a different surface, same declared id';
  const swappedBriefPath = join(run.root, 'brief-swapped.json');
  writeFileSync(swappedBriefPath, JSON.stringify(swapped, null, 2));
  assert.throws(
    () =>
      checkBudget({
        runId: run.runId,
        bindingsPath: run.bindingsPath,
        briefPath: swappedBriefPath,
        contractPath: CONTRACT,
      }),
    new RegExp(`run ${run.runId} was started from a different brief`),
  );
  assert.ok(!existsSync(join(run.dir, 'budget.json')));
});

// Phase D review finding 3: `bindings.budgets` and `bindings.lint.severity`
// decide verdict conditions but were never pinned -- editing bindings.jsonc
// between `run start` and a later `lint`/`budget check` call must be refused
// the same way a swapped brief is, not silently accepted because the file
// still parses.
test('lint --run refuses bindings.jsonc edited after run start', () => {
  const run = freshRunWithCandidates('wos-lint-run-bindings-drift-', 'tests/fixtures/delivery/candidates/valid.json');
  const original = readFileSync(run.bindingsPath, 'utf8');
  writeFileSync(run.bindingsPath, original.replace('"error-message": 160', '"error-message": 160 '));
  assert.throws(
    () => runLintForRun({ runId: run.runId, bindingsPath: run.bindingsPath, briefPath: run.briefPath }),
    new RegExp(`run ${run.runId} was started from different bindings`),
  );
  assert.ok(!existsSync(join(run.dir, 'lint')));
});

test('budget check refuses bindings.jsonc edited after run start', () => {
  const run = freshRunWithCandidates('wos-budget-bindings-drift-', 'tests/fixtures/delivery/candidates/valid.json');
  const original = readFileSync(run.bindingsPath, 'utf8');
  writeFileSync(run.bindingsPath, original.replace('"error-message": 160', '"error-message": 4000'));
  assert.throws(
    () =>
      checkBudget({
        runId: run.runId,
        bindingsPath: run.bindingsPath,
        briefPath: run.briefPath,
        contractPath: CONTRACT,
      }),
    new RegExp(`run ${run.runId} was started from different bindings`),
  );
  assert.ok(!existsSync(join(run.dir, 'budget.json')));
});

test('`wos lint --run` exits 0 and reports the round for a clean run', async () => {
  const run = freshRunWithCandidates('wos-lint-run-cli-', 'tests/fixtures/delivery/candidates/valid.json');
  const { exitCode, stdout } = await captureStdout(() =>
    main(['lint', '--bindings', run.bindingsPath, '--run', run.runId, '--brief', run.briefPath]),
  );
  assert.equal(exitCode, 0);
  const envelope = JSON.parse(stdout) as { verdict: string; meta: { round: number } };
  assert.equal(envelope.verdict, 'OK');
  assert.equal(envelope.meta.round, 0);
});

test('`wos budget check` exits 1 and reports the overflow for an over-budget run', async () => {
  const run = freshRunWithCandidates('wos-budget-cli-', 'tests/fixtures/delivery/candidates/over-budget.json');
  const { exitCode, stdout } = await captureStdout(() =>
    main([
      'budget',
      'check',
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
  const envelope = JSON.parse(stdout) as { verdict: string; findings: unknown[] };
  assert.equal(envelope.verdict, 'FINDINGS');
  assert.equal(envelope.findings.length, 1);
});

test('`wos budget check` exits 0 for a within-budget run', async () => {
  const run = freshRunWithCandidates('wos-budget-cli-ok-', 'tests/fixtures/delivery/candidates/valid.json');
  const { exitCode, stdout } = await captureStdout(() =>
    main([
      'budget',
      'check',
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
  const envelope = JSON.parse(stdout) as { verdict: string };
  assert.equal(envelope.verdict, 'OK');
});
