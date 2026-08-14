// Exercises src/mcp/server.ts, the stdio JSON-RPC wrapper spec §6 calls for.
// Two levels: handleLine unit tests prove each tool round-trips to the exact
// kernel result the CLI itself would produce, and a spawned-process test
// proves the real entry point (`wos mcp serve`, wired in src/cli.ts) reads
// newline-delimited JSON-RPC from stdin and survives a malformed line
// without dying -- the same "exercise the real thing, not just the
// function" split tests/hook-script.test.ts already uses for its own
// subprocess.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { handleLine, TOOLS } from '../src/mcp/server.ts';
import { buildIndex } from '../src/index/build.ts';
import { queryTerm } from '../src/index/query.ts';
import { loadBindings } from '../src/config/bindings.ts';
import { compileGlossary } from '../src/glossary/compile.ts';
import { buildContextPacket } from '../src/context/packet.ts';
import { lintAdhocText } from '../src/lint/run.ts';
import { makeEnvelope, type Envelope } from '../src/envelope.ts';

const BINDINGS = 'tests/fixtures/newproduct/writing/bindings.jsonc';

let dbPath = '';
let dbDir = '';

before(() => {
  dbDir = mkdtempSync(join(tmpdir(), 'wos-mcp-'));
  dbPath = join(dbDir, 'corpus.db');
  buildIndex({ bindingsPath: BINDINGS, dbPath });
});

after(() => rmSync(dbDir, { recursive: true, force: true }));

type JsonRpcResult = { jsonrpc: '2.0'; id: unknown; result: unknown };
type JsonRpcError = { jsonrpc: '2.0'; id: unknown; error: { code: number; message: string } };

function request(id: number, method: string, params?: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params });
}

function callTool(id: number, name: string, args: Record<string, unknown>): Envelope {
  const raw = handleLine(request(id, 'tools/call', { name, arguments: args }));
  assert.ok(raw !== null);
  const response = raw as JsonRpcResult;
  assert.equal(response.id, id);
  const result = response.result as { content: { type: string; text: string }[] };
  assert.equal(result.content.length, 1);
  assert.equal(result.content[0]!.type, 'text');
  return JSON.parse(result.content[0]!.text) as Envelope;
}

test('tools/list returns exactly the four read-only tools spec §6 names', () => {
  const raw = handleLine(request(1, 'tools/list'));
  assert.ok(raw !== null);
  const response = raw as JsonRpcResult;
  const result = response.result as { tools: { name: string }[] };
  assert.deepEqual(
    result.tools.map((t) => t.name).sort(),
    ['context_packet', 'corpus_search', 'glossary_lookup', 'lint_text'],
  );
  assert.equal(TOOLS.length, 4);
});

test('glossary_lookup by id round-trips the exact term compileGlossary produces', () => {
  const bindings = loadBindings(BINDINGS);
  const expected = compileGlossary(bindings).terms.find((t) => t.id === 'sign-out') ?? null;
  const envelope = callTool(2, 'glossary_lookup', { bindings: BINDINGS, id: 'sign-out' });
  assert.deepEqual(envelope.meta.term, expected);
});

test('glossary_lookup by id returns a null term for an id that does not exist, not an error', () => {
  const envelope = callTool(3, 'glossary_lookup', { bindings: BINDINGS, id: 'not-a-real-term' });
  assert.equal(envelope.meta.term, null);
});

test('glossary_lookup by text finds the term whose canonical exactly matches', () => {
  const envelope = callTool(4, 'glossary_lookup', { bindings: BINDINGS, text: 'Checkout' });
  const matches = envelope.meta.matches as { id: string; locale: string }[];
  assert.deepEqual(matches, [{ id: 'checkout', locale: 'en' }]);
});

test('glossary_lookup requires id or text', () => {
  const raw = handleLine(
    request(5, 'tools/call', { name: 'glossary_lookup', arguments: { bindings: BINDINGS } }),
  );
  const response = raw as JsonRpcError;
  assert.ok(response.error !== undefined);
  assert.match(response.error.message, /id.*text|text.*id/);
});

