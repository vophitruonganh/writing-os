// Task F1: the decision ledger. `wos delivery validate` is the only writer
// of `writing/memory.jsonl` (src/delivery/ledger.ts), appending one receipt
// per terminal verdict -- QUALIFIED and every rejection alike, since a
// ledger of only successes cannot answer Phase F2's "why was this rejected".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InputError } from '../src/errors.ts';
import { runStart } from '../src/delivery/run.ts';
import { submitCandidates, submitCurator } from '../src/delivery/submit.ts';
import { checkBudget } from '../src/delivery/budget.ts';
import { runLintForRun } from '../src/lint/run.ts';
import { validateDelivery } from '../src/delivery/verdict.ts';
import { appendReceipt, readLedger, type LedgerReceipt } from '../src/delivery/ledger.ts';
import type { Bindings } from '../src/config/bindings.ts';

const CONTRACT = 'tests/fixtures/delivery/contracts/valid.json';
const CANDIDATES_VALID = 'tests/fixtures/delivery/candidates/valid.json';
const CURATOR_RESOLVED = 'tests/fixtures/delivery/curator/all-resolved.json';

type Run = { root: string; bindingsPath: string; briefPath: string; runId: string; dir: string };

// Bindings.jsonc's own comment (line 2) makes it invalid strict JSON, so a
// mutation here writes a fresh literal rather than JSON.parse + edit --
// mirrors tests/delivery-budget.test.ts's string-replace approach one step
// further, since the field being added (`ledger`) does not exist in the
// fixture at all yet for a replace to target.
function ledgerBindingsText(ledgerPath: string): string {
  return JSON.stringify({
    product: 'fixture-delivery',
    locales: ['en', 'vi'],
    i18n: [{ path: 'locales/{locale}/*.json', format: 'nested-json' }],
    componentMap: { 'error-message': 'errors.*' },
    budgets: { 'error-message': 160 },
    evidenceRefPatterns: ['^ticket-\\d+$'],
    keyNaming: { pattern: '<domain>.<component>.<slug>', slugMaxWords: 4 },
    ledger: ledgerPath,
  });
}

// Every test needs its own throwaway copy of the fixture product -- mirrors
// tests/delivery-verdict.test.ts's freshRun -- but with `ledger` configured
// in bindings.jsonc so `wos delivery validate` has somewhere to append.
function freshRunWithLedger(prefix: string, ledgerPath = 'writing/memory.jsonl'): Run {
  const root = mkdtempSync(join(tmpdir(), prefix));
  cpSync('tests/fixtures/delivery/writing', join(root, 'writing'), { recursive: true });
  const bindingsPath = join(root, 'writing', 'bindings.jsonc');
  writeFileSync(bindingsPath, ledgerBindingsText(ledgerPath));
  const briefPath = join(root, 'brief.json');
  cpSync('tests/fixtures/delivery/briefs/valid.json', briefPath);
  const { runId, dir } = runStart({ briefPath, bindingsPath });
  return { root, bindingsPath, briefPath, runId, dir };
}

// Same fixture product, but bindings.jsonc has no `ledger` field at all --
// the shared fixture every other delivery test already uses, which is
// exactly the "not configured" case this file needs to prove writes nothing.
function freshRunWithoutLedger(prefix: string): Run {
  const root = mkdtempSync(join(tmpdir(), prefix));
  cpSync('tests/fixtures/delivery/writing', join(root, 'writing'), { recursive: true });
  const briefPath = join(root, 'brief.json');
  cpSync('tests/fixtures/delivery/briefs/valid.json', briefPath);
  const bindingsPath = join(root, 'writing', 'bindings.jsonc');
  const { runId, dir } = runStart({ briefPath, bindingsPath });
  return { root, bindingsPath, briefPath, runId, dir };
}

function freshRunWithCandidates(prefix: string, candidatesPath: string): Run {
  const run = freshRunWithLedger(prefix);
  submitCandidates({
    runId: run.runId,
    bindingsPath: run.bindingsPath,
    briefPath: run.briefPath,
    contractPath: CONTRACT,
    candidatesPath,
  });
  return run;
}

function validate(run: Run): ReturnType<typeof validateDelivery> {
  return validateDelivery({
    runId: run.runId,
    bindingsPath: run.bindingsPath,
    briefPath: run.briefPath,
    contractPath: CONTRACT,
  });
}

// Every condition delivery validate checks passes -- mirrors
// tests/delivery-verdict.test.ts's buildCleanRun.
function buildCleanRun(prefix: string): Run {
  const run = freshRunWithCandidates(prefix, CANDIDATES_VALID);
  const round = runLintForRun({ runId: run.runId, bindingsPath: run.bindingsPath, briefPath: run.briefPath });
  assert.equal(round.errorCount, 0, 'fixture candidates were expected to lint clean');
  checkBudget({ runId: run.runId, bindingsPath: run.bindingsPath, briefPath: run.briefPath, contractPath: CONTRACT });
  submitCurator({ runId: run.runId, bindingsPath: run.bindingsPath, curatorPath: CURATOR_RESOLVED });
  return run;
}

