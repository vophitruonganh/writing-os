import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runStart, runStatus, verifyManifest, writeOwned, type RunManifest, type RunMeta } from '../src/delivery/run.ts';
import { main } from '../src/cli.ts';

// Mirrors tests/baseline.test.ts's copyDirtyFixtureWithMutableLocales: the
// run directory is written filesystem state, so every test that starts (or
// tampers with) a run needs its own throwaway copy of the fixture product
// rather than sharing tests/fixtures/delivery, which every other Phase D
// test file also reads.
function freshFixtureRoot(prefix: string): { root: string; bindingsPath: string; briefPath: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  cpSync('tests/fixtures/delivery/writing', join(root, 'writing'), { recursive: true });
  const briefPath = join(root, 'brief.json');
  cpSync('tests/fixtures/delivery/briefs/valid.json', briefPath);
  return { root, bindingsPath: join(root, 'writing', 'bindings.jsonc'), briefPath };
}

function startFreshRun(prefix: string): { root: string; bindingsPath: string; briefPath: string; runId: string; dir: string } {
  const fixture = freshFixtureRoot(prefix);
  const { runId, dir } = runStart({ briefPath: fixture.briefPath, bindingsPath: fixture.bindingsPath });
  return { ...fixture, runId, dir };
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

test('run start creates the directory and writes meta.json and manifest.json, with an id derived from the brief', () => {
  const { dir, runId } = startFreshRun('wos-run-start-');
  assert.match(runId, /^[0-9a-f]{12}$/);
  assert.ok(existsSync(join(dir, 'meta.json')));
  assert.ok(existsSync(join(dir, 'manifest.json')));

  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as RunMeta;
  assert.equal(meta.runId, runId);
  assert.equal(meta.contractHash, null);
  assert.deepEqual(meta.locales, ['en', 'vi']);
  assert.match(meta.briefHash, /^sha256:[0-9a-f]{64}$/);
  assert.match(meta.glossaryHash, /^sha256:[0-9a-f]+$/);

  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as RunManifest;
  assert.deepEqual(manifest.files, [{ path: 'meta.json', sha256: manifest.files[0]!.sha256 }]);
  assert.match(manifest.files[0]!.sha256, /^[0-9a-f]{64}$/);
});

test('starting the same brief twice yields two distinct run ids, the second a deterministic suffix of the first', () => {
  const fixture = freshFixtureRoot('wos-run-collide-');
  const first = runStart({ briefPath: fixture.briefPath, bindingsPath: fixture.bindingsPath });
  const second = runStart({ briefPath: fixture.briefPath, bindingsPath: fixture.bindingsPath });
  assert.notEqual(first.runId, second.runId);
  assert.equal(second.runId, `${first.runId}-1`);
});

test('verifyManifest reports ok on a fresh run', () => {
  const { dir } = startFreshRun('wos-run-fresh-');
  const result = verifyManifest(dir);
  assert.deepEqual(result, { ok: true, tampered: [], unknown: [], missing: [] });
});

test('editing a byte of a kernel-written file is reported as tampered', () => {
  const { dir } = startFreshRun('wos-run-tamper-');
  const metaPath = join(dir, 'meta.json');
  const original = readFileSync(metaPath, 'utf8');
  writeFileSync(metaPath, original.replace('"runId"', '"runId "'));
  const result = verifyManifest(dir);
  assert.equal(result.ok, false);
  assert.deepEqual(result.tampered, ['meta.json']);
  assert.deepEqual(result.unknown, []);
  assert.deepEqual(result.missing, []);
});

test('adding a file the manifest never recorded is reported as unknown', () => {
  const { dir } = startFreshRun('wos-run-unknown-');
  writeFileSync(join(dir, 'rogue.json'), '{"planted":true}');
  const result = verifyManifest(dir);
  assert.equal(result.ok, false);
  assert.deepEqual(result.unknown, ['rogue.json']);
  assert.deepEqual(result.tampered, []);
  assert.deepEqual(result.missing, []);
});

test('deleting a listed file is reported as missing', () => {
  const { dir } = startFreshRun('wos-run-missing-');
  writeOwned(dir, 'lint/000.json', '{"findings":[]}');
  const lintPath = join(dir, 'lint', '000.json');
  assert.ok(existsSync(lintPath));
  // Simulate deletion via node:fs directly -- an agent removing an
  // inconvenient lint report, not a kernel command.
  unlinkSync(lintPath);
  const result = verifyManifest(dir);
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ['lint/000.json']);
  assert.deepEqual(result.tampered, []);
  assert.deepEqual(result.unknown, []);
});