test('corpus_search (term mode) round-trips the exact result queryTerm produces', () => {
  const expected = queryTerm(dbPath, 'Checkout');
  const envelope = callTool(6, 'corpus_search', { db: dbPath, query: 'Checkout' });
  assert.deepEqual(envelope, expected);
  const occurrences = envelope.meta.occurrences as { key: string }[];
  assert.ok(occurrences.some((o) => o.key === 'cart.cta.checkout'));
});

test('corpus_search (similar mode) finds a near-duplicate string', () => {
  const envelope = callTool(7, 'corpus_search', {
    db: dbPath,
    query: 'Sign out now',
    mode: 'similar',
  });
  const matches = envelope.meta.matches as { key: string }[];
  assert.ok(matches.some((m) => m.key === 'auth.signOut'));
});

test('lint_text finds a banned phrase in an ad hoc string, matching lintAdhocText directly', () => {
  const { envelope: expected } = lintAdhocText({
    bindingsPath: BINDINGS,
    text: 'Click here now',
    componentType: 'cta',
    locale: 'en',
  });
  const envelope = callTool(8, 'lint_text', {
    bindings: BINDINGS,
    text: 'Click here now',
    componentType: 'cta',
    locale: 'en',
  });
  assert.deepEqual(envelope, expected);
  assert.ok(envelope.findings.some((f) => f.rule === 'content/banned-phrase'));
});

test('lint_text reports no findings for clean text', () => {
  const envelope = callTool(9, 'lint_text', {
    bindings: BINDINGS,
    text: 'Continue',
    componentType: 'cta',
    locale: 'en',
  });
  assert.deepEqual(envelope.findings, []);
  assert.equal(envelope.verdict, 'OK');
});

test('context_packet round-trips the exact packet buildContextPacket produces', () => {
  const packet = buildContextPacket({ bindingsPath: BINDINGS, componentType: 'cta' });
  const expected = makeEnvelope('context_packet', [], { packet });
  const envelope = callTool(10, 'context_packet', { bindings: BINDINGS, componentType: 'cta' });
  assert.deepEqual(envelope, expected);
});

test('an unknown tool name returns a JSON-RPC error instead of throwing', () => {
  const raw = handleLine(request(11, 'tools/call', { name: 'delete_everything', arguments: {} }));
  assert.ok(raw !== null);
  const response = raw as JsonRpcError;
  assert.ok(response.error !== undefined, 'expected an error field, not a thrown exception');
  assert.match(response.error.message, /delete_everything/);
});

test('an unknown method returns a JSON-RPC error', () => {
  const raw = handleLine(request(12, 'workflow/run'));
  const response = raw as JsonRpcError;
  assert.ok(response.error !== undefined);
});

test('malformed JSON on a line returns a parse error, not a thrown exception', () => {
  const raw = handleLine('{not valid json');
  assert.ok(raw !== null);
  const response = raw as JsonRpcError;
  assert.ok(response.error !== undefined);
  assert.equal(response.id, null);
});

test('a blank line produces no response', () => {
  assert.equal(handleLine(''), null);
  assert.equal(handleLine('   '), null);
});

// Regression: JSON-RPC 2.0 sec 4.1 forbids replying to a Notification (a
// Request object with no "id" member) at all, even to report an error. This
// server used to answer every real MCP client's post-initialize
// notifications/initialized with an error carrying id: null, which the
// official MCP TypeScript SDK treats as a transport error.
test('a notification (no id member) produces no response, even for an unknown method', () => {
  assert.equal(handleLine('{"jsonrpc":"2.0","method":"notifications/initialized"}'), null);
  assert.equal(handleLine('{"jsonrpc":"2.0","method":"not/a/real/method"}'), null);
});

test('ping is answered, as the MCP spec requires', () => {
  const raw = handleLine(request(13, 'ping'));
  assert.ok(raw !== null);
  const response = raw as JsonRpcResult;
  assert.deepEqual(response.result, {});
});