function ledgerPath(run: Run): string {
  return join(run.root, 'writing', 'memory.jsonl');
}

// A minimal but fully-shaped Bindings literal for tests that exercise
// appendReceipt/readLedger directly, without needing a whole run directory
// -- same pattern tests/rules-content.test.ts and tests/glossary-compile.test.ts
// already use for hand-built Bindings.
function makeLedgerBindings(root: string): Bindings {
  return {
    product: 'test-product',
    locales: ['en'],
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
    ledger: 'memory.jsonl',
    root,
  };
}

test('a QUALIFIED validate appends exactly one ledger line', () => {
  const run = buildCleanRun('wos-ledger-qualified-');
  const { record } = validate(run);
  assert.equal(record.verdict, 'QUALIFIED');
  const lines = readFileSync(ledgerPath(run), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const receipt = JSON.parse(lines[0]!) as LedgerReceipt;
  assert.equal(receipt.verdict, 'QUALIFIED');
  assert.equal(receipt.runId, run.runId);
  assert.equal(receipt.briefId, 'brief-payment-timeout-001');
  assert.deepEqual(receipt.failedConditions, []);
  assert.deepEqual(receipt.locales, ['en', 'vi']);
  assert.equal(receipt.priorSessions, 0);
});

test('a rejected validate also appends, carrying its failed condition ids', () => {
  // No candidates/lint/budget/curator submitted at all -- several conditions
  // fail honestly (no contract pinned, no lint round, no budget check, no
  // curator review) while brief/evidence-resolves and brief/matches-run
  // still pass, so this lands on DRAFT_WITH_CONCERNS rather than
  // BLOCKED_BY_EVIDENCE. Either way it is a rejection, and a ledger of only
  // successes teaches nothing (Task F1 plan notes).
  const run = freshRunWithLedger('wos-ledger-rejected-');
  const { record } = validate(run);
  assert.notEqual(record.verdict, 'QUALIFIED');
  const failedIds = record.conditions.filter((c) => !c.ok).map((c) => c.id).sort();
  assert.ok(failedIds.length > 0, 'expected this incomplete run to genuinely fail some condition');

  const lines = readFileSync(ledgerPath(run), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const receipt = JSON.parse(lines[0]!) as LedgerReceipt;
  assert.equal(receipt.verdict, record.verdict);
  assert.deepEqual([...receipt.failedConditions].sort(), failedIds);
});

test('two identical validates append two lines and the file stays valid JSONL', () => {
  const run = buildCleanRun('wos-ledger-twice-');
  validate(run);
  validate(run);
  const raw = readFileSync(ledgerPath(run), 'utf8');
  const lines = raw.trim().split('\n');
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.doesNotThrow(() => JSON.parse(line));
  }
  assert.equal(raw.endsWith('\n'), true);
});

test('a bindings file with no ledger path configured writes nothing and does not throw', () => {
  const run = freshRunWithoutLedger('wos-ledger-unconfigured-');
  assert.doesNotThrow(() => validate(run));
  assert.equal(existsSync(join(run.root, 'writing', 'memory.jsonl')), false);
});

test('readLedger tolerates a trailing newline and parses the file back', () => {
  const root = mkdtempSync(join(tmpdir(), 'wos-ledger-read-'));
  const bindings = makeLedgerBindings(root);
  const path = join(root, 'memory.jsonl');
  const receiptA: LedgerReceipt = {
    briefId: 'brief-a',
    runId: 'aaaaaaaaaaaa',
    verdict: 'QUALIFIED',
    glossaryHash: 'sha256:aaa',
    locales: ['en'],
    failedConditions: [],
    priorSessions: 0,
  };
  const receiptB: LedgerReceipt = {
    briefId: 'brief-a',
    runId: 'bbbbbbbbbbbb',
    verdict: 'DRAFT_WITH_CONCERNS',
    glossaryHash: 'sha256:aaa',
    locales: ['en'],
    failedConditions: ['lint/latest-round-clean'],
    priorSessions: 1,
  };
  appendReceipt(bindings, receiptA);
  appendReceipt(bindings, receiptB);
  assert.equal(readFileSync(path, 'utf8').endsWith('\n'), true);
  const parsed = readLedger(path);
  assert.deepEqual(parsed, [receiptA, receiptB]);
});

test('readLedger raises InputError naming the line number of a malformed entry', () => {
  const root = mkdtempSync(join(tmpdir(), 'wos-ledger-malformed-'));
  const path = join(root, 'memory.jsonl');
  const good: LedgerReceipt = {
    briefId: 'brief-a',
    runId: 'aaaaaaaaaaaa',
    verdict: 'QUALIFIED',
    glossaryHash: 'sha256:aaa',
    locales: ['en'],
    failedConditions: [],
    priorSessions: 0,
  };
  writeFileSync(path, JSON.stringify(good) + '\n' + 'not json at all\n');
  assert.throws(() => readLedger(path), /malformed ledger entry at line 2/);
});

// Regression: any valid JSON scalar (a bare number, string, or null) parsed
// without error and flowed out typed as LedgerReceipt, collapsing "corrupt"
// into "well-formed but not matching" for any downstream filter by briefId.
test('readLedger rejects a line that is valid JSON but not a receipt shape', () => {
  const root = mkdtempSync(join(tmpdir(), 'wos-ledger-scalar-'));
  const path = join(root, 'memory.jsonl');
  writeFileSync(path, '42\n"just a string"\nnull\n');
  assert.throws(() => readLedger(path), /malformed ledger entry at line 1/);
});

test('readLedger rejects an empty object', () => {
  const root = mkdtempSync(join(tmpdir(), 'wos-ledger-empty-obj-'));
  const path = join(root, 'memory.jsonl');
  writeFileSync(path, '{}\n');
  assert.throws(() => readLedger(path), /malformed ledger entry at line 1/);
});

test('readLedger rejects a receipt whose verdict is not one of the three known names', () => {
  const root = mkdtempSync(join(tmpdir(), 'wos-ledger-bad-verdict-'));
  const path = join(root, 'memory.jsonl');
  const bad = {
    briefId: 'brief-a',
    runId: 'aaaaaaaaaaaa',
    verdict: 'MAYBE',
    glossaryHash: 'sha256:aaa',
    locales: ['en'],
    failedConditions: [],
    priorSessions: 0,
  };
  writeFileSync(path, JSON.stringify(bad) + '\n');
  assert.throws(() => readLedger(path), /malformed ledger entry at line 1/);
});

test('readLedger on a path that does not exist yet returns an empty array', () => {
  const root = mkdtempSync(join(tmpdir(), 'wos-ledger-missing-'));
  assert.deepEqual(readLedger(join(root, 'memory.jsonl')), []);
});

// Regression: appendReceipt joined bindings.root with bindings.ledger with no
// containment check, so a ledger path pointing inside .wos/run/<id>/ would
// append a JSONL receipt after a run artefact's closing brace and corrupt the
// tamper-evident manifest Phase D's honesty argument rests on.
test('appendReceipt refuses a ledger path inside the kernel-owned .wos/ directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'wos-ledger-wos-'));
  const bindings = { ...makeLedgerBindings(root), ledger: '.wos/run/some-run/manifest.json' };
  assert.throws(
    () => appendReceipt(bindings, {
      briefId: 'brief-a',
      runId: 'aaaaaaaaaaaa',
      verdict: 'QUALIFIED',
      glossaryHash: 'sha256:aaa',
      locales: ['en'],
      failedConditions: [],
      priorSessions: 0,
    }),
    (error: unknown) => error instanceof InputError && /\.wos\//.test(error.message),
  );
  assert.equal(existsSync(join(root, '.wos')), false);
});

