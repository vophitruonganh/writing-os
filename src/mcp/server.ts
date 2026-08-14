// Thin stdio JSON-RPC (Model Context Protocol) wrapper over the kernel, spec
// §6. Every tool below is a direct call into a kernel function that already
// exists and is already tested elsewhere (compileGlossary, queryTerm /
// querySimilar, lintAdhocText, buildContextPacket) -- this file adds no
// workflow or verdict logic of its own, only request/response plumbing, so a
// bug here can only ever be a transport bug, never a policy one. `wos mcp
// serve` (src/cli.ts) is the only caller of runServer; handleLine is the
// pure, directly-testable core the process wiring sits on top of.
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';

import { InputError } from '../errors.ts';
import type { Envelope } from '../envelope.ts';
import { makeEnvelope } from '../envelope.ts';
import { loadBindings } from '../config/bindings.ts';
import { compileGlossary } from '../glossary/compile.ts';
import { queryTerm, querySimilar } from '../index/query.ts';
import { buildContextPacket } from '../context/packet.ts';
import { lintAdhocText } from '../lint/run.ts';

export type JsonRpcId = string | number | null;

type JsonRpcRequest = {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
};

export type JsonRpcResponse =
  | { jsonrpc: '2.0'; id: JsonRpcId; result: unknown }
  | { jsonrpc: '2.0'; id: JsonRpcId; error: { code: number; message: string } };

// JSON-RPC 2.0's own reserved codes, plus one application code for "the tool
// name is not one of the four this server exposes" -- kept distinct from
// INVALID_PARAMS (a known tool, bad arguments) so a client can tell "wrong
// tool" apart from "right tool, wrong call" programmatically.
const PARSE_ERROR = -32700;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const UNKNOWN_TOOL = -32001;

function ok(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

function fail(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function asArgs(params: unknown): Record<string, unknown> {
  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    throw new InputError('params must be an object');
  }
  return params as Record<string, unknown>;
}

function requireStringArg(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  if (typeof value !== 'string' || value.length === 0) {
    throw new InputError(`missing required argument: ${name}`);
  }
  return value;
}

function optionalStringArg(args: Record<string, unknown>, name: string): string | undefined {
  const value = args[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length === 0) {
    throw new InputError(`argument must be a non-empty string: ${name}`);
  }
  return value;
}

function optionalNumberArg(args: Record<string, unknown>, name: string): number | undefined {
  const value = args[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new InputError(`argument must be a number: ${name}`);
  }
  return value;
}

function optionalBooleanArg(args: Record<string, unknown>, name: string): boolean | undefined {
  const value = args[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new InputError(`argument must be a boolean: ${name}`);
  }
  return value;
}

// -------- tool: glossary_lookup --------
// Exact-id lookup against the compiled glossary (§4.2's `wos glossary
// compile`, single-bindings mode), or -- given `text` instead -- the same
// exact-match search plugin/commands/copy-why.md's step 2 already tells a
// human to do by hand when they paste rendered copy instead of a term id.
// Both are equality comparisons over data compileGlossary already produced;
// this tool does not guess a concept from meaning, per spec principle 2.
function glossaryLookup(rawArgs: unknown): Envelope {
  const args = asArgs(rawArgs);
  const bindingsPath = requireStringArg(args, 'bindings');
  const id = optionalStringArg(args, 'id');
  const text = optionalStringArg(args, 'text');
  if (id === undefined && text === undefined) {
    throw new InputError('glossary_lookup requires "id" or "text"');
  }
  const bindings = loadBindings(bindingsPath);
  const glossary = compileGlossary(bindings);
  if (id !== undefined) {
    const term = glossary.terms.find((t) => t.id === id) ?? null;
    return makeEnvelope('glossary_lookup', [], { product: bindings.product, id, term });
  }
  const needle = text!;
  const matches = glossary.terms.flatMap((term) =>
    Object.entries(term.canonical)
      .filter(([, value]) => value === needle)
      .map(([locale]) => ({ id: term.id, locale })),
  );
  return makeEnvelope('glossary_lookup', [], { product: bindings.product, text: needle, matches });
}

// -------- tool: corpus_search --------
// `mode: 'term'` wraps `wos index query --term`; `mode: 'similar'` wraps
// `wos index query --similar`. Both open the db through
// schema.ts's openDbReadOnly, which refuses instead of creating a file when
// `db` does not exist -- matching every other tool here: a search never
// writes to the index, or to anything else on disk.
function corpusSearch(rawArgs: unknown): Envelope {
  const args = asArgs(rawArgs);
  const dbPath = requireStringArg(args, 'db');
  const query = requireStringArg(args, 'query');
  const mode = optionalStringArg(args, 'mode') ?? 'term';
  if (mode !== 'term' && mode !== 'similar') {
    throw new InputError('mode must be "term" or "similar"');
  }
  if (mode === 'similar') {
    const threshold = optionalNumberArg(args, 'threshold') ?? 0.6;
    if (threshold <= 0 || threshold > 1) {
      throw new InputError('threshold must be a number in (0, 1]');
    }
    return querySimilar(dbPath, query, threshold);
  }
  return queryTerm(dbPath, query);
}

// -------- tool: lint_text --------
// Wraps src/lint/run.ts's lintAdhocText -- the rule engine over one ad hoc
// string, with no corpus and no run directory (and therefore no writeOwned
// call anywhere on this path).
function lintText(rawArgs: unknown): Envelope {
  const args = asArgs(rawArgs);
  const bindingsPath = requireStringArg(args, 'bindings');
  const text = requireStringArg(args, 'text');
  const componentType = optionalStringArg(args, 'componentType');
  const locale = optionalStringArg(args, 'locale');
  const { envelope } = lintAdhocText({ bindingsPath, text, componentType, locale });
  return envelope;
}

// -------- tool: context_packet --------
// Wraps src/context/packet.ts's buildContextPacket, spec §5.2's scoped
// packet -- the exact same function `wos context` calls.
function contextPacket(rawArgs: unknown): Envelope {
  const args = asArgs(rawArgs);
  const bindingsPath = requireStringArg(args, 'bindings');
  const componentType = optionalStringArg(args, 'componentType');
  const surface = optionalStringArg(args, 'surface');
  const all = optionalBooleanArg(args, 'all');
  const maxExamples = optionalNumberArg(args, 'maxExamples');
  const packet = buildContextPacket({ bindingsPath, componentType, surface, all, maxExamples });
  return makeEnvelope('context_packet', [], { packet });
}

type ToolDef = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  call: (args: unknown) => Envelope;
};

