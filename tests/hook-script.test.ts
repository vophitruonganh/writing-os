// Drives plugin/scripts/lint-if-i18n.sh as a real subprocess with fixture
// PostToolUse stdin, exactly as Claude Code invokes it. Assertions cover
// the plan's required-tests list for Task 5 (spec §5.3): the hook must
// stay silent on anything that is not a matched, bindings-resolvable i18n
// file, and it must exit 0 in every case, including a violating file --
// that non-blocking exit is the one property this test suite exists to
// pin down, because "fixing" it later is the most tempting regression a
// hook like this can suffer.
//
// The script shells out to a `wos` invocation via the WOS_BIN environment
// variable (default "npx --no-install wos", matching ci/gitlab-wos-lint.yml's
// established `npx wos lint` convention). This repo is the wos package
// itself, not a consumer of it, so there is no installed `wos` binary to
// exercise here -- tests override WOS_BIN to invoke the kernel the same way
// CLAUDE.md's own manual-smoke section does: `node src/cli.ts`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRIPT = resolve('plugin/scripts/lint-if-i18n.sh');
const WOS_BIN = `node ${resolve('src/cli.ts')}`;

const CLEAN_FILE = resolve('tests/fixtures/newproduct/locales/en/app.json');
const VIOLATING_FILE = resolve('tests/fixtures/corpus/locales/en/app.json');
const NON_I18N_FILE = resolve('tests/fixtures/corpus/bad.json');

function runHook(stdin: string): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync('sh', [SCRIPT], {
    input: stdin,
    encoding: 'utf8',
    env: { ...process.env, WOS_BIN },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function postToolUsePayload(filePath: string): string {
  return JSON.stringify({
    hook_event_name: 'PostToolUse',
    tool_name: 'Edit',
    tool_input: { file_path: filePath },
  });
}

// Required test 1.
test('a non-i18n path produces no output and exits 0', () => {
  const { status, stdout } = runHook(postToolUsePayload(NON_I18N_FILE));
  assert.equal(status, 0);
  assert.equal(stdout, '', `expected no output for a non-i18n path, got: ${stdout}`);
});

// Required test 2.
test('an i18n path with a clean file produces an OK envelope and exits 0', () => {
  const { status, stdout } = runHook(postToolUsePayload(CLEAN_FILE));
  assert.equal(status, 0);
  const envelope = JSON.parse(stdout) as { command: string; verdict: string };
  assert.equal(envelope.command, 'lint');
  assert.equal(envelope.verdict, 'OK');
});

// Required test 3: the test that stops someone "fixing" the exit code later.
test('an i18n path with a violating file reports the finding and still exits 0', () => {
  const { status, stdout } = runHook(postToolUsePayload(VIOLATING_FILE));
  assert.equal(status, 0, 'the hook must never block, even with error-severity findings');
  const envelope = JSON.parse(stdout) as { command: string; verdict: string; findings: unknown[] };
  assert.equal(envelope.command, 'lint');
  assert.equal(envelope.verdict, 'FINDINGS');
  assert.ok(envelope.findings.length > 0, 'expected at least one finding for the violating fixture');
});

// Required test 4.
test('a path with no writing/bindings.jsonc anywhere above it exits 0 silently rather than erroring', () => {
  const dir = mktempDir();
  const orphan = join(dir, 'orphan.json');
  writeFileSync(orphan, '{}\n');
  const { status, stdout, stderr } = runHook(postToolUsePayload(orphan));
  assert.equal(status, 0);
  assert.equal(stdout, '', `expected no output when no bindings.jsonc is found, got: ${stdout}`);
  assert.equal(stderr, '', `expected no stderr either, got: ${stderr}`);
});

// Required test 5.
test('malformed stdin exits 0 without a stack trace', () => {
  const { status, stdout, stderr } = runHook('not valid json {{{');
  assert.equal(status, 0);
  assert.equal(stdout, '');
  assert.doesNotMatch(stderr, /at .*\(.*:\d+:\d+\)/, 'expected no node stack trace on stderr');
});

test('a tool_input.file_path missing entirely exits 0 silently', () => {
  const { status, stdout, stderr } = runHook(JSON.stringify({ hook_event_name: 'PostToolUse' }));
  assert.equal(status, 0);
  assert.equal(stdout, '');
  assert.equal(stderr, '');
});

test('two runs against the same violating file produce byte-identical output', () => {
  const first = runHook(postToolUsePayload(VIOLATING_FILE));
  const second = runHook(postToolUsePayload(VIOLATING_FILE));
  assert.equal(first.status, 0);
  assert.equal(second.status, 0);
  assert.equal(first.stdout, second.stdout);
});

function mktempDir(): string {
  return mkdtempSync(join(tmpdir(), 'wos-hook-orphan-'));
}
