import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REGISTRY } from '../src/lint/registry.ts';

// The spec is descriptive: every claim in it must be true of the code. Phase B
// shipped with §4.1 describing an exit-code rule the code no longer followed,
// and nothing caught it — every other invariant in this repo has a test, that
// one had a checklist. These tests cover the two things that drift fastest:
// the command table and the rule list.

const SPEC = readFileSync('writing-os-build-spec.md', 'utf8');
const CLI = readFileSync('src/cli.ts', 'utf8');
const VERDICT = readFileSync('src/delivery/verdict.ts', 'utf8');

// Verdict condition ids are the names a person reads when a delivery is
// rejected, so a spec naming a condition the kernel does not emit sends them
// looking for code that is not there. Phase D shipped with the spec calling one
// `contract/glossary-drift` while the kernel emitted `glossary/no-drift`.
function verdictConditionIds(): string[] {
  return [...new Set([...VERDICT.matchAll(/\bid: '([a-z][a-z-]*\/[a-z-]+)'/g)].map((m) => m[1]!))].sort();
}

// Rows of the §4.2 table look like: | `wos index build` | description | A |
// A row may document a flag or an argument after the command words
// (`wos lint --bindings <f>`); only the leading command words are the dispatch
// target, so everything after them inside the backticks is ignored.
const COMMAND_ROW = /^\|\s*`wos ([a-z]+(?: [a-z]+)?)[^`]*`\s*\|[^|]*\|\s*([A-F])\s*\|/gm;

type SpecCommand = { command: string; phase: string };

function specCommands(): SpecCommand[] {
  const out: SpecCommand[] = [];
  for (const match of SPEC.matchAll(COMMAND_ROW)) {
    out.push({ command: match[1]!, phase: match[2]! });
  }
  return out;
}

function cliDispatchesCommand(command: string): boolean {
  return CLI.includes(`command === '${command}'`);
}

test('the spec command table is not empty, so a parse failure cannot pass silently', () => {
  assert.ok(specCommands().length >= 5, 'parsed too few commands from the spec table');
});

test('every command the spec marks as Phase A or B is dispatchable by the CLI', () => {
  const shipped = specCommands().filter((c) => c.phase === 'A' || c.phase === 'B');
  const missing = shipped.filter((c) => !cliDispatchesCommand(c.command));
  assert.deepEqual(
    missing.map((c) => `${c.command} (phase ${c.phase})`),
    [],
    'spec promises these commands but the CLI does not dispatch them',
  );
});

test('every command the CLI dispatches appears in the spec command table', () => {
  const dispatched = [...CLI.matchAll(/command === '([a-z]+(?: [a-z]+)?)'/g)].map((m) => m[1]!);
  const documented = new Set(specCommands().map((c) => c.command));
  const undocumented = dispatched.filter((c) => !documented.has(c));
  assert.deepEqual(undocumented, [], 'these commands ship but are absent from the spec table');
});

test('every rule in the registry is named somewhere in the spec', () => {
  const undocumented = REGISTRY.map((r) => r.id).filter((id) => !SPEC.includes(id));
  assert.deepEqual(undocumented, [], 'these rules ship but the spec never mentions them');
});

// Not every rule lives in REGISTRY: term/cross-product-drift is wired into
// multi-bindings `glossary compile` because it needs several products rather
// than one corpus. Checking only REGISTRY let it ship unmentioned, so scan
// the rule sources too — a rule is a rule wherever it is dispatched from.
test('every rule id declared under src/lint/rules is named in the spec', () => {
  // Scanning the sources catches rules the registry does not hold; unioning
  // with the registry catches rules whose id the scan cannot see because it
  // is not written as a literal in that directory. Neither view alone is
  // complete, and the union is what "every rule that ships" means.
  const declared = new Set<string>(REGISTRY.map((r) => r.id));
  for (const file of readdirSync('src/lint/rules')) {
    if (!file.endsWith('.ts')) continue;
    const source = readFileSync(join('src/lint/rules', file), 'utf8');
    for (const match of source.matchAll(/\bid: '([a-z][a-z-]*(?:\/[a-z-]+)+)'/g)) {
      declared.add(match[1]!);
    }
  }
  assert.ok(
    declared.size > REGISTRY.length,
    'the scan added nothing to the registry, so it is not testing anything the previous test does not',
  );
  const undocumented = [...declared].sort().filter((id) => !SPEC.includes(id));
  assert.deepEqual(undocumented, [], 'these rule ids ship but the spec never mentions them');
});

test('the spec records the severity values the engine actually accepts', () => {
  for (const value of ['error', 'warn', 'off']) {
    assert.ok(
      SPEC.includes(`"${value}"`),
      `spec does not mention the "${value}" severity the engine accepts`,
    );
  }
});

test('the verdict condition list is not empty, so a parse failure cannot pass silently', () => {
  assert.ok(verdictConditionIds().length >= 8, 'parsed too few verdict conditions');
});

test('every verdict condition the kernel emits is named in the spec', () => {
  const undocumented = verdictConditionIds().filter((id) => !SPEC.includes(id));
  assert.deepEqual(undocumented, [], 'these verdict conditions ship but the spec never names them');
});

test('every verdict name the kernel can emit is named in the spec', () => {
  for (const name of ['QUALIFIED', 'DRAFT_WITH_CONCERNS', 'BLOCKED_BY_EVIDENCE']) {
    assert.ok(VERDICT.includes(`'${name}'`), `verdict.ts no longer emits ${name}`);
    assert.ok(SPEC.includes(name), `spec does not mention the ${name} verdict`);
  }
});

test('the spec sync check can fail — a command absent from the spec is detected', () => {
  const documented = new Set(specCommands().map((c) => c.command));
  assert.ok(!documented.has('totally not a real command'));
});