// Exactly the four read-only tools spec §6 names. Adding a fifth here
// without a matching spec row is what this file's own "tools/list returns
// exactly four" test and tests/spec-sync.test.ts both exist to catch --
// spec-sync scans src/cli.ts and verdict.ts, not this file, so the guard
// against drift here is the length assertion in tests/mcp-server.test.ts,
// not spec-sync.
export const TOOLS: ToolDef[] = [
  {
    name: 'glossary_lookup',
    description:
      'Look up a compiled glossary term by id, or find every term whose canonical text exactly matches a string.',
    inputSchema: {
      type: 'object',
      properties: {
        bindings: { type: 'string' },
        id: { type: 'string' },
        text: { type: 'string' },
      },
      required: ['bindings'],
    },
    call: glossaryLookup,
  },
  {
    name: 'corpus_search',
    description: 'Search a built corpus index for strings matching a term, or similar to a given text.',
    inputSchema: {
      type: 'object',
      properties: {
        db: { type: 'string' },
        query: { type: 'string' },
        mode: { type: 'string', enum: ['term', 'similar'] },
        threshold: { type: 'number' },
      },
      required: ['db', 'query'],
    },
    call: corpusSearch,
  },
  {
    name: 'lint_text',
    description: 'Run the lint rule engine over one ad hoc string, without a corpus or a run.',
    inputSchema: {
      type: 'object',
      properties: {
        bindings: { type: 'string' },
        text: { type: 'string' },
        componentType: { type: 'string' },
        locale: { type: 'string' },
      },
      required: ['bindings', 'text'],
    },
    call: lintText,
  },
  {
    name: 'context_packet',
    description: 'Build the scoped context packet an agent uses before writing copy.',
    inputSchema: {
      type: 'object',
      properties: {
        bindings: { type: 'string' },
        componentType: { type: 'string' },
        surface: { type: 'string' },
        all: { type: 'boolean' },
        maxExamples: { type: 'number' },
      },
      required: ['bindings'],
    },
    call: contextPacket,
  },
];

function findTool(name: string): ToolDef | undefined {
  return TOOLS.find((t) => t.name === name);
}