test('meta.json carries no timestamp, and two runs from identical inputs differ only in the id suffix', () => {
  const fixture = freshFixtureRoot('wos-run-notime-');
  const first = runStart({ briefPath: fixture.briefPath, bindingsPath: fixture.bindingsPath });
  const second = runStart({ briefPath: fixture.briefPath, bindingsPath: fixture.bindingsPath });
  const firstMeta = JSON.parse(readFileSync(join(first.dir, 'meta.json'), 'utf8')) as Record<string, unknown>;
  const secondMeta = JSON.parse(readFileSync(join(second.dir, 'meta.json'), 'utf8')) as Record<string, unknown>;
  for (const key of Object.keys(firstMeta)) {
    assert.doesNotMatch(key.toLowerCase(), /time|date|clock|created|stamp/);
  }
  assert.equal(firstMeta.briefHash, secondMeta.briefHash);
  assert.equal(firstMeta.contractHash, secondMeta.contractHash);
  assert.equal(firstMeta.glossaryHash, secondMeta.glossaryHash);
  assert.deepEqual(firstMeta.locales, secondMeta.locales);
  assert.equal(secondMeta.runId, `${String(firstMeta.runId)}-1`);
});

test('runStatus reports the meta and a passing manifest verification for a clean run', () => {
  const { runId, root } = startFreshRun('wos-run-status-');
  const status = runStatus(runId, root);
  assert.equal(status.runId, runId);
  assert.equal(status.meta.runId, runId);
  assert.deepEqual(status.manifest, { ok: true, tampered: [], unknown: [], missing: [] });
});

test('runStatus raises InputError naming the run id when the run does not exist', () => {
  const fixture = freshFixtureRoot('wos-run-notfound-');
  assert.throws(() => runStatus('does-not-exist', fixture.root), /does-not-exist/);
});

test('`wos run start` exits 0 and reports the run id', async () => {
  const fixture = freshFixtureRoot('wos-run-cli-start-');
  const { exitCode, stdout } = await captureStdout(() =>
    main(['run', 'start', '--bindings', fixture.bindingsPath, '--brief', fixture.briefPath]),
  );
  assert.equal(exitCode, 0);
  const envelope = JSON.parse(stdout) as { verdict: string; meta: { runId: string; dir: string } };
  assert.equal(envelope.verdict, 'OK');
  assert.match(envelope.meta.runId, /^[0-9a-f]{12}$/);
  assert.ok(existsSync(join(envelope.meta.dir, 'meta.json')));
});

test('`wos run status` exits 0 and reports a clean manifest', async () => {
  const fixture = freshFixtureRoot('wos-run-cli-status-');
  const started = runStart({ briefPath: fixture.briefPath, bindingsPath: fixture.bindingsPath });
  const { exitCode, stdout } = await captureStdout(() =>
    main(['run', 'status', '--bindings', fixture.bindingsPath, '--run', started.runId]),
  );
  assert.equal(exitCode, 0);
  const envelope = JSON.parse(stdout) as {
    verdict: string;
    meta: { status: { manifest: { ok: boolean } } };
  };
  assert.equal(envelope.verdict, 'OK');
  assert.equal(envelope.meta.status.manifest.ok, true);
});

test('`wos run status` exits 2 for an unknown run id', async () => {
  const fixture = freshFixtureRoot('wos-run-cli-status-missing-');
  const { exitCode, stdout } = await captureStdout(() =>
    main(['run', 'status', '--bindings', fixture.bindingsPath, '--run', 'does-not-exist']),
  );
  assert.equal(exitCode, 2);
  const envelope = JSON.parse(stdout) as { verdict: string; meta: { message: string } };
  assert.equal(envelope.verdict, 'ERROR');
  assert.match(envelope.meta.message, /does-not-exist/);
});

// Phase D review finding 1: a `./`-prefixed or trailing-slash run id resolves
// to the exact same directory on disk as the bare id, but must not be
// accepted as a *different-looking* value that a downstream name-based scan
// (siblingRunIds) could fail to recognise. Refusing the shape outright, not
// just normalising it, is what closes that gap for every caller, not just
// the one that happens to normalise first.
test('runStatus refuses a run id decorated with a `./` prefix or a trailing slash, even though it resolves to the same directory', () => {
  const { runId, root } = startFreshRun('wos-run-id-decorated-');
  assert.throws(() => runStatus(`./${runId}`, root), InputErrorMatcher(runId));
  assert.throws(() => runStatus(`${runId}/`, root), InputErrorMatcher(runId));
});

// Phase D review finding 1: the second repro -- a `--run` value that walks
// out of `.wos/run/` entirely must be refused before it ever becomes a path,
// not merely fail to find a directory there.
test('runStatus refuses a run id that would walk outside the run root', () => {
  const fixture = freshFixtureRoot('wos-run-id-traversal-');
  assert.throws(() => runStatus('../../outside', fixture.root), InputErrorMatcher('../../outside'));
});

function InputErrorMatcher(needle: string): RegExp {
  return new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}