// Regression: `ledger: "../../../etc/whatever"` resolved and wrote outside
// the product root entirely, with nothing catching it beyond "is a
// non-empty string" at config-load time (src/config/bindings.ts).
test('appendReceipt refuses a ledger path that escapes the product root', () => {
  const root = mkdtempSync(join(tmpdir(), 'wos-ledger-escape-'));
  const bindings = { ...makeLedgerBindings(root), ledger: '../../../outside.jsonl' };
  assert.throws(
    () => appendReceipt(bindings, {
      briefId: 'brief-a',
      runId: 'aaaaaaaaaaaa',
      verdict: 'QUALIFIED',
      glossaryHash: 'sha256:aaa',
      locales: ['en'],
      failedConditions: [],
      priorSessions: 0,
    }),
    (error: unknown) => error instanceof InputError && /product root/.test(error.message),
  );
});

// Regression: an fs failure inside appendReceipt (e.g. a path component that
// is a file, not a directory) propagated as a bare "EEXIST: ..." message
// that never named the `ledger` field, so a QUALIFIED delivery came back as
// an unexplained ERROR/exit 2 with no way to tell the ledger caused it.
test('appendReceipt names the ledger field when the underlying write fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'wos-ledger-blocked-'));
  writeFileSync(join(root, 'blocked'), 'this is a file, not a directory');
  const bindings = { ...makeLedgerBindings(root), ledger: 'blocked/memory.jsonl' };
  assert.throws(
    () => appendReceipt(bindings, {
      briefId: 'brief-a',
      runId: 'aaaaaaaaaaaa',
      verdict: 'QUALIFIED',
      glossaryHash: 'sha256:aaa',
      locales: ['en'],
      failedConditions: [],
      priorSessions: 0,
    }),
    (error: unknown) =>
      error instanceof InputError && /cannot append to ledger blocked\/memory\.jsonl/.test(error.message),
  );
});