function handleToolsCall(id: JsonRpcId, params: unknown): JsonRpcResponse {
  const args = asArgs(params);
  const name = requireStringArg(args, 'name');
  const tool = findTool(name);
  if (tool === undefined) {
    // Deliberately returned, not thrown -- an unknown tool name is a normal
    // client mistake (a typo, a client built against a future tool list),
    // not a kernel-level input error, so it gets its own code instead of
    // being folded into the generic INVALID_PARAMS catch below.
    return fail(id, UNKNOWN_TOOL, `unknown tool: ${name}`);
  }
  const envelope = tool.call(args.arguments);
  return ok(id, { content: [{ type: 'text', text: JSON.stringify(envelope) }] });
}

function packageVersion(): string {
  // Reads package.json rather than hardcoding a version literal, so this
  // string never drifts out of sync with the one place package.json's
  // `version` field is the authority -- the same "one authority per value"
  // discipline CLAUDE.md's Go rules describe, applied here in TypeScript.
  const url = new URL('../../package.json', import.meta.url);
  const raw = readFileSync(url, 'utf8');
  return (JSON.parse(raw) as { version: string }).version;
}

function handleInitialize(id: JsonRpcId): JsonRpcResponse {
  return ok(id, {
    protocolVersion: '2024-11-05',
    capabilities: { tools: {} },
    serverInfo: { name: 'wos-mcp', version: packageVersion() },
  });
}

function resolveId(request: JsonRpcRequest): JsonRpcId {
  return typeof request.id === 'string' || typeof request.id === 'number' ? request.id : null;
}

// One line of stdin in, at most one JSON-RPC response out -- never throws.
// Malformed JSON, an unrecognised method, or a kernel function raising
// InputError all resolve to an error *response*, never an uncaught
// exception, which is what keeps the readline loop in runServer (below)
// alive to answer the next line instead of taking the whole process down on
// one bad request. A Notification (no "id" member) always resolves to
// `null` -- runServer already treats `null` as "write nothing" -- since
// JSON-RPC 2.0 forbids replying to one at all, even an invalid one.
export function handleLine(line: string): JsonRpcResponse | null {
  const trimmed = line.trim();
  if (trimmed.length === 0) return null;

  let request: JsonRpcRequest;
  try {
    request = JSON.parse(trimmed) as JsonRpcRequest;
  } catch {
    return fail(null, PARSE_ERROR, 'invalid JSON');
  }

  // JSON-RPC 2.0 sec 4.1: a Notification is a Request object with no "id"
  // member at all (not merely `id: null`), and "The Server MUST NOT reply
  // to a Notification, not even one that is invalid." Every real MCP client
  // sends `notifications/initialized` immediately after `initialize`;
  // before this check the server answered it with an error response
  // carrying `id: null`, which the official MCP TypeScript SDK treats as a
  // transport error since no request it sent has that id.
  if (!('id' in request)) return null;

  const id = resolveId(request);
  try {
    if (typeof request.method !== 'string') {
      throw new InputError('request has no "method"');
    }
    switch (request.method) {
      case 'initialize':
        return handleInitialize(id);
      case 'ping':
        // The MCP spec requires servers to answer ping. There is no kernel
        // function behind this one -- it is transport-level liveness, not a
        // tool call -- so it is the one case that returns a bare `{}`.
        return ok(id, {});
      case 'tools/list':
        // `call` is deliberately dropped from the wire response -- it is a
        // function, not JSON, and a client has no use for it; the tool is
        // invoked by name through tools/call instead.
        return ok(id, { tools: TOOLS.map(({ call: _call, ...listing }) => listing) });
      case 'tools/call':
        return handleToolsCall(id, request.params);
      default:
        return fail(id, METHOD_NOT_FOUND, `unknown method: ${request.method}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fail(id, INVALID_PARAMS, message);
  }
}

// Wires handleLine to real stdin/stdout, newline-delimited (the MCP stdio
// transport's own framing -- no Content-Length headers, no dependency
// needed). `wos mcp serve` (src/cli.ts) is the only caller; kept as a thin
// function rather than inlined in cli.ts so handleLine's tests above never
// have to touch process.stdin/stdout at all.
export function runServer(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): void {
  const rl = createInterface({ input, terminal: false });
  rl.on('line', (line) => {
    const response = handleLine(line);
    if (response === null) return;
    output.write(JSON.stringify(response) + '\n');
  });
}