// Process-level: a spawned server fed initialize, then the
// notifications/initialized notification real MCP clients send right after,
// then a real request, must emit exactly two response lines -- not three.
test('wos mcp serve emits no response line for a notification', () => {
  const input = [
    request(1, 'initialize'),
    '{"jsonrpc":"2.0","method":"notifications/initialized"}',
    request(2, 'tools/list'),
    '',
  ].join('\n');
  const result = spawnSync('node', [resolve('src/cli.ts'), 'mcp', 'serve'], {
    input,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  const lines = result.stdout.trim().split('\n').filter((l) => l.length > 0);
  assert.equal(lines.length, 2, `expected exactly two JSON-RPC responses, got:\n${result.stdout}`);
});

test('no tool call writes anything to disk', () => {
  const before1 = readdirSync('tests/fixtures/newproduct', { recursive: true }).sort();
  const dbBefore = readdirSync(dbDir).sort();

  callTool(20, 'glossary_lookup', { bindings: BINDINGS, id: 'sign-out' });
  callTool(21, 'corpus_search', { db: dbPath, query: 'Checkout' });
  callTool(22, 'lint_text', { bindings: BINDINGS, text: 'Click here', componentType: 'cta' });
  callTool(23, 'context_packet', { bindings: BINDINGS, componentType: 'cta' });

  const after1 = readdirSync('tests/fixtures/newproduct', { recursive: true }).sort();
  const dbAfter = readdirSync(dbDir).sort();
  assert.deepEqual(after1, before1, 'a tool call wrote into the fixture product directory');
  assert.deepEqual(dbAfter, dbBefore, 'a tool call wrote a new file next to the corpus db');
});

// Regression: the prior version of this test only diffed readdirSync of two
// directories that already existed, so it could never observe corpus_search
// creating a brand-new sqlite file at a client-chosen path that did not
// exist yet -- exactly what node:sqlite's DatabaseSync does by default.
// This drives the same path through the JSON-RPC tool call, not queryTerm
// directly, so it proves the MCP wiring itself, not just the query layer.
test('corpus_search against a nonexistent db path errors and creates nothing', () => {
  const freshDir = mkdtempSync(join(tmpdir(), 'wos-mcp-fresh-'));
  const missing = join(freshDir, 'nonexistent.db');

  const raw = handleLine(
    request(30, 'tools/call', { name: 'corpus_search', arguments: { db: missing, query: 'hello' } }),
  );
  const response = raw as JsonRpcError;
  assert.ok(response.error !== undefined, 'expected a JSON-RPC error, not a created database');
  assert.deepEqual(readdirSync(freshDir), [], 'corpus_search must not create a file at a missing db path');

  rmSync(freshDir, { recursive: true, force: true });
});

// Process-level: the real `wos mcp serve` entry point wired in src/cli.ts,
// run.ts under Node's own type stripping the same way tests/hook-script.test.ts
// drives plugin/scripts/lint-if-i18n.sh -- proves the readline wiring itself
// works, not just the pure handleLine function above.
test('wos mcp serve reads newline-delimited JSON-RPC from stdin and survives a malformed line', () => {
  const input = ['not json at all', request(1, 'tools/list'), ''].join('\n');
  const result = spawnSync('node', [resolve('src/cli.ts'), 'mcp', 'serve'], {
    input,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  const lines = result.stdout.trim().split('\n').filter((l) => l.length > 0);
  assert.equal(lines.length, 2, `expected two JSON-RPC responses, got:\n${result.stdout}`);

  const first = JSON.parse(lines[0]!) as JsonRpcError;
  assert.ok(first.error !== undefined, 'first line was malformed JSON and must produce an error');

  const second = JSON.parse(lines[1]!) as JsonRpcResult;
  const toolsList = (second.result as { tools: { name: string }[] }).tools;
  assert.equal(toolsList.length, 4, 'server must still answer tools/list after the malformed line');
});
