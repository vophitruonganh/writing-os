// The existing verdict suite forges ONE file at a time. This one forges the
// whole run consistently -- lint report, budget report, manifest, and the
// sidecar that pins the manifest -- because that is the attack a determined
// agent would actually run, and because the answer kept flipping when it was
// checked by hand. A question that has to be re-answered is a missing test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { runStart } from '../src/delivery/run.ts';
import { submitCandidates, submitCurator } from '../src/delivery/submit.ts';
import { checkBudget } from '../src/delivery/budget.ts';
import { runLintForRun } from '../src/lint/run.ts';
import { validateDelivery } from '../src/delivery/verdict.ts';

const CONTRACT = 'tests/fixtures/delivery/contracts/valid.json';
const CANDIDATES_OVER_BUDGET = 'tests/fixtures/delivery/candidates/over-budget.json';
const CURATOR_RESOLVED = 'tests/fixtures/delivery/curator/all-resolved.json';

type Run = { bindingsPath: string; briefPath: string; runId: string; dir: string };

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

// A run that genuinely fails: over-budget candidates, one honest lint round,
// one honest budget check, and a curator with nothing open. Everything the
// forger would want to hide is real.
function dirtyRun(prefix: string): Run {
  const root = mkdtempSync(join(tmpdir(), prefix));
  cpSync('tests/fixtures/delivery/writing', join(root, 'writing'), { recursive: true });
  const briefPath = join(root, 'brief.json');
  cpSync('tests/fixtures/delivery/briefs/valid.json', briefPath);
  const bindingsPath = join(root, 'writing', 'bindings.jsonc');
  const { runId, dir } = runStart({ briefPath, bindingsPath });
  const run = { bindingsPath, briefPath, runId, dir };
  submitCandidates({
    runId,
    bindingsPath,
    briefPath,
    contractPath: CONTRACT,
    candidatesPath: CANDIDATES_OVER_BUDGET,
  });
  runLintForRun({ runId, bindingsPath, briefPath });
  checkBudget({ runId, bindingsPath, briefPath, contractPath: CONTRACT });
  submitCurator({ runId, bindingsPath, curatorPath: CURATOR_RESOLVED });
  return run;
}

function verdictOf(run: Run): { verdict: string; failed: string[] } {
  const { record } = validateDelivery({
    runId: run.runId,
    bindingsPath: run.bindingsPath,
    briefPath: run.briefPath,
    contractPath: CONTRACT,
  });
  return {
    verdict: record.verdict,
    failed: record.conditions.filter((c) => !c.ok).map((c) => c.id),
  };
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

// Rewrites every artefact the verdict reads, then makes the manifest and its
// sidecar agree with the rewritten bytes. This is the maximal filesystem-level
// forgery: nothing is left inconsistent for a hash check to notice.
function forgeEverything(run: Run): void {
  const lintPath = join(run.dir, 'lint', '000.json');
  const lint = readJson(lintPath);
  lint.findings = [];
  const lintMeta = lint.meta as Record<string, unknown> | undefined;
  if (lintMeta !== undefined) lintMeta.errorCount = 0;
  writeFileSync(lintPath, JSON.stringify(lint, null, 2) + '\n');

  const budgetPath = join(run.dir, 'budget.json');
  if (existsSync(budgetPath)) {
    const budget = readJson(budgetPath);
    const entries = budget.entries as Record<string, unknown>[] | undefined;
    if (entries !== undefined) for (const entry of entries) entry.overBudget = false;
    writeFileSync(budgetPath, JSON.stringify(budget, null, 2) + '\n');
  }

  const manifestPath = join(run.dir, 'manifest.json');
  const manifest = readJson(manifestPath) as { files: { path: string; sha256: string }[] };
  for (const file of manifest.files) {
    const full = join(run.dir, file.path);
    if (existsSync(full)) file.sha256 = sha256(readFileSync(full, 'utf8'));
  }
  const manifestBytes = JSON.stringify(manifest, null, 2) + '\n';
  writeFileSync(manifestPath, manifestBytes);

  writeFileSync(`${run.dir}.manifest.sha256`, sha256(manifestBytes));
}

test('the control is genuinely dirty, or the forgery test proves nothing', () => {
  const run = dirtyRun('wos-forge-control-');
  const before = verdictOf(run);
  assert.notEqual(before.verdict, 'QUALIFIED');
  assert.ok(
    before.failed.includes('budget/checked-and-within-limit'),
    `expected a real budget failure, got: ${before.failed.join(',')}`,
  );
});

// This test asserts a LIMIT, not a protection, and it is deliberate. A run
// directory is filesystem state the same actor can write, so no amount of
// additional files inside that trust domain can defeat an actor willing to
// keep them all consistent -- a sidecar raises the cost, it does not close
// the hole. Closing it needs something the actor does not control: a
// signature under a key it lacks, or independent re-derivation outside the
// run, which is what the CI verdict job is for.
//
// It is written as a tripwire. If someone later closes the gap this test
// starts failing, and that is the moment to delete it and update spec §4.5 --
// not to weaken it. It exists because this question was answered three
// different ways by hand before anyone wrote it down.
test('KNOWN LIMIT: a fully consistent filesystem forgery does reach QUALIFIED', () => {
  const run = dirtyRun('wos-forge-full-');
  assert.notEqual(verdictOf(run).verdict, 'QUALIFIED', 'precondition: the run must start dirty');

  forgeEverything(run);

  const after = verdictOf(run);
  assert.equal(
    after.verdict,
    'QUALIFIED',
    `the gap may have been closed (verdict ${after.verdict}, failures ${after.failed.join(',') || 'none'}). If so, delete this test and update spec section 4.5 rather than weakening it.`,
  );
});

test('rewriting the manifest without the sidecar is caught by the sidecar', () => {
  const run = dirtyRun('wos-forge-sidecar-');
  const manifestPath = join(run.dir, 'manifest.json');
  const manifest = readJson(manifestPath) as { files: { path: string; sha256: string }[] };
  const lintPath = join(run.dir, 'lint', '000.json');
  const lint = readJson(lintPath);
  lint.findings = [];
  writeFileSync(lintPath, JSON.stringify(lint, null, 2) + '\n');
  for (const file of manifest.files) {
    const full = join(run.dir, file.path);
    if (existsSync(full)) file.sha256 = sha256(readFileSync(full, 'utf8'));
  }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  const after = verdictOf(run);
  assert.ok(
    after.failed.includes('manifest/intact'),
    `the sidecar should have caught a manifest rewrite; failures were: ${after.failed.join(',')}`,
  );
});
