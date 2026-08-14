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
import { createHash } from 'node:crypto';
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

// Phase E-F review finding 1: patching a kernel-written file *and*
// recomputing its row in manifest.json used to leave manifest.json
// "intact" -- manifest.json only compares each listed file against a hash
// it stores about itself, so a forger who rewrites both together produces
// a manifest that is internally self-consistent with the forged bytes. This
// reproduces that exact forgery (lint/000.json and budget.json rewritten
// clean, manifest.json's rows for both patched to match) and asserts the
// verdict is no longer QUALIFIED -- manifest.json itself is now checked
// against a sidecar hash living outside the run directory
// (src/delivery/run.ts's manifestSidecarPath), which the forger below never
// touches.
test('Phase E-F review finding 1 repro: a manifest.json self-consistently patched to match forged evidence is still caught', () => {
  const run = freshRunWithCandidates('wos-verdict-manifest-forge-', CANDIDATES_OVER_BUDGET);
  const round = lint(run);
  assert.ok(round.errorCount > 0, 'fixture was expected to genuinely fail lint first');
  const budgetResult = budget(run);
  assert.ok(budgetResult.findings.length > 0, 'fixture was expected to genuinely fail budget first');
  curator(run, CURATOR_RESOLVED);

  const rehash = (content: string): string => createHash('sha256').update(content).digest('hex');

  const lintPath = join(run.dir, 'lint', '000.json');
  const forgedLint = JSON.parse(readFileSync(lintPath, 'utf8')) as {
    findings: unknown[];
    meta: Record<string, unknown>;
  };
  forgedLint.findings = [];
  forgedLint.meta.errorCount = 0;
  const forgedLintContent = JSON.stringify(forgedLint, null, 2) + '\n';
  writeFileSync(lintPath, forgedLintContent);

  const budgetPath = join(run.dir, 'budget.json');
  const forgedBudget = JSON.parse(readFileSync(budgetPath, 'utf8')) as { entries: { overBudget: boolean }[] };
  for (const entry of forgedBudget.entries) entry.overBudget = false;
  const forgedBudgetContent = JSON.stringify(forgedBudget, null, 2) + '\n';
  writeFileSync(budgetPath, forgedBudgetContent);

  const manifestPath = join(run.dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    version: 1;
    files: { path: string; sha256: string }[];
  };
  for (const file of manifest.files) {
    if (file.path === 'lint/000.json') file.sha256 = rehash(forgedLintContent);
    if (file.path === 'budget.json') file.sha256 = rehash(forgedBudgetContent);
  }
  // Patched to look internally consistent -- every file the manifest lists
  // now really does hash to what its row claims. The one thing this forger
  // has not touched is the sidecar outside the run directory.
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  assert.deepEqual(verifyManifest(run.dir).tampered, ['manifest.json']);

  const { record } = validate(run);
  assert.notEqual(record.verdict, 'QUALIFIED', 'a self-consistently forged manifest.json must not qualify');
  const manifestCondition = condition(record, 'manifest/intact');
  assert.equal(manifestCondition.ok, false);
  assert.deepEqual(manifestCondition.detail.tampered, ['manifest.json']);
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

// Task E1: the cap still has to bound a single delivery session -- otherwise
// it bounds nothing at all. Four `wos lint --run` calls inside one run
// directory, no restart in between, must still fail the condition.
test('four genuine lint rounds within a single run are rejected on repair_rounds, not on manifest', () => {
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

// Phase D review finding 1: a clean lint round must not still read as
// evidence for candidate bytes that were resubmitted afterward.
test('resubmitting candidates after a clean lint round is rejected on lint/covers-current-candidates', () => {
  const run = freshRunWithCandidates('wos-verdict-lint-stale-', CANDIDATES_VALID);
  const round = lint(run);
  assert.equal(round.errorCount, 0, 'first submission was expected to lint clean');

  // Re-submitted through the sanctioned path -- the same mechanism a
  // legitimate repair round uses -- without linting again afterward.
  submitCandidates({
    runId: run.runId,
    bindingsPath: run.bindingsPath,
    briefPath: run.briefPath,
    contractPath: CONTRACT,
    candidatesPath: CANDIDATES_OVER_BUDGET,
  });
  budget(run);
  curator(run, CURATOR_RESOLVED);

  const { record } = validate(run);
  assert.notEqual(record.verdict, 'QUALIFIED');
  assert.equal(condition(record, 'lint/covers-current-candidates').ok, false);
  // The stale round itself still reads as clean, read at face value --
  // covers-current-candidates, not latest-round-clean, is what catches this.
  assert.equal(condition(record, 'lint/latest-round-clean').ok, true);

  const direct = lint(run);
  assert.ok(direct.errorCount > 0, 'the resubmitted candidates were expected to genuinely fail lint');
});

// Phase D review findings 2 and 4: the exact FORGERY 2 repro -- submit
// against the real two-locale contract, then swap in a narrower contract
// only at `delivery validate` time. Closed twice over: the contract pin
// (finding 4) rejects the swapped file outright, and the locale-completeness
// condition (finding 2) no longer reads its required set from whatever
// `--contract` is passed here at all.
test('swapping to a narrower --contract only at validate time is rejected, and the locale condition still reads meta.locales', () => {
  const run = freshRunWithCandidates('wos-verdict-contract-swap-', CANDIDATES_VALID);
  lint(run);
  budget(run);
  curator(run, CURATOR_RESOLVED);

  const narrowContractPath = join(run.root, 'contract-en-only.json');
  const narrowed = JSON.parse(readFileSync(CONTRACT, 'utf8')) as Record<string, unknown>;
  narrowed.locales = ['en'];
  writeFileSync(narrowContractPath, JSON.stringify(narrowed, null, 2));

  const { record } = validateDelivery({
    runId: run.runId,
    bindingsPath: run.bindingsPath,
    briefPath: run.briefPath,
    contractPath: narrowContractPath,
  });
  assert.notEqual(record.verdict, 'QUALIFIED');
  assert.equal(condition(record, 'contract/matches-run').ok, false);
  const locales = condition(record, 'candidates/all-contract-locales-present');
  assert.deepEqual(locales.detail.requiredLocales, ['en', 'vi']);
  assert.equal(
    locales.ok,
    true,
    "candidates cover both of the brief's locales regardless of the narrower contract passed at validate time",
  );
});

// Phase D review finding 3: the exact repro -- a run genuinely
// BLOCKED_BY_EVIDENCE because its evidence file was deleted must not be
// laundered into a pass by swapping in a different brief file, with
// different evidence_refs, at validate time.
test('swapping --brief at validate time does not launder deleted evidence into a pass', () => {
  const run = buildCleanRun('wos-verdict-brief-swap-');
  const evidencePath = join(run.root, 'writing', 'evidence', 'payment-timeout.md');
  unlinkSync(evidencePath);

  const blocked = validate(run);
  assert.equal(blocked.record.verdict, 'BLOCKED_BY_EVIDENCE');

  const swappedBriefPath = join(run.root, 'brief-swapped.json');
  const swapped = JSON.parse(readFileSync(run.briefPath, 'utf8')) as Record<string, unknown>;
  swapped.evidence_refs = ['ticket-42']; // resolves against bindings' own evidenceRefPatterns
  writeFileSync(swappedBriefPath, JSON.stringify(swapped, null, 2));

  const { record } = validateDelivery({
    runId: run.runId,
    bindingsPath: run.bindingsPath,
    briefPath: swappedBriefPath,
    contractPath: CONTRACT,
  });
  assert.equal(record.verdict, 'BLOCKED_BY_EVIDENCE');
  assert.equal(condition(record, 'brief/matches-run').ok, false);
});

// Phase D review finding 7: a run the curator agent never touched must not
// be indistinguishable from one that reviewed and found nothing.
test('a run with no curator submission at all is rejected on curator/reviewed', () => {
  const run = freshRunWithCandidates('wos-verdict-no-curator-', CANDIDATES_VALID);
  lint(run);
  budget(run);

  const { record } = validate(run);
  assert.notEqual(record.verdict, 'QUALIFIED');
  assert.equal(condition(record, 'curator/all-resolved').ok, true, 'absence still reads as zero open findings');
  assert.equal(condition(record, 'curator/reviewed').ok, false);
});

// Task E1 supersedes Phase D review finding 8's fix: that fix made the cap
// cumulative across every sibling run sharing a briefId, specifically so
// that burning the cap in one run directory and restarting could not reset
// it for free. Measured consequence: a brief worked on honestly four times,
// one clean round each, could never qualify again -- worse than the forgery
// it prevented, since restarting via `run start` produces a fresh, honest
// run rather than forging anything. The cap now bounds only the run
// directory it is asked about; a prior session that burned its own cap does
// not reach into a later, honest one.
test('a run whose sibling burned its own cap still qualifies on a clean round', () => {
  const run = freshRunWithCandidates('wos-verdict-rounds-sibling-', CANDIDATES_VALID);
  lint(run);
  lint(run);
  lint(run);
  lint(run);
  budget(run);
  curator(run, CURATOR_RESOLVED);
  const first = validate(run);
  assert.notEqual(first.record.verdict, 'QUALIFIED');
  assert.equal(condition(first.record, 'lint/repair-rounds-within-cap').ok, false);

  const { runId: secondRunId, dir: secondDir } = runStart({
    briefPath: run.briefPath,
    bindingsPath: run.bindingsPath,
  });
  assert.notEqual(secondRunId, run.runId);
  const second: Run = { root: run.root, bindingsPath: run.bindingsPath, briefPath: run.briefPath, runId: secondRunId, dir: secondDir };
  submitCandidates({
    runId: secondRunId,
    bindingsPath: run.bindingsPath,
    briefPath: run.briefPath,
    contractPath: CONTRACT,
    candidatesPath: CANDIDATES_VALID,
  });
  lint(second);
  budget(second);
  curator(second, CURATOR_RESOLVED);

  const { record } = validate(second);
  assert.equal(record.verdict, 'QUALIFIED', "a sibling's burned cap must not reach into this honest session");
  const rounds = condition(record, 'lint/repair-rounds-within-cap');
  assert.equal(rounds.ok, true);
  assert.deepEqual(rounds.detail, { rounds: 1, cap: 3 });
  assert.equal(record.priorSessions, 1, 'the first, capped-out run is still visible as a prior session');
});

// Task E1: the Phase D fix made the cap cumulative per briefId forever, so a
// brief worked on honestly four separate times could never qualify again
// even with a clean lint round each time. The cap must bound repair rounds
// inside one delivery session (this run directory), not the brief's whole
// lifetime -- restarting via `run start` produces a fresh, honest run, it
// does not forge anything (see the plan's "Design decisions locked here").
test('four honest delivery sessions of the same brief all reach QUALIFIED', () => {
  const first = freshRunWithCandidates('wos-verdict-sessions-', CANDIDATES_VALID);
  const firstRound = lint(first);
  assert.equal(firstRound.errorCount, 0, 'fixture candidates were expected to lint clean');
  budget(first);
  curator(first, CURATOR_RESOLVED);
  let last = validate(first);
  assert.equal(last.record.verdict, 'QUALIFIED', 'the first honest session must qualify');

  const { bindingsPath, briefPath, root } = first;
  for (let session = 2; session <= 4; session += 1) {
    const { runId, dir } = runStart({ briefPath, bindingsPath });
    const run: Run = { root, bindingsPath, briefPath, runId, dir };
    submitCandidates({ runId, bindingsPath, briefPath, contractPath: CONTRACT, candidatesPath: CANDIDATES_VALID });
    const round = lint(run);
    assert.equal(round.errorCount, 0, `session ${session}'s candidates were expected to lint clean`);
    budget(run);
    curator(run, CURATOR_RESOLVED);
    last = validate(run);
  }
  assert.equal(
    last.record.verdict,
    'QUALIFIED',
    'a brief honestly delivered four separate times, one clean round each, must still qualify on the fourth',
  );
});

// Task E1: prior sessions on the same brief are surfaced to a human
// reviewer on the record, but must never gate the verdict -- a cap exists to
// stop a machine looping forever inside one delivery, not to bound a brief's
// whole lifetime.
test('priorSessions counts sibling runs on the record without affecting the verdict', () => {
  const run = buildCleanRun('wos-verdict-priorsessions-');
  const first = validate(run);
  assert.equal(first.record.verdict, 'QUALIFIED');
  assert.equal(first.record.priorSessions, 0, 'a brand new run has no sibling sessions yet');

  const { runId: secondRunId, dir: secondDir } = runStart({
    briefPath: run.briefPath,
    bindingsPath: run.bindingsPath,
  });
  const second: Run = {
    root: run.root,
    bindingsPath: run.bindingsPath,
    briefPath: run.briefPath,
    runId: secondRunId,
    dir: secondDir,
  };
  submitCandidates({
    runId: secondRunId,
    bindingsPath: run.bindingsPath,
    briefPath: run.briefPath,
    contractPath: CONTRACT,
    candidatesPath: CANDIDATES_VALID,
  });
  lint(second);
  budget(second);
  curator(second, CURATOR_RESOLVED);

  const { record } = validate(second);
  assert.equal(record.verdict, 'QUALIFIED', 'a second honest session on the same brief must still qualify');
  assert.equal(record.priorSessions, 1, 'exactly one sibling run existed before this one');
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
