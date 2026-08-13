import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runStart, verifyManifest } from '../src/delivery/run.ts';
import { submitCandidates, submitCurator } from '../src/delivery/submit.ts';
import { main } from '../src/cli.ts';

// Mirrors tests/delivery-run.test.ts's freshFixtureRoot: submission writes
// filesystem state into a run directory, so every test needs its own
// throwaway copy of the fixture product rather than sharing the run
// directory another test file's assertions depend on.
const CONTRACT = 'tests/fixtures/delivery/contracts/valid.json';

function freshRun(prefix: string): { root: string; bindingsPath: string; briefPath: string; runId: string; dir: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  cpSync('tests/fixtures/delivery/writing', join(root, 'writing'), { recursive: true });
  const briefPath = join(root, 'brief.json');
  cpSync('tests/fixtures/delivery/briefs/valid.json', briefPath);
  const bindingsPath = join(root, 'writing', 'bindings.jsonc');
  const { runId, dir } = runStart({ briefPath, bindingsPath });
  return { root, bindingsPath, briefPath, runId, dir };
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

test('a valid candidate submission lands and the manifest verifies', () => {
  const run = freshRun('wos-submit-candidates-');
  const { written } = submitCandidates({
    runId: run.runId,
    bindingsPath: run.bindingsPath,
    briefPath: run.briefPath,
    contractPath: CONTRACT,
    candidatesPath: 'tests/fixtures/delivery/candidates/valid.json',
  });
  assert.equal(written.length, 3);
  assert.deepEqual(
    written.map((c) => c.id),
    ['en-1', 'en-2', 'vi-1'],
  );
  assert.ok(existsSync(join(run.dir, 'candidates', 'en.json')));
  assert.ok(existsSync(join(run.dir, 'candidates', 'vi.json')));
  const enFile = JSON.parse(readFileSync(join(run.dir, 'candidates', 'en.json'), 'utf8')) as unknown[];
  assert.equal(enFile.length, 2);
  assert.deepEqual(verifyManifest(run.dir), { ok: true, tampered: [], unknown: [], missing: [] });
});

test('a valid curator submission lands and the manifest verifies', () => {
  const run = freshRun('wos-submit-curator-');
  const { written } = submitCurator({
    runId: run.runId,
    bindingsPath: run.bindingsPath,
    curatorPath: 'tests/fixtures/delivery/curator/valid.json',
  });
  assert.equal(written.length, 2);
  assert.equal(written[0]!.status, 'open');
  assert.equal(written[1]!.status, 'resolved');
  assert.ok(existsSync(join(run.dir, 'curator.json')));
  assert.deepEqual(verifyManifest(run.dir), { ok: true, tampered: [], unknown: [], missing: [] });
});

test('a candidate submission naming a locale absent from the contract fails', () => {
  const run = freshRun('wos-submit-badlocale-');
  assert.throws(
    () =>
      submitCandidates({
        runId: run.runId,
        bindingsPath: run.bindingsPath,
        briefPath: run.briefPath,
        contractPath: CONTRACT,
        candidatesPath: 'tests/fixtures/delivery/candidates/unknown-locale.json',
      }),
    /locale not in the contract: fr/,
  );
});

test('a fourth candidate for one locale fails', () => {
  const run = freshRun('wos-submit-toomany-');
  assert.throws(
    () =>
      submitCandidates({
        runId: run.runId,
        bindingsPath: run.bindingsPath,
        briefPath: run.briefPath,
        contractPath: CONTRACT,
        candidatesPath: 'tests/fixtures/delivery/candidates/too-many.json',
      }),
    /more than 3 candidates for locale: en/,
  );
});

test('a curator finding with an unknown status fails', () => {
  const run = freshRun('wos-submit-badstatus-');
  assert.throws(
    () =>
      submitCurator({
        runId: run.runId,
        bindingsPath: run.bindingsPath,
        curatorPath: 'tests/fixtures/delivery/curator/unknown-status.json',
      }),
    /status must be one of open, resolved/,
  );
});

test('submitting the same candidates twice replaces rather than appends, and the manifest still verifies', () => {
  const run = freshRun('wos-submit-twice-');
  const options = {
    runId: run.runId,
    bindingsPath: run.bindingsPath,
    briefPath: run.briefPath,
    contractPath: CONTRACT,
    candidatesPath: 'tests/fixtures/delivery/candidates/valid.json',
  };
  submitCandidates(options);
  const before = JSON.parse(readFileSync(join(run.dir, 'manifest.json'), 'utf8')) as { files: { path: string }[] };
  submitCandidates(options);
  const after = JSON.parse(readFileSync(join(run.dir, 'manifest.json'), 'utf8')) as { files: { path: string }[] };
  assert.deepEqual(
    before.files.map((f) => f.path).sort(),
    after.files.map((f) => f.path).sort(),
  );
  assert.deepEqual(verifyManifest(run.dir), { ok: true, tampered: [], unknown: [], missing: [] });
});

// Phase D review finding 2: a candidate submission must also refuse a
// `--brief` that differs from the one `run start` pinned, not merely one
// whose declared `id` happens to mismatch the contract's `brief_id` (that
// check -- validateContract's -- runs later and would not catch a swap that
// keeps `id` fixed while changing something else, such as `component_type`).
test('candidate submission refuses a --brief that does not match the one pinned at run start', () => {
  const run = freshRun('wos-submit-brief-swap-');
  const swapped = JSON.parse(readFileSync(run.briefPath, 'utf8')) as Record<string, unknown>;
  swapped.surface = 'a different surface, same declared id';
  const swappedBriefPath = join(run.root, 'brief-swapped.json');
  writeFileSync(swappedBriefPath, JSON.stringify(swapped, null, 2));
  assert.throws(
    () =>
      submitCandidates({
        runId: run.runId,
        bindingsPath: run.bindingsPath,
        briefPath: swappedBriefPath,
        contractPath: CONTRACT,
        candidatesPath: 'tests/fixtures/delivery/candidates/valid.json',
      }),
    new RegExp(`run ${run.runId} was started from a different brief`),
  );
  assert.ok(!existsSync(join(run.dir, 'candidates')));
});

test('a run directory that already fails verifyManifest refuses further candidate submissions', () => {
  const run = freshRun('wos-submit-tampered-candidates-');
  const metaPath = join(run.dir, 'meta.json');
  writeFileSync(metaPath, readFileSync(metaPath, 'utf8').replace('"runId"', '"runId "'));
  assert.throws(
    () =>
      submitCandidates({
        runId: run.runId,
        bindingsPath: run.bindingsPath,
        briefPath: run.briefPath,
        contractPath: CONTRACT,
        candidatesPath: 'tests/fixtures/delivery/candidates/valid.json',
      }),
    new RegExp(`run ${run.runId} failed manifest verification`),
  );
});

test('a run directory that already fails verifyManifest refuses further curator submissions', () => {
  const run = freshRun('wos-submit-tampered-curator-');
  const metaPath = join(run.dir, 'meta.json');
  writeFileSync(metaPath, readFileSync(metaPath, 'utf8').replace('"runId"', '"runId "'));
  assert.throws(
    () =>
      submitCurator({
        runId: run.runId,
        bindingsPath: run.bindingsPath,
        curatorPath: 'tests/fixtures/delivery/curator/valid.json',
      }),
    new RegExp(`run ${run.runId} failed manifest verification`),
  );
});

test('`wos run submit --candidates` exits 0 and reports the written candidates', async () => {
  const run = freshRun('wos-submit-cli-candidates-');
  const { exitCode, stdout } = await captureStdout(() =>
    main([
      'run',
      'submit',
      '--bindings',
      run.bindingsPath,
      '--run',
      run.runId,
      '--brief',
      run.briefPath,
      '--contract',
      CONTRACT,
      '--candidates',
      'tests/fixtures/delivery/candidates/valid.json',
    ]),
  );
  assert.equal(exitCode, 0);
  const envelope = JSON.parse(stdout) as { verdict: string; meta: { written: { candidates: { id: string }[] } } };
  assert.equal(envelope.verdict, 'OK');
  assert.equal(envelope.meta.written.candidates.length, 3);
});

test('`wos run submit --curator` exits 0 and reports the written findings', async () => {
  const run = freshRun('wos-submit-cli-curator-');
  const { exitCode, stdout } = await captureStdout(() =>
    main([
      'run',
      'submit',
      '--bindings',
      run.bindingsPath,
      '--run',
      run.runId,
      '--curator',
      'tests/fixtures/delivery/curator/valid.json',
    ]),
  );
  assert.equal(exitCode, 0);
  const envelope = JSON.parse(stdout) as { verdict: string; meta: { written: { curator: { candidateId: string }[] } } };
  assert.equal(envelope.verdict, 'OK');
  assert.equal(envelope.meta.written.curator.length, 2);
});

test('`wos run submit` exits 2 when neither --candidates nor --curator is given', async () => {
  const run = freshRun('wos-submit-cli-neither-');
  const { exitCode, stdout } = await captureStdout(() =>
    main(['run', 'submit', '--bindings', run.bindingsPath, '--run', run.runId]),
  );
  assert.equal(exitCode, 2);
  const envelope = JSON.parse(stdout) as { verdict: string; meta: { message: string } };
  assert.equal(envelope.verdict, 'ERROR');
  assert.match(envelope.meta.message, /--candidates or --curator/);
});

test('`wos run submit --candidates` exits 2 for a locale absent from the contract', async () => {
  const run = freshRun('wos-submit-cli-badlocale-');
  const { exitCode, stdout } = await captureStdout(() =>
    main([
      'run',
      'submit',
      '--bindings',
      run.bindingsPath,
      '--run',
      run.runId,
      '--brief',
      run.briefPath,
      '--contract',
      CONTRACT,
      '--candidates',
      'tests/fixtures/delivery/candidates/unknown-locale.json',
    ]),
  );
  assert.equal(exitCode, 2);
  const envelope = JSON.parse(stdout) as { verdict: string; meta: { message: string } };
  assert.equal(envelope.verdict, 'ERROR');
  assert.match(envelope.meta.message, /locale not in the contract: fr/);
});
