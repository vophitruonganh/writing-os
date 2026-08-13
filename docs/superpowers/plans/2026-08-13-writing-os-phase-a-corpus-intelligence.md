# writing-os Phase A — Corpus Intelligence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the read-only half of the `wos` kernel — index an existing i18n corpus into SQLite, query it for term frequency and near-duplicate strings, and emit an inconsistency report that a PO/UX can ratify in one sitting.

**Architecture:** A single npm CLI (`wos`) with zero runtime dependencies. Config is JSONC parsed by an in-house comment stripper. i18n files are read through a small glob expander and flattened to `key → text` pairs. Every string is tokenized (Unicode-aware, Vietnamese-safe) and written to a `node:sqlite` database along with an inverted token index. Near-duplicate detection is token-set Jaccard over candidates drawn from that inverted index, clustered with union-find. Everything is deterministic — same corpus in, byte-identical report out.

**Tech Stack:** TypeScript 5.7+ (strict), Node 24 (`node:sqlite`, `node:test`, native type stripping), `tsc` for builds. Dev dependencies only: `typescript`, `@types/node`.

## Global Constraints

Copied verbatim from `writing-os-build-spec.md`. Every task's requirements implicitly include this section.

- **Zero runtime dependencies.** `package.json` `dependencies` must stay empty. `devDependencies` limited to `typescript` and `@types/node`.
- **No network, no model calls, no env reads.** Input comes only from `--flags`, positional args, and stdin.
- **JSON envelope on stdout:** every command prints exactly one JSON object `{ command, verdict, findings[], meta }`.
- **Exit codes:** `0` = pass · `1` = fail with findings · `2` = invalid input/schema. **Phase A commands are informational** — `wos index *` never exits `1`; findings are data, not failure. Exit `1` is reserved for gate commands (`lint`, `*  validate`) in Phase B onward.
- **No natural-language string literals in `src/`.** Domain vocabulary lives in data packs and config. Enforced by `tests/domain-leak.test.ts` (Task 9).
- **Deterministic output.** No `Date.now()`, no `Math.random()`, no unordered iteration in anything that reaches stdout or the database. Sort before you emit.
- **Node ≥ 24.** `engines.node` must declare `">=24"`.
- **Config format is JSONC**, not YAML. Machine-written files (`.db`, baseline) are plain JSON.
- **Every rule/behaviour ships with both a positive and a negative fixture.**
- **TypeScript strict mode**, no `any`, no `enum`, no `namespace`, no parameter properties (Node's type stripping does not support the last three).
- **Imports use explicit `.ts` extensions.** `tsconfig` sets `allowImportingTsExtensions` + `rewriteRelativeImportExtensions` so tests run un-built and `tsc` still emits valid `.js`.
- **Never translate existing Vietnamese comments.** Comments explain *why*, never *what*.

## Deviations from the spec (deliberate, recorded here)

1. **Build tool is `tsc`, not `tsup`.** tsup is one more dependency for no benefit once `rewriteRelativeImportExtensions` handles extension rewriting. Fewer deps is more aligned with principle 7 of the spec.
2. **`wos index *` never exits 1.** A report is not a gate. Documented above under exit codes. `writing-os-build-spec.md` §4.1 should be amended to say so.

## File Structure

```
package.json                     npm manifest, engines, scripts, bin
tsconfig.json                    strict TS config with .ts-extension imports
Makefile                         build / test / lint targets
.gitignore                       node_modules, dist, *.db, .wos/
src/cli.ts                       arg parsing, command dispatch, exit-code mapping
src/envelope.ts                  Envelope + Finding types, emit()
src/errors.ts                    InputError (exit 2)
src/config/jsonc.ts              JSONC comment stripper + parse
src/config/bindings.ts           Bindings type, load + validate
src/corpus/flatten.ts            nested/flat JSON object -> KeyValue[]
src/corpus/glob.ts               {locale} substitution + single-* segment expansion
src/corpus/reader.ts             bindings -> StringRecord[]
src/corpus/tokenize.ts           Unicode/Vietnamese-safe tokenizer
src/index/schema.ts              SQL DDL, openDb()
src/index/build.ts               wos index build
src/index/similarity.ts          jaccard, candidate generation, union-find clustering
src/index/query.ts               wos index query (--term, --similar)
src/index/report.ts              wos index report (JSON model)
src/index/markdown.ts            report -> markdown for human ratification
tests/fixtures/corpus/           sample bilingual i18n tree + bindings.jsonc
tests/*.test.ts                  one test file per src unit
tests/domain-leak.rules.json     banned literal substrings
tests/domain-leak.test.ts        the domain-agnostic gate
```

**Dependency order:** 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8. Task 9 depends only on Task 1.

---

### Task 1: Scaffold, envelope, CLI shell

**Files:**
- Create: `package.json`, `tsconfig.json`, `Makefile`, `.gitignore`
- Create: `src/errors.ts`, `src/envelope.ts`, `src/cli.ts`
- Test: `tests/envelope.test.ts`, `tests/cli.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `class InputError extends Error` (field `exitCode: 2`); `type Severity = 'error' | 'warn' | 'info'`; `type Finding`; `type Envelope`; `function emit(e: Envelope): void`; `function parseArgs(argv: string[]): ParsedArgs`; `type ParsedArgs = { positionals: string[]; flags: Record<string, string | boolean> }`.

- [ ] **Step 1: Write the failing tests**

Create `tests/envelope.test.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnvelope } from '../src/envelope.ts';

test('makeEnvelope defaults to OK with no findings', () => {
  const e = makeEnvelope('index build', [], { files: 3 });
  assert.equal(e.command, 'index build');
  assert.equal(e.verdict, 'OK');
  assert.deepEqual(e.findings, []);
  assert.deepEqual(e.meta, { files: 3 });
});

test('makeEnvelope reports FINDINGS when findings exist', () => {
  const e = makeEnvelope('index report', [
    { rule: 'corpus/near-duplicate', severity: 'warn', message: 'x' },
  ], {});
  assert.equal(e.verdict, 'FINDINGS');
});

test('makeEnvelope serialises to stable JSON key order', () => {
  const e = makeEnvelope('index build', [], {});
  assert.equal(Object.keys(e).join(','), 'command,verdict,findings,meta');
});
```

Create `tests/cli.test.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../src/cli.ts';

test('parseArgs splits positionals and long flags', () => {
  const r = parseArgs(['index', 'build', '--bindings', 'a.jsonc', '--verbose']);
  assert.deepEqual(r.positionals, ['index', 'build']);
  assert.equal(r.flags.bindings, 'a.jsonc');
  assert.equal(r.flags.verbose, true);
});

test('parseArgs supports --key=value', () => {
  const r = parseArgs(['index', 'report', '--format=md']);
  assert.equal(r.flags.format, 'md');
});

test('parseArgs rejects short flags', () => {
  assert.throws(() => parseArgs(['index', '-v']), /unsupported/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/envelope.test.ts tests/cli.test.ts`
Expected: FAIL — `Cannot find module '../src/envelope.ts'`

- [ ] **Step 3: Write `package.json`**

```json
{
  "name": "wos",
  "version": "0.1.0",
  "type": "module",
  "engines": { "node": ">=24" },
  "bin": { "wos": "./dist/cli.js" },
  "files": ["dist"],
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "test": "node --test \"tests/**/*.test.ts\"",
    "lint": "tsc -p tsconfig.json --noEmit"
  },
  "dependencies": {},
  "devDependencies": {
    "typescript": "^5.7.0",
    "@types/node": "^24.0.0"
  }
}
```

- [ ] **Step 4: Write `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "lib": ["ES2023"],
    "types": ["node"],
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "exactOptionalPropertyTypes": false,
    "allowImportingTsExtensions": true,
    "rewriteRelativeImportExtensions": true,
    "verbatimModuleSyntax": true,
    "outDir": "dist",
    "rootDir": ".",
    "declaration": false,
    "sourceMap": false
  },
  "include": ["src/**/*.ts"]
}
```

- [ ] **Step 5: Write `Makefile` and `.gitignore`**

`Makefile` (tabs, not spaces, for recipe lines):

```make
.PHONY: build test lint all
all: lint test
build:
	npm run build
test:
	npm test
lint:
	npm run lint
```

`.gitignore`:

```
node_modules/
dist/
*.db
.wos/
```

- [ ] **Step 6: Write `src/errors.ts`**

```ts
export class InputError extends Error {
  readonly exitCode = 2;
  constructor(message: string) {
    super(message);
    this.name = 'InputError';
  }
}
```

- [ ] **Step 7: Write `src/envelope.ts`**

```ts
export type Severity = 'error' | 'warn' | 'info';

export type Finding = {
  rule: string;
  severity: Severity;
  message: string;
  product?: string;
  locale?: string;
  file?: string;
  key?: string;
  data?: Record<string, unknown>;
};

export type Verdict = 'OK' | 'FINDINGS' | 'ERROR';

export type Envelope = {
  command: string;
  verdict: Verdict;
  findings: Finding[];
  meta: Record<string, unknown>;
};

export function makeEnvelope(
  command: string,
  findings: Finding[],
  meta: Record<string, unknown>,
): Envelope {
  return {
    command,
    verdict: findings.length === 0 ? 'OK' : 'FINDINGS',
    findings,
    meta,
  };
}

export function emit(envelope: Envelope): void {
  process.stdout.write(JSON.stringify(envelope, null, 2) + '\n');
}
```

- [ ] **Step 8: Write `src/cli.ts`**

`main()` is exported so tests can drive it without spawning a process. The `index` subcommands are stubbed here and filled in by later tasks.

```ts
import { InputError } from './errors.ts';
import { emit, makeEnvelope } from './envelope.ts';

export type ParsedArgs = {
  positionals: string[];
  flags: Record<string, string | boolean>;
};

export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith('-')) {
      positionals.push(arg);
      continue;
    }
    if (!arg.startsWith('--')) {
      throw new InputError(`unsupported short flag: ${arg}`);
    }
    const body = arg.slice(2);
    const eq = body.indexOf('=');
    if (eq >= 0) {
      flags[body.slice(0, eq)] = body.slice(eq + 1);
      continue;
    }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[body] = next;
      i++;
    } else {
      flags[body] = true;
    }
  }
  return { positionals, flags };
}

export function requireString(flags: Record<string, string | boolean>, name: string): string {
  const value = flags[name];
  if (typeof value !== 'string' || value.length === 0) {
    throw new InputError(`missing required flag: --${name}`);
  }
  return value;
}

export async function main(argv: string[]): Promise<number> {
  try {
    const { positionals, flags } = parseArgs(argv);
    const command = positionals.join(' ');
    if (command === '' || flags.help === true) {
      emit(makeEnvelope('help', [], { commands: ['index build', 'index query', 'index report'] }));
      return 0;
    }
    if (command === 'index build' || command === 'index query' || command === 'index report') {
      throw new InputError(`command not implemented: ${command}`);
    }
    throw new InputError(`unknown command: ${command}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emit({ command: 'error', verdict: 'ERROR', findings: [], meta: { message } });
    return error instanceof InputError ? error.exitCode : 2;
  }
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}
```

The entry-point guard must be exact. A loose check (for example comparing basenames) makes `main()` run when a test imports `parseArgs`, which pollutes test output with envelope JSON. Add these imports at the top of the file alongside the others:

```ts
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
```

- [ ] **Step 9: Run tests to verify they pass**

Run: `npm install && node --test tests/envelope.test.ts tests/cli.test.ts`
Expected: PASS, 6 tests

- [ ] **Step 10: Verify the lint gate passes**

Run: `make lint`
Expected: no output, exit 0

- [ ] **Step 11: Commit**

```bash
git add package.json tsconfig.json Makefile .gitignore src/ tests/
git commit -m "feat(kernel): scaffold wos CLI with JSON envelope and exit codes"
```

---

### Task 2: JSONC parser and bindings loader

**Files:**
- Create: `src/config/jsonc.ts`, `src/config/bindings.ts`
- Create: `tests/fixtures/corpus/writing/bindings.jsonc`
- Test: `tests/jsonc.test.ts`, `tests/bindings.test.ts`

**Interfaces:**
- Consumes: `InputError` from `src/errors.ts`.
- Produces: `function stripJsonComments(input: string): string`; `function parseJsonc<T>(input: string, sourceName: string): T`; `type Bindings`; `function loadBindings(path: string): Bindings`.

`Bindings` is the shape every later task reads config from:

```ts
export type Bindings = {
  product: string;
  locales: string[];
  i18n: { path: string; format: 'flat-json' | 'nested-json' }[];
  componentMap: Record<string, string>;
  budgets: Record<string, number>;
};
```

- [ ] **Step 1: Write the failing tests**

Create `tests/jsonc.test.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripJsonComments, parseJsonc } from '../src/config/jsonc.ts';

test('strips line comments', () => {
  assert.equal(stripJsonComments('{"a":1} // tail'), '{"a":1}         ');
});

test('strips block comments', () => {
  assert.equal(stripJsonComments('{/* x */"a":1}'), '{        "a":1}');
});

test('does not strip comment markers inside strings', () => {
  const src = '{"url":"https://a.b//c","note":"/* keep */"}';
  assert.equal(stripJsonComments(src), src);
});

test('handles escaped quotes inside strings', () => {
  const src = '{"a":"say \\" // not a comment"}';
  assert.equal(stripJsonComments(src), src);
});

test('parseJsonc drops trailing commas', () => {
  assert.deepEqual(parseJsonc('{"a":[1,2,],}', 'x'), { a: [1, 2] });
});

test('parseJsonc throws InputError naming the source', () => {
  assert.throws(() => parseJsonc('{oops', 'bindings.jsonc'), /bindings\.jsonc/);
});
```

Create `tests/bindings.test.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBindings } from '../src/config/bindings.ts';

const FIXTURE = 'tests/fixtures/corpus/writing/bindings.jsonc';

test('loads the fixture bindings', () => {
  const b = loadBindings(FIXTURE);
  assert.equal(b.product, 'fixture-product');
  assert.deepEqual(b.locales, ['en', 'vi']);
  assert.equal(b.i18n[0]!.format, 'nested-json');
  assert.equal(b.budgets.button, 25);
});

test('rejects bindings with no locales', () => {
  assert.throws(
    () => loadBindings('tests/fixtures/bad-bindings-no-locales.jsonc'),
    /locales/,
  );
});

test('rejects an unknown i18n format', () => {
  assert.throws(
    () => loadBindings('tests/fixtures/bad-bindings-format.jsonc'),
    /format/,
  );
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/jsonc.test.ts tests/bindings.test.ts`
Expected: FAIL — modules not found

- [ ] **Step 3: Write `src/config/jsonc.ts`**

Comments are replaced by spaces rather than removed so that error offsets from `JSON.parse` still point at the right column.

```ts
import { InputError } from '../errors.ts';

export function stripJsonComments(input: string): string {
  const out = input.split('');
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '/' && input[i + 1] === '/') {
      while (i < input.length && input[i] !== '\n') { out[i] = ' '; i++; }
      i--;
      continue;
    }
    if (ch === '/' && input[i + 1] === '*') {
      const end = input.indexOf('*/', i + 2);
      const stop = end === -1 ? input.length : end + 2;
      for (let j = i; j < stop; j++) out[j] = input[j] === '\n' ? '\n' : ' ';
      i = stop - 1;
      continue;
    }
  }
  return out.join('');
}

function stripTrailingCommas(input: string): string {
  const out = input.split('');
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch !== ',') continue;
    let j = i + 1;
    while (j < input.length && /\s/.test(input[j]!)) j++;
    if (input[j] === '}' || input[j] === ']') out[i] = ' ';
  }
  return out.join('');
}

export function parseJsonc<T>(input: string, sourceName: string): T {
  const cleaned = stripTrailingCommas(stripJsonComments(input));
  try {
    return JSON.parse(cleaned) as T;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new InputError(`cannot parse ${sourceName}: ${detail}`);
  }
}
```

- [ ] **Step 4: Write `src/config/bindings.ts`**

```ts
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { InputError } from '../errors.ts';
import { parseJsonc } from './jsonc.ts';

export type I18nSource = { path: string; format: 'flat-json' | 'nested-json' };

export type Bindings = {
  product: string;
  locales: string[];
  i18n: I18nSource[];
  componentMap: Record<string, string>;
  budgets: Record<string, number>;
  root: string;
};

const FORMATS = new Set(['flat-json', 'nested-json']);

export function loadBindings(path: string): Bindings {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new InputError(`cannot read bindings file: ${path}`);
  }
  const parsed = parseJsonc<Record<string, unknown>>(raw, path);

  const product = parsed.product;
  if (typeof product !== 'string' || product.length === 0) {
    throw new InputError(`${path}: product must be a non-empty string`);
  }

  const locales = parsed.locales;
  if (!Array.isArray(locales) || locales.length === 0 || locales.some((l) => typeof l !== 'string')) {
    throw new InputError(`${path}: locales must be a non-empty array of strings`);
  }

  const sources = parsed.i18n;
  if (!Array.isArray(sources) || sources.length === 0) {
    throw new InputError(`${path}: i18n must be a non-empty array`);
  }
  const i18n: I18nSource[] = sources.map((entry, i) => {
    const item = entry as Record<string, unknown>;
    if (typeof item.path !== 'string' || item.path.length === 0) {
      throw new InputError(`${path}: i18n[${i}].path must be a non-empty string`);
    }
    if (typeof item.format !== 'string' || !FORMATS.has(item.format)) {
      throw new InputError(`${path}: i18n[${i}].format must be flat-json or nested-json`);
    }
    return { path: item.path, format: item.format as I18nSource['format'] };
  });

  return {
    product,
    locales: [...(locales as string[])].sort(),
    i18n,
    componentMap: (parsed.componentMap ?? {}) as Record<string, string>,
    budgets: (parsed.budgets ?? {}) as Record<string, number>,
    root: dirname(dirname(path)),
  };
}
```

`root` is two levels up from `writing/bindings.jsonc`, i.e. the product repo root that `i18n[].path` is relative to.

- [ ] **Step 5: Write the fixture bindings**

Create `tests/fixtures/corpus/writing/bindings.jsonc`:

```jsonc
{
  // Fixture product used by the Phase A test suite.
  "product": "fixture-product",
  "locales": ["en", "vi"],
  "i18n": [
    { "path": "locales/{locale}/*.json", "format": "nested-json" }
  ],
  "componentMap": {
    "error-message": "errors.*",
    "cta": "*.cta.*"
  },
  "budgets": { "button": 25, "cta": 25, "toast": 90 }
}
```

`cta` must have a budget entry: `componentMap` resolves `cart.cta.checkout` to component type `cta`, and `report` only checks length for component types that have a budget. Without it the over-budget assertion in Task 8 silently finds nothing.

Create `tests/fixtures/bad-bindings-no-locales.jsonc`:

```jsonc
{ "product": "x", "locales": [], "i18n": [{ "path": "a", "format": "flat-json" }] }
```

Create `tests/fixtures/bad-bindings-format.jsonc`:

```jsonc
{ "product": "x", "locales": ["en"], "i18n": [{ "path": "a", "format": "yaml" }] }
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `node --test tests/jsonc.test.ts tests/bindings.test.ts`
Expected: PASS, 9 tests

- [ ] **Step 7: Commit**

```bash
git add src/config tests/jsonc.test.ts tests/bindings.test.ts tests/fixtures
git commit -m "feat(kernel): add JSONC parser and bindings loader"
```

---

### Task 3: Corpus reader

**Files:**
- Create: `src/corpus/flatten.ts`, `src/corpus/glob.ts`, `src/corpus/reader.ts`
- Create: `tests/fixtures/corpus/locales/en/app.json`, `tests/fixtures/corpus/locales/vi/app.json`
- Test: `tests/flatten.test.ts`, `tests/glob.test.ts`, `tests/reader.test.ts`

**Interfaces:**
- Consumes: `Bindings` from `src/config/bindings.ts`, `InputError`.
- Produces: `type KeyValue = { key: string; text: string }`; `function flattenJson(value: unknown, prefix?: string): KeyValue[]`; `function expandPattern(root: string, pattern: string): string[]`; `type StringRecord`; `function readCorpus(bindings: Bindings): StringRecord[]`.

```ts
export type StringRecord = {
  product: string;
  locale: string;
  file: string;   // path relative to bindings.root
  key: string;
  text: string;
};
```

- [ ] **Step 1: Write the failing tests**

Create `tests/flatten.test.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flattenJson } from '../src/corpus/flatten.ts';

test('flattens nested objects with dot paths', () => {
  assert.deepEqual(flattenJson({ errors: { timeout: 'Timed out' } }), [
    { key: 'errors.timeout', text: 'Timed out' },
  ]);
});

test('flat objects are just depth-one nesting', () => {
  assert.deepEqual(flattenJson({ 'errors.timeout': 'Timed out' }), [
    { key: 'errors.timeout', text: 'Timed out' },
  ]);
});

test('emits keys in sorted order regardless of insertion order', () => {
  const keys = flattenJson({ b: 'B', a: 'A' }).map((kv) => kv.key);
  assert.deepEqual(keys, ['a', 'b']);
});

test('indexes array members numerically', () => {
  assert.deepEqual(flattenJson({ tips: ['one', 'two'] }), [
    { key: 'tips.0', text: 'one' },
    { key: 'tips.1', text: 'two' },
  ]);
});

test('skips non-string leaves', () => {
  assert.deepEqual(flattenJson({ a: 1, b: null, c: true, d: 'keep' }), [
    { key: 'd', text: 'keep' },
  ]);
});
```

Create `tests/glob.test.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expandPattern } from '../src/corpus/glob.ts';

const ROOT = 'tests/fixtures/corpus';

test('expands a wildcard basename into sorted file paths', () => {
  const files = expandPattern(ROOT, 'locales/en/*.json');
  assert.deepEqual(files, ['tests/fixtures/corpus/locales/en/app.json']);
});

test('returns empty for a directory that does not exist', () => {
  assert.deepEqual(expandPattern(ROOT, 'nope/*.json'), []);
});

test('matches literal segments exactly', () => {
  assert.deepEqual(expandPattern(ROOT, 'locales/e*/app.json'), [
    'tests/fixtures/corpus/locales/en/app.json',
  ]);
});
```

Create `tests/reader.test.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBindings } from '../src/config/bindings.ts';
import { readCorpus } from '../src/corpus/reader.ts';

test('reads both locales from the fixture corpus', () => {
  const records = readCorpus(loadBindings('tests/fixtures/corpus/writing/bindings.jsonc'));
  const locales = [...new Set(records.map((r) => r.locale))].sort();
  assert.deepEqual(locales, ['en', 'vi']);
  assert.ok(records.length >= 12);
});

test('records are sorted by locale then file then key', () => {
  const records = readCorpus(loadBindings('tests/fixtures/corpus/writing/bindings.jsonc'));
  const sorted = [...records].sort((a, b) =>
    a.locale.localeCompare(b.locale) || a.file.localeCompare(b.file) || a.key.localeCompare(b.key),
  );
  assert.deepEqual(records, sorted);
});

test('every record carries the product name from bindings', () => {
  const records = readCorpus(loadBindings('tests/fixtures/corpus/writing/bindings.jsonc'));
  assert.ok(records.every((r) => r.product === 'fixture-product'));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/flatten.test.ts tests/glob.test.ts tests/reader.test.ts`
Expected: FAIL — modules not found

- [ ] **Step 3: Write `src/corpus/flatten.ts`**

```ts
export type KeyValue = { key: string; text: string };

export function flattenJson(value: unknown, prefix = ''): KeyValue[] {
  if (typeof value === 'string') {
    return prefix === '' ? [] : [{ key: prefix, text: value }];
  }
  if (value === null || typeof value !== 'object') return [];
  const out: KeyValue[] = [];
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      out.push(...flattenJson(item, prefix === '' ? String(i) : `${prefix}.${i}`));
    });
    return out;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record).sort()) {
    out.push(...flattenJson(record[key], prefix === '' ? key : `${prefix}.${key}`));
  }
  return out;
}
```

- [ ] **Step 4: Write `src/corpus/glob.ts`**

Only `{locale}` substitution and a single-segment `*` are supported. `**` is deliberately out of scope for Phase A; a bindings file using it must be rejected by the caller.

```ts
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function segmentMatches(segment: string, name: string): boolean {
  if (!segment.includes('*')) return segment === name;
  const pattern = segment.split('*').map(escapeRegExp).join('[^/]*');
  return new RegExp(`^${pattern}$`).test(name);
}

export function expandPattern(root: string, pattern: string): string[] {
  const segments = pattern.split('/').filter((s) => s.length > 0);
  let current = [root];
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    const isLast = i === segments.length - 1;
    const next: string[] = [];
    for (const dir of current) {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        if (!segmentMatches(segment, entry.name)) continue;
        if (isLast ? entry.isFile() : entry.isDirectory()) next.push(join(dir, entry.name));
      }
    }
    current = next;
  }
  return current;
}

export function substituteLocale(pattern: string, locale: string): string {
  return pattern.split('{locale}').join(locale);
}
```

- [ ] **Step 5: Write `src/corpus/reader.ts`**

```ts
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import type { Bindings } from '../config/bindings.ts';
import { InputError } from '../errors.ts';
import { flattenJson } from './flatten.ts';
import { expandPattern, substituteLocale } from './glob.ts';

export type StringRecord = {
  product: string;
  locale: string;
  file: string;
  key: string;
  text: string;
};

export function readCorpus(bindings: Bindings): StringRecord[] {
  const records: StringRecord[] = [];
  for (const source of bindings.i18n) {
    if (source.path.includes('**')) {
      throw new InputError(`i18n path pattern does not support **: ${source.path}`);
    }
    for (const locale of bindings.locales) {
      const pattern = substituteLocale(source.path, locale);
      for (const absolute of expandPattern(bindings.root, pattern)) {
        const file = relative(bindings.root, absolute);
        let parsed: unknown;
        try {
          parsed = JSON.parse(readFileSync(absolute, 'utf8'));
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new InputError(`cannot parse ${file}: ${detail}`);
        }
        for (const kv of flattenJson(parsed)) {
          records.push({ product: bindings.product, locale, file, key: kv.key, text: kv.text });
        }
      }
    }
  }
  records.sort(
    (a, b) =>
      a.locale.localeCompare(b.locale) ||
      a.file.localeCompare(b.file) ||
      a.key.localeCompare(b.key),
  );
  return records;
}
```

- [ ] **Step 6: Write the corpus fixtures**

The fixture must contain, on purpose: a term used inconsistently (`Đăng xuất` vs `Thoát` vs `Sign out` / `Log out`), a key present in EN but missing in VI, a placeholder present in one locale and absent in the other, a near-duplicate pair, and one string over the button budget. Later tasks assert on exactly these.

Create `tests/fixtures/corpus/locales/en/app.json`:

```json
{
  "auth": {
    "signOut": "Sign out",
    "signOutConfirm": "Sign out of your account?",
    "logOutButton": "Log out",
    "sessionExpired": "Your session expired. Sign in again to continue."
  },
  "errors": {
    "timeout": "The payment gateway timed out. You have not been charged.",
    "timeoutRetry": "The payment gateway timed out. You were not charged.",
    "unknown": "Something went wrong."
  },
  "cart": {
    "cta": { "checkout": "Proceed to checkout now and confirm" },
    "count": "You have {count} items in your cart"
  },
  "onboarding": {
    "welcome": "Welcome aboard",
    "skip": "Skip for now"
  }
}
```

Create `tests/fixtures/corpus/locales/vi/app.json`:

```json
{
  "auth": {
    "signOut": "Đăng xuất",
    "signOutConfirm": "Thoát khỏi tài khoản?",
    "logOutButton": "Thoát",
    "sessionExpired": "Phiên đăng nhập đã hết hạn. Đăng nhập lại để tiếp tục."
  },
  "errors": {
    "timeout": "Cổng thanh toán đã hết thời gian chờ. Bạn chưa bị trừ tiền.",
    "timeoutRetry": "Cổng thanh toán hết thời gian chờ. Bạn chưa bị trừ tiền.",
    "unknown": "Đã có lỗi xảy ra."
  },
  "cart": {
    "cta": { "checkout": "Tiến hành thanh toán ngay và xác nhận" },
    "count": "Giỏ hàng của bạn có sản phẩm"
  },
  "onboarding": {
    "welcome": "Chào mừng bạn"
  }
}
```

Deliberate defects encoded above, for later assertions:
- `onboarding.skip` exists in EN, missing in VI → `i18n/missing-locale`
- `cart.count` has `{count}` in EN, missing in VI → `i18n/missing-variable`
- `auth.signOut` / `auth.logOutButton` are the same concept with different terms in both locales. At threshold 0.6 the near-duplicate pass **does not** catch this pair (`Sign out` vs `Log out` scores 0.33) and no test asserts that it does. That is the honest limit of token-set similarity: it finds rewordings, not synonyms. This pair is the motivating example for glossary-driven `term/forbidden-synonym` in Phase B
- `errors.timeout` / `errors.timeoutRetry` are near-duplicates in both locales
- `cart.cta.checkout` exceeds the 25-char button budget in both locales

- [ ] **Step 7: Run tests to verify they pass**

Run: `node --test tests/flatten.test.ts tests/glob.test.ts tests/reader.test.ts`
Expected: PASS, 11 tests

- [ ] **Step 8: Commit**

```bash
git add src/corpus tests/flatten.test.ts tests/glob.test.ts tests/reader.test.ts tests/fixtures
git commit -m "feat(kernel): read i18n corpus into flat sorted string records"
```

---

### Task 4: Unicode-safe tokenizer

**Files:**
- Create: `src/corpus/tokenize.ts`
- Test: `tests/tokenize.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `function tokenize(text: string): string[]`; `function tokenSet(text: string): Set<string>`.

- [ ] **Step 1: Write the failing test**

Create `tests/tokenize.test.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, tokenSet } from '../src/corpus/tokenize.ts';

test('lowercases and splits on punctuation', () => {
  assert.deepEqual(tokenize('Sign out of your account?'), ['sign', 'out', 'of', 'your', 'account']);
});

test('keeps Vietnamese diacritics intact', () => {
  assert.deepEqual(tokenize('Đăng xuất'), ['đăng', 'xuất']);
});

test('treats decomposed and precomposed Vietnamese as the same token', () => {
  const precomposed = tokenize('xuất');
  const decomposed = tokenize('xua\u0301t');
  assert.deepEqual(precomposed, decomposed);
});

test('preserves placeholders as single tokens', () => {
  assert.deepEqual(tokenize('You have {count} items'), ['you', 'have', 'items', '{count}']);
});

test('keeps numbers as tokens', () => {
  assert.deepEqual(tokenize('retry in 30 seconds'), ['retry', 'in', '30', 'seconds']);
});

test('returns an empty array for punctuation-only input', () => {
  assert.deepEqual(tokenize('!!! ...'), []);
});

test('tokenSet deduplicates', () => {
  assert.deepEqual([...tokenSet('go go go')], ['go']);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/tokenize.test.ts`
Expected: FAIL — module not found

- [ ] **Step 3: Write `src/corpus/tokenize.ts`**

NFC normalisation runs first so that a decomposed `xua\u0301t` and a precomposed `xuất` produce the same token — otherwise the same Vietnamese word from two different source files would never match.

```ts
const PLACEHOLDER = /\{[a-zA-Z0-9_]+\}/g;
const WORD = /\p{L}[\p{L}\p{M}\p{N}]*|\p{N}+/gu;

export function tokenize(text: string): string[] {
  const normalized = text.normalize('NFC');
  const placeholders = (normalized.match(PLACEHOLDER) ?? []).map((p) => p.toLowerCase());
  const words = normalized.replace(PLACEHOLDER, ' ').toLowerCase().match(WORD) ?? [];
  return [...words, ...placeholders];
}

export function tokenSet(text: string): Set<string> {
  return new Set(tokenize(text));
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/tokenize.test.ts`
Expected: PASS, 7 tests

- [ ] **Step 5: Commit**

```bash
git add src/corpus/tokenize.ts tests/tokenize.test.ts
git commit -m "feat(kernel): add Unicode-safe tokenizer with placeholder handling"
```

---

### Task 5: `wos index build`

**Files:**
- Create: `src/index/schema.ts`, `src/index/build.ts`
- Modify: `src/cli.ts` (replace the `index build` stub)
- Test: `tests/index-build.test.ts`

**Interfaces:**
- Consumes: `readCorpus`, `StringRecord`, `tokenize`, `loadBindings`, `makeEnvelope`, `InputError`.
- Produces: `function openDb(path: string): DatabaseSync`; `function createSchema(db: DatabaseSync): void`; `function buildIndex(options: { bindingsPath: string; dbPath: string }): Envelope`.

- [ ] **Step 1: Write the failing test**

Create `tests/index-build.test.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildIndex } from '../src/index/build.ts';

const BINDINGS = 'tests/fixtures/corpus/writing/bindings.jsonc';

function tempDb(): string {
  return join(mkdtempSync(join(tmpdir(), 'wos-')), 'corpus.db');
}

test('build writes one row per string and reports counts', () => {
  const dbPath = tempDb();
  const envelope = buildIndex({ bindingsPath: BINDINGS, dbPath });
  assert.equal(envelope.command, 'index build');
  assert.equal(envelope.verdict, 'OK');
  const db = new DatabaseSync(dbPath);
  const row = db.prepare('SELECT COUNT(*) AS n FROM strings').get() as { n: number };
  assert.equal(row.n, envelope.meta.strings);
  assert.ok(row.n >= 12);
  db.close();
  rmSync(dbPath, { force: true });
});

test('build populates the inverted token index', () => {
  const dbPath = tempDb();
  buildIndex({ bindingsPath: BINDINGS, dbPath });
  const db = new DatabaseSync(dbPath);
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM tokens WHERE token = ?')
    .get('đăng') as { n: number };
  assert.ok(row.n >= 2);
  db.close();
  rmSync(dbPath, { force: true });
});

test('rebuilding over an existing database is idempotent', () => {
  const dbPath = tempDb();
  const first = buildIndex({ bindingsPath: BINDINGS, dbPath });
  const second = buildIndex({ bindingsPath: BINDINGS, dbPath });
  assert.deepEqual(first.meta, second.meta);
  rmSync(dbPath, { force: true });
});

test('build rejects a bindings path that does not exist', () => {
  assert.throws(() => buildIndex({ bindingsPath: 'nope.jsonc', dbPath: tempDb() }), /cannot read/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/index-build.test.ts`
Expected: FAIL — module not found

- [ ] **Step 3: Write `src/index/schema.ts`**

`char_len` is stored at build time so length queries never re-scan text. `component_type` is resolved from `bindings.componentMap` by simple glob-on-key.

```ts
import { DatabaseSync } from 'node:sqlite';

export const DDL = `
DROP TABLE IF EXISTS strings;
DROP TABLE IF EXISTS tokens;
DROP TABLE IF EXISTS meta;
CREATE TABLE strings (
  id INTEGER PRIMARY KEY,
  product TEXT NOT NULL,
  locale TEXT NOT NULL,
  file TEXT NOT NULL,
  key TEXT NOT NULL,
  text TEXT NOT NULL,
  char_len INTEGER NOT NULL,
  component_type TEXT
);
CREATE INDEX idx_strings_key ON strings(key);
CREATE INDEX idx_strings_locale ON strings(locale);
CREATE INDEX idx_strings_product ON strings(product);
CREATE TABLE tokens (
  string_id INTEGER NOT NULL,
  token TEXT NOT NULL
);
CREATE INDEX idx_tokens_token ON tokens(token);
CREATE INDEX idx_tokens_string ON tokens(string_id);
CREATE TABLE meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
`;

export function openDb(path: string): DatabaseSync {
  return new DatabaseSync(path);
}

export function createSchema(db: DatabaseSync): void {
  db.exec(DDL);
}

export function keyMatchesGlob(pattern: string, key: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped.split('*').join('.*')}$`).test(key);
}

export function resolveComponentType(
  componentMap: Record<string, string>,
  key: string,
): string | null {
  for (const name of Object.keys(componentMap).sort()) {
    if (keyMatchesGlob(componentMap[name]!, key)) return name;
  }
  return null;
}
```

Note `keyMatchesGlob` escapes every regex metacharacter *except* `*`, then expands `*` to `.*`.

- [ ] **Step 4: Write `src/index/build.ts`**

```ts
import { loadBindings } from '../config/bindings.ts';
import { readCorpus } from '../corpus/reader.ts';
import { tokenize } from '../corpus/tokenize.ts';
import { makeEnvelope, type Envelope } from '../envelope.ts';
import { createSchema, openDb, resolveComponentType } from './schema.ts';

export type BuildOptions = { bindingsPath: string; dbPath: string };

export function buildIndex(options: BuildOptions): Envelope {
  const bindings = loadBindings(options.bindingsPath);
  const records = readCorpus(bindings);

  const db = openDb(options.dbPath);
  try {
    createSchema(db);
    const insertString = db.prepare(
      'INSERT INTO strings (id, product, locale, file, key, text, char_len, component_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const insertToken = db.prepare('INSERT INTO tokens (string_id, token) VALUES (?, ?)');
    const insertMeta = db.prepare('INSERT INTO meta (k, v) VALUES (?, ?)');

    db.exec('BEGIN');
    let tokenCount = 0;
    records.forEach((record, i) => {
      const id = i + 1;
      const componentType = resolveComponentType(bindings.componentMap, record.key);
      insertString.run(
        id,
        record.product,
        record.locale,
        record.file,
        record.key,
        record.text,
        record.text.length,
        componentType,
      );
      for (const token of new Set(tokenize(record.text))) {
        insertToken.run(id, token);
        tokenCount++;
      }
    });
    insertMeta.run('product', bindings.product);
    insertMeta.run('locales', bindings.locales.join(','));
    insertMeta.run('schema_version', '1');
    db.exec('COMMIT');

    return makeEnvelope('index build', [], {
      product: bindings.product,
      locales: bindings.locales,
      strings: records.length,
      tokens: tokenCount,
      db: options.dbPath,
    });
  } finally {
    db.close();
  }
}
```

- [ ] **Step 5: Wire the command into `src/cli.ts`**

Replace the stub branch for `index build` with:

```ts
    if (command === 'index build') {
      const envelope = buildIndex({
        bindingsPath: requireString(flags, 'bindings'),
        dbPath: requireString(flags, 'out'),
      });
      emit(envelope);
      return 0;
    }
```

Add at the top of the file: `import { buildIndex } from './index/build.ts';`

- [ ] **Step 6: Run tests to verify they pass**

Run: `node --test tests/index-build.test.ts`
Expected: PASS, 4 tests

- [ ] **Step 7: Verify the CLI end to end**

Run: `node src/cli.ts index build --bindings tests/fixtures/corpus/writing/bindings.jsonc --out /tmp/wos-fixture.db`
Expected: a JSON envelope with `"verdict": "OK"` and `"strings"` ≥ 12, exit code 0

- [ ] **Step 8: Commit**

```bash
git add src/index/schema.ts src/index/build.ts src/cli.ts tests/index-build.test.ts
git commit -m "feat(kernel): add wos index build backed by node:sqlite"
```

---

### Task 6: Similarity and clustering

**Files:**
- Create: `src/index/similarity.ts`
- Test: `tests/similarity.test.ts`

**Interfaces:**
- Consumes: nothing (pure functions over token arrays).
- Produces:

```ts
export type SimilarityDoc = { id: number; tokens: string[] };
export function jaccard(a: Set<string>, b: Set<string>): number;
export function candidatePairs(docs: SimilarityDoc[], dfCutoff: number): [number, number][];
export function clusterDocs(docs: SimilarityDoc[], threshold: number, dfCutoff: number): number[][];
```

`dfCutoff` is a fraction in `(0, 1]`. Tokens appearing in more than that fraction of documents are skipped for *candidate generation* only — they still count in the Jaccard score. Without this, common words like `the` or `bạn` make every string a candidate for every other and the pass becomes quadratic on real corpora.

The cutoff is `Math.ceil(docs.length * dfCutoff)`, not `floor`. With `floor`, a three-document corpus at `dfCutoff` 0.6 yields a cutoff of 1, which drops every token shared by even two documents — that is, every token that could ever produce a candidate pair. `ceil` keeps the boundary inclusive, which is what "appears in at most 60% of documents" means.

- [ ] **Step 1: Write the failing test**

Create `tests/similarity.test.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jaccard, candidatePairs, clusterDocs } from '../src/index/similarity.ts';

test('jaccard of identical sets is 1', () => {
  assert.equal(jaccard(new Set(['a', 'b']), new Set(['a', 'b'])), 1);
});

test('jaccard of disjoint sets is 0', () => {
  assert.equal(jaccard(new Set(['a']), new Set(['b'])), 0);
});

test('jaccard of two empty sets is 1', () => {
  assert.equal(jaccard(new Set(), new Set()), 1);
});

test('jaccard is symmetric and correct for a partial overlap', () => {
  const a = new Set(['a', 'b', 'c']);
  const b = new Set(['b', 'c', 'd']);
  assert.equal(jaccard(a, b), 0.5);
  assert.equal(jaccard(b, a), 0.5);
});

test('candidatePairs skips tokens above the document-frequency cutoff', () => {
  const docs = [
    { id: 1, tokens: ['the', 'cat'] },
    { id: 2, tokens: ['the', 'dog'] },
    { id: 3, tokens: ['the', 'cat'] },
  ];
  const pairs = candidatePairs(docs, 0.6);
  assert.deepEqual(pairs, [[1, 3]]);
});

test('candidatePairs returns each pair once, low id first', () => {
  const docs = [
    { id: 7, tokens: ['x', 'y'] },
    { id: 3, tokens: ['x', 'y'] },
  ];
  assert.deepEqual(candidatePairs(docs, 1), [[3, 7]]);
});

test('clusterDocs groups transitively and sorts deterministically', () => {
  const docs = [
    { id: 1, tokens: ['payment', 'gateway', 'timed', 'out'] },
    { id: 2, tokens: ['payment', 'gateway', 'timed', 'out', 'again'] },
    { id: 3, tokens: ['welcome', 'aboard'] },
  ];
  assert.deepEqual(clusterDocs(docs, 0.6, 1), [[1, 2]]);
});

test('clusterDocs returns no clusters when nothing meets the threshold', () => {
  const docs = [
    { id: 1, tokens: ['a', 'b'] },
    { id: 2, tokens: ['c', 'd'] },
  ];
  assert.deepEqual(clusterDocs(docs, 0.6, 1), []);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/similarity.test.ts`
Expected: FAIL — module not found

- [ ] **Step 3: Write `src/index/similarity.ts`**

```ts
export type SimilarityDoc = { id: number; tokens: string[] };

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let intersection = 0;
  for (const token of small) if (large.has(token)) intersection++;
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function candidatePairs(docs: SimilarityDoc[], dfCutoff: number): [number, number][] {
  const postings = new Map<string, number[]>();
  for (const doc of docs) {
    for (const token of new Set(doc.tokens)) {
      const list = postings.get(token);
      if (list === undefined) postings.set(token, [doc.id]);
      else list.push(doc.id);
    }
  }
  const maxDf = Math.max(1, Math.ceil(docs.length * dfCutoff));
  const seen = new Set<string>();
  const pairs: [number, number][] = [];
  for (const token of [...postings.keys()].sort()) {
    const ids = postings.get(token)!;
    if (ids.length > maxDf) continue;
    const sorted = [...ids].sort((x, y) => x - y);
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const key = `${sorted[i]}:${sorted[j]}`;
        if (seen.has(key)) continue;
        seen.add(key);
        pairs.push([sorted[i]!, sorted[j]!]);
      }
    }
  }
  pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  return pairs;
}

export function clusterDocs(
  docs: SimilarityDoc[],
  threshold: number,
  dfCutoff: number,
): number[][] {
  const sets = new Map<number, Set<string>>();
  for (const doc of docs) sets.set(doc.id, new Set(doc.tokens));

  const parent = new Map<number, number>();
  for (const doc of docs) parent.set(doc.id, doc.id);
  const find = (x: number): number => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let cursor = x;
    while (parent.get(cursor) !== root) {
      const next = parent.get(cursor)!;
      parent.set(cursor, root);
      cursor = next;
    }
    return root;
  };
  const union = (x: number, y: number): void => {
    const rx = find(x);
    const ry = find(y);
    if (rx === ry) return;
    if (rx < ry) parent.set(ry, rx);
    else parent.set(rx, ry);
  };

  for (const [a, b] of candidatePairs(docs, dfCutoff)) {
    if (jaccard(sets.get(a)!, sets.get(b)!) >= threshold) union(a, b);
  }

  const groups = new Map<number, number[]>();
  for (const doc of docs) {
    const root = find(doc.id);
    const group = groups.get(root);
    if (group === undefined) groups.set(root, [doc.id]);
    else group.push(doc.id);
  }
  return [...groups.values()]
    .filter((group) => group.length > 1)
    .map((group) => [...group].sort((x, y) => x - y))
    .sort((g, h) => g[0]! - h[0]!);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/similarity.test.ts`
Expected: PASS, 8 tests

- [ ] **Step 5: Commit**

```bash
git add src/index/similarity.ts tests/similarity.test.ts
git commit -m "feat(kernel): add Jaccard similarity with df-capped candidate clustering"
```

---

### Task 7: `wos index query`

**Files:**
- Create: `src/index/query.ts`
- Modify: `src/cli.ts` (replace the `index query` stub)
- Test: `tests/index-query.test.ts`

**Interfaces:**
- Consumes: `openDb` from `src/index/schema.ts`, `tokenize`, `jaccard`, `makeEnvelope`, `InputError`.
- Produces: `function queryTerm(dbPath: string, term: string): Envelope`; `function querySimilar(dbPath: string, text: string, threshold: number): Envelope`.

`queryTerm` answers "where is this term used and how often". `querySimilar` answers "does a string like this already exist" — the reuse check that stops the corpus growing new near-duplicates.

- [ ] **Step 1: Write the failing test**

Create `tests/index-query.test.ts`:

```ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIndex } from '../src/index/build.ts';
import { queryTerm, querySimilar } from '../src/index/query.ts';

let dbPath = '';

before(() => {
  dbPath = join(mkdtempSync(join(tmpdir(), 'wos-')), 'corpus.db');
  buildIndex({ bindingsPath: 'tests/fixtures/corpus/writing/bindings.jsonc', dbPath });
});

after(() => rmSync(dbPath, { force: true }));

test('queryTerm reports every occurrence of a Vietnamese term', () => {
  const envelope = queryTerm(dbPath, 'Đăng xuất');
  const occurrences = envelope.meta.occurrences as { key: string }[];
  assert.ok(occurrences.some((o) => o.key === 'auth.signOut'));
  assert.equal(envelope.meta.term, 'đăng xuất');
});

test('queryTerm returns zero occurrences for an absent term', () => {
  const envelope = queryTerm(dbPath, 'zzzznotpresent');
  assert.equal((envelope.meta.occurrences as unknown[]).length, 0);
  assert.equal(envelope.verdict, 'OK');
});

test('querySimilar finds the near-duplicate timeout message', () => {
  const envelope = querySimilar(
    dbPath,
    'The payment gateway timed out. You have not been charged.',
    0.6,
  );
  const matches = envelope.meta.matches as { key: string; score: number }[];
  const keys = matches.map((m) => m.key);
  assert.ok(keys.includes('errors.timeoutRetry'));
  assert.ok(matches.every((m) => m.score >= 0.6));
});

test('querySimilar orders matches by descending score then key', () => {
  const envelope = querySimilar(dbPath, 'The payment gateway timed out.', 0.3);
  const matches = envelope.meta.matches as { key: string; score: number }[];
  for (let i = 1; i < matches.length; i++) {
    const prev = matches[i - 1]!;
    const cur = matches[i]!;
    assert.ok(prev.score > cur.score || (prev.score === cur.score && prev.key <= cur.key));
  }
});

test('querySimilar returns nothing for unrelated text', () => {
  const envelope = querySimilar(dbPath, 'quantum chromodynamics lecture notes', 0.6);
  assert.equal((envelope.meta.matches as unknown[]).length, 0);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/index-query.test.ts`
Expected: FAIL — module not found

- [ ] **Step 3: Write `src/index/query.ts`**

```ts
import { tokenize } from '../corpus/tokenize.ts';
import { makeEnvelope, type Envelope } from '../envelope.ts';
import { openDb } from './schema.ts';
import { jaccard } from './similarity.ts';

type StringRow = {
  id: number;
  product: string;
  locale: string;
  file: string;
  key: string;
  text: string;
};

export function queryTerm(dbPath: string, term: string): Envelope {
  const tokens = tokenize(term);
  const db = openDb(dbPath);
  try {
    if (tokens.length === 0) {
      return makeEnvelope('index query', [], { term, occurrences: [] });
    }
    const placeholders = tokens.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT s.id, s.product, s.locale, s.file, s.key, s.text
         FROM strings s
         WHERE s.id IN (
           SELECT string_id FROM tokens WHERE token IN (${placeholders})
           GROUP BY string_id HAVING COUNT(DISTINCT token) = ?
         )
         ORDER BY s.locale, s.file, s.key`,
      )
      .all(...tokens, tokens.length) as StringRow[];
    return makeEnvelope('index query', [], {
      term: tokens.join(' '),
      count: rows.length,
      occurrences: rows.map((r) => ({
        product: r.product,
        locale: r.locale,
        file: r.file,
        key: r.key,
        text: r.text,
      })),
    });
  } finally {
    db.close();
  }
}

export function querySimilar(dbPath: string, text: string, threshold: number): Envelope {
  const needle = new Set(tokenize(text));
  const db = openDb(dbPath);
  try {
    const rows = db
      .prepare('SELECT id, product, locale, file, key, text FROM strings ORDER BY id')
      .all() as StringRow[];
    const matches = rows
      .map((row) => ({ row, score: jaccard(needle, new Set(tokenize(row.text))) }))
      .filter((m) => m.score >= threshold && m.row.text !== text)
      .sort((a, b) => b.score - a.score || a.row.key.localeCompare(b.row.key))
      .map((m) => ({
        product: m.row.product,
        locale: m.row.locale,
        file: m.row.file,
        key: m.row.key,
        text: m.row.text,
        score: Number(m.score.toFixed(4)),
      }));
    return makeEnvelope('index query', [], { threshold, count: matches.length, matches });
  } finally {
    db.close();
  }
}
```

- [ ] **Step 4: Wire the command into `src/cli.ts`**

Replace the stub branch for `index query` with:

```ts
    if (command === 'index query') {
      const dbPath = requireString(flags, 'db');
      if (typeof flags.similar === 'string') {
        const threshold = typeof flags.threshold === 'string' ? Number(flags.threshold) : 0.6;
        if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
          throw new InputError('--threshold must be a number in (0, 1]');
        }
        emit(querySimilar(dbPath, flags.similar, threshold));
        return 0;
      }
      emit(queryTerm(dbPath, requireString(flags, 'term')));
      return 0;
    }
```

Add at the top of the file: `import { queryTerm, querySimilar } from './index/query.ts';`

- [ ] **Step 5: Run test to verify it passes**

Run: `node --test tests/index-query.test.ts`
Expected: PASS, 5 tests

- [ ] **Step 6: Verify the CLI end to end**

Run: `node src/cli.ts index query --db /tmp/wos-fixture.db --similar "The payment gateway timed out." --threshold 0.5`
Expected: envelope listing `errors.timeout` and `errors.timeoutRetry`, exit 0

- [ ] **Step 7: Commit**

```bash
git add src/index/query.ts src/cli.ts tests/index-query.test.ts
git commit -m "feat(kernel): add wos index query with term lookup and reuse check"
```

---

### Task 8: `wos index report`

**Files:**
- Create: `src/index/report.ts`, `src/index/markdown.ts`
- Modify: `src/cli.ts` (replace the `index report` stub)
- Test: `tests/index-report.test.ts`, `tests/report-markdown.test.ts`

**Interfaces:**
- Consumes: `openDb`, `tokenize`, `clusterDocs`, `loadBindings`, `makeEnvelope`.
- Produces:

```ts
export type NearDuplicateCluster = {
  locale: string;
  variants: { key: string; file: string; text: string; occurrences: number }[];
  proposedCanonical: string;
};
export type ReportModel = {
  product: string;
  strings: number;
  nearDuplicates: NearDuplicateCluster[];
  missingLocale: { key: string; presentIn: string[]; missingIn: string[] }[];
  missingVariables: { key: string; variable: string; presentIn: string; missingIn: string }[];
  lengthOutliers: { key: string; locale: string; componentType: string; charLen: number; budget: number }[];
  lengthRatios: { key: string; ratio: number; base: string; other: string }[];
};
export function buildReport(dbPath: string, bindingsPath: string, threshold: number, dfCutoff: number): { envelope: Envelope; model: ReportModel };
export function renderMarkdown(model: ReportModel): string;
```

`proposedCanonical` is the variant with the highest occurrence count; ties break on the lexicographically smallest text so the output is deterministic. This is a *proposal for a human*, never an automatic decision.

- [ ] **Step 1: Write the failing tests**

Create `tests/index-report.test.ts`:

```ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIndex } from '../src/index/build.ts';
import { buildReport } from '../src/index/report.ts';

const BINDINGS = 'tests/fixtures/corpus/writing/bindings.jsonc';
let dbPath = '';

before(() => {
  dbPath = join(mkdtempSync(join(tmpdir(), 'wos-')), 'corpus.db');
  buildIndex({ bindingsPath: BINDINGS, dbPath });
});

after(() => rmSync(dbPath, { force: true }));

test('finds the near-duplicate timeout pair in both locales', () => {
  const { model } = buildReport(dbPath, BINDINGS, 0.6, 1);
  const keysPerCluster = model.nearDuplicates.map((c) => c.variants.map((v) => v.key).sort());
  assert.ok(
    keysPerCluster.some((keys) => keys.join(',') === 'errors.timeout,errors.timeoutRetry'),
  );
});

test('reports onboarding.skip as missing from vi', () => {
  const { model } = buildReport(dbPath, BINDINGS, 0.6, 1);
  const entry = model.missingLocale.find((m) => m.key === 'onboarding.skip');
  assert.ok(entry);
  assert.deepEqual(entry.missingIn, ['vi']);
});

test('reports the {count} placeholder missing from vi', () => {
  const { model } = buildReport(dbPath, BINDINGS, 0.6, 1);
  const entry = model.missingVariables.find((m) => m.key === 'cart.count');
  assert.ok(entry);
  assert.equal(entry.variable, '{count}');
  assert.equal(entry.missingIn, 'vi');
});

test('flags the over-budget checkout button in both locales', () => {
  const { model } = buildReport(dbPath, BINDINGS, 0.6, 1);
  const outliers = model.lengthOutliers.filter((o) => o.key === 'cart.cta.checkout');
  assert.equal(outliers.length, 2);
  assert.ok(outliers.every((o) => o.charLen > o.budget));
});

test('the envelope carries one finding per reported item', () => {
  const { envelope, model } = buildReport(dbPath, BINDINGS, 0.6, 1);
  const expected =
    model.nearDuplicates.length +
    model.missingLocale.length +
    model.missingVariables.length +
    model.lengthOutliers.length;
  assert.equal(envelope.findings.length, expected);
  assert.equal(envelope.verdict, 'FINDINGS');
});

test('two runs over the same database produce identical output', () => {
  const a = buildReport(dbPath, BINDINGS, 0.6, 1);
  const b = buildReport(dbPath, BINDINGS, 0.6, 1);
  assert.equal(JSON.stringify(a.model), JSON.stringify(b.model));
});
```

Create `tests/report-markdown.test.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../src/index/markdown.ts';

const MODEL = {
  product: 'p',
  strings: 2,
  nearDuplicates: [
    {
      locale: 'en',
      variants: [
        { key: 'a', file: 'f.json', text: 'Sign out', occurrences: 3 },
        { key: 'b', file: 'f.json', text: 'Log out', occurrences: 1 },
      ],
      proposedCanonical: 'Sign out',
    },
  ],
  missingLocale: [{ key: 'x', presentIn: ['en'], missingIn: ['vi'] }],
  missingVariables: [{ key: 'y', variable: '{n}', presentIn: 'en', missingIn: 'vi' }],
  lengthOutliers: [
    { key: 'z', locale: 'en', componentType: 'button', charLen: 40, budget: 25 },
  ],
  lengthRatios: [{ key: 'w', ratio: 1.8, base: 'en', other: 'vi' }],
};

test('markdown contains a section per report dimension', () => {
  const md = renderMarkdown(MODEL);
  for (const heading of ['## ', 'Sign out', 'Log out', '| ']) {
    assert.ok(md.includes(heading), `missing ${heading}`);
  }
});

test('markdown marks the proposed canonical variant', () => {
  const md = renderMarkdown(MODEL);
  const canonicalLine = md.split('\n').find((l) => l.includes('Sign out') && l.includes('3'));
  assert.ok(canonicalLine?.includes('**'));
});

test('markdown is stable across calls', () => {
  assert.equal(renderMarkdown(MODEL), renderMarkdown(MODEL));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/index-report.test.ts tests/report-markdown.test.ts`
Expected: FAIL — modules not found

- [ ] **Step 3: Write `src/index/report.ts`**

Clustering runs per locale — an EN string and a VI string share almost no tokens, so mixing locales only adds noise.

```ts
import { loadBindings } from '../config/bindings.ts';
import { tokenize } from '../corpus/tokenize.ts';
import { makeEnvelope, type Envelope, type Finding } from '../envelope.ts';
import { openDb } from './schema.ts';
import { clusterDocs } from './similarity.ts';

const PLACEHOLDER = /\{[a-zA-Z0-9_]+\}/g;

type Row = {
  id: number;
  locale: string;
  file: string;
  key: string;
  text: string;
  char_len: number;
  component_type: string | null;
};

export type NearDuplicateCluster = {
  locale: string;
  variants: { key: string; file: string; text: string; occurrences: number }[];
  proposedCanonical: string;
};

export type ReportModel = {
  product: string;
  strings: number;
  nearDuplicates: NearDuplicateCluster[];
  missingLocale: { key: string; presentIn: string[]; missingIn: string[] }[];
  missingVariables: { key: string; variable: string; presentIn: string; missingIn: string }[];
  lengthOutliers: {
    key: string;
    locale: string;
    componentType: string;
    charLen: number;
    budget: number;
  }[];
  lengthRatios: { key: string; ratio: number; base: string; other: string }[];
};

export function buildReport(
  dbPath: string,
  bindingsPath: string,
  threshold: number,
  dfCutoff: number,
): { envelope: Envelope; model: ReportModel } {
  const bindings = loadBindings(bindingsPath);
  const db = openDb(dbPath);
  let rows: Row[];
  let product: string;
  try {
    rows = db
      .prepare(
        'SELECT id, locale, file, key, text, char_len, component_type FROM strings ORDER BY id',
      )
      .all() as Row[];
    const meta = db.prepare('SELECT v FROM meta WHERE k = ?').get('product') as
      | { v: string }
      | undefined;
    product = meta?.v ?? bindings.product;
  } finally {
    db.close();
  }

  const byId = new Map(rows.map((r) => [r.id, r]));
  const textCounts = new Map<string, number>();
  for (const row of rows) {
    const composite = `${row.locale}\u0000${row.text}`;
    textCounts.set(composite, (textCounts.get(composite) ?? 0) + 1);
  }

  const nearDuplicates: NearDuplicateCluster[] = [];
  for (const locale of bindings.locales) {
    const docs = rows
      .filter((r) => r.locale === locale)
      .map((r) => ({ id: r.id, tokens: tokenize(r.text) }));
    for (const cluster of clusterDocs(docs, threshold, dfCutoff)) {
      const variants = cluster
        .map((id) => byId.get(id)!)
        .map((r) => ({
          key: r.key,
          file: r.file,
          text: r.text,
          occurrences: textCounts.get(`${r.locale}\u0000${r.text}`) ?? 1,
        }))
        .sort((a, b) => b.occurrences - a.occurrences || a.text.localeCompare(b.text));
      if (new Set(variants.map((v) => v.text)).size < 2) continue;
      nearDuplicates.push({ locale, variants, proposedCanonical: variants[0]!.text });
    }
  }

  const keyLocales = new Map<string, Set<string>>();
  for (const row of rows) {
    const set = keyLocales.get(row.key);
    if (set === undefined) keyLocales.set(row.key, new Set([row.locale]));
    else set.add(row.locale);
  }
  const missingLocale = [...keyLocales.entries()]
    .map(([key, present]) => ({
      key,
      presentIn: [...present].sort(),
      missingIn: bindings.locales.filter((l) => !present.has(l)),
    }))
    .filter((entry) => entry.missingIn.length > 0)
    .sort((a, b) => a.key.localeCompare(b.key));

  const byKeyLocale = new Map<string, Row>();
  for (const row of rows) byKeyLocale.set(`${row.key}\u0000${row.locale}`, row);
  const missingVariables: ReportModel['missingVariables'] = [];
  for (const key of [...keyLocales.keys()].sort()) {
    for (const base of bindings.locales) {
      const baseRow = byKeyLocale.get(`${key}\u0000${base}`);
      if (baseRow === undefined) continue;
      const baseVars = new Set(baseRow.text.match(PLACEHOLDER) ?? []);
      for (const other of bindings.locales) {
        if (other === base) continue;
        const otherRow = byKeyLocale.get(`${key}\u0000${other}`);
        if (otherRow === undefined) continue;
        const otherVars = new Set(otherRow.text.match(PLACEHOLDER) ?? []);
        for (const variable of [...baseVars].sort()) {
          if (!otherVars.has(variable)) {
            missingVariables.push({ key, variable, presentIn: base, missingIn: other });
          }
        }
      }
    }
  }

  const lengthOutliers = rows
    .filter((r) => r.component_type !== null && bindings.budgets[r.component_type] !== undefined)
    .filter((r) => r.char_len > bindings.budgets[r.component_type!]!)
    .map((r) => ({
      key: r.key,
      locale: r.locale,
      componentType: r.component_type!,
      charLen: r.char_len,
      budget: bindings.budgets[r.component_type!]!,
    }))
    .sort((a, b) => a.key.localeCompare(b.key) || a.locale.localeCompare(b.locale));

  const base = bindings.locales[0]!;
  const lengthRatios: ReportModel['lengthRatios'] = [];
  for (const key of [...keyLocales.keys()].sort()) {
    const baseRow = byKeyLocale.get(`${key}\u0000${base}`);
    if (baseRow === undefined || baseRow.char_len === 0) continue;
    for (const other of bindings.locales) {
      if (other === base) continue;
      const otherRow = byKeyLocale.get(`${key}\u0000${other}`);
      if (otherRow === undefined) continue;
      lengthRatios.push({
        key,
        ratio: Number((otherRow.char_len / baseRow.char_len).toFixed(3)),
        base,
        other,
      });
    }
  }

  const model: ReportModel = {
    product,
    strings: rows.length,
    nearDuplicates,
    missingLocale,
    missingVariables,
    lengthOutliers,
    lengthRatios,
  };

  const findings: Finding[] = [
    ...nearDuplicates.map((c) => ({
      rule: 'corpus/near-duplicate',
      severity: 'warn' as const,
      message: c.proposedCanonical,
      locale: c.locale,
      data: { variants: c.variants.map((v) => v.key) },
    })),
    ...missingLocale.map((m) => ({
      rule: 'corpus/missing-locale',
      severity: 'warn' as const,
      message: m.key,
      key: m.key,
      data: { missingIn: m.missingIn },
    })),
    ...missingVariables.map((m) => ({
      rule: 'corpus/missing-variable',
      severity: 'warn' as const,
      message: m.variable,
      key: m.key,
      locale: m.missingIn,
    })),
    ...lengthOutliers.map((o) => ({
      rule: 'corpus/over-budget',
      severity: 'warn' as const,
      message: `${o.charLen}/${o.budget}`,
      key: o.key,
      locale: o.locale,
      data: { componentType: o.componentType },
    })),
  ];

  return {
    envelope: makeEnvelope('index report', findings, {
      product,
      strings: rows.length,
      threshold,
      dfCutoff,
    }),
    model,
  };
}
```

- [ ] **Step 4: Write `src/index/markdown.ts`**

This is the artefact a PO/UX ratifies, so it leads with the decisions they must make.

```ts
import type { ReportModel } from './report.ts';

function escapeCell(value: string): string {
  return value.split('|').join('\\|').split('\n').join(' ');
}

export function renderMarkdown(model: ReportModel): string {
  const lines: string[] = [];
  lines.push(`# Corpus report — ${model.product}`);
  lines.push('');
  lines.push(`Strings indexed: ${model.strings}`);
  lines.push('');

  lines.push('## Term variants to ratify');
  lines.push('');
  if (model.nearDuplicates.length === 0) {
    lines.push('None found.');
  } else {
    lines.push('| Locale | Variant | Key | Uses |');
    lines.push('| --- | --- | --- | --- |');
    for (const cluster of model.nearDuplicates) {
      for (const variant of cluster.variants) {
        const text =
          variant.text === cluster.proposedCanonical
            ? `**${escapeCell(variant.text)}**`
            : escapeCell(variant.text);
        lines.push(`| ${cluster.locale} | ${text} | ${escapeCell(variant.key)} | ${variant.occurrences} |`);
      }
    }
    lines.push('');
    lines.push('Bold marks the most-used variant, proposed as canonical. Confirm or override.');
  }
  lines.push('');

  lines.push('## Keys missing a locale');
  lines.push('');
  if (model.missingLocale.length === 0) {
    lines.push('None found.');
  } else {
    lines.push('| Key | Present | Missing |');
    lines.push('| --- | --- | --- |');
    for (const entry of model.missingLocale) {
      lines.push(`| ${escapeCell(entry.key)} | ${entry.presentIn.join(', ')} | ${entry.missingIn.join(', ')} |`);
    }
  }
  lines.push('');

  lines.push('## Placeholders missing a locale');
  lines.push('');
  if (model.missingVariables.length === 0) {
    lines.push('None found.');
  } else {
    lines.push('| Key | Placeholder | Present | Missing |');
    lines.push('| --- | --- | --- | --- |');
    for (const entry of model.missingVariables) {
      lines.push(`| ${escapeCell(entry.key)} | ${escapeCell(entry.variable)} | ${entry.presentIn} | ${entry.missingIn} |`);
    }
  }
  lines.push('');

  lines.push('## Over budget');
  lines.push('');
  if (model.lengthOutliers.length === 0) {
    lines.push('None found.');
  } else {
    lines.push('| Key | Locale | Component | Chars | Budget |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const entry of model.lengthOutliers) {
      lines.push(`| ${escapeCell(entry.key)} | ${entry.locale} | ${entry.componentType} | ${entry.charLen} | ${entry.budget} |`);
    }
  }
  lines.push('');

  lines.push('## Length ratio distribution');
  lines.push('');
  const ratios = model.lengthRatios.map((r) => r.ratio).sort((a, b) => a - b);
  if (ratios.length === 0) {
    lines.push('No comparable pairs.');
  } else {
    const at = (q: number): number => ratios[Math.min(ratios.length - 1, Math.floor(ratios.length * q))]!;
    lines.push('| Percentile | Ratio |');
    lines.push('| --- | --- |');
    lines.push(`| p50 | ${at(0.5)} |`);
    lines.push(`| p90 | ${at(0.9)} |`);
    lines.push(`| p99 | ${at(0.99)} |`);
    lines.push('');
    lines.push('Use p90 as the starting threshold for i18n/expansion-ratio in Phase B.');
  }
  lines.push('');
  return lines.join('\n');
}
```

- [ ] **Step 5: Wire the command into `src/cli.ts`**

Replace the stub branch for `index report` with:

```ts
    if (command === 'index report') {
      const threshold = typeof flags.threshold === 'string' ? Number(flags.threshold) : 0.6;
      const dfCutoff = typeof flags['df-cutoff'] === 'string' ? Number(flags['df-cutoff']) : 0.2;
      if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
        throw new InputError('--threshold must be a number in (0, 1]');
      }
      if (!Number.isFinite(dfCutoff) || dfCutoff <= 0 || dfCutoff > 1) {
        throw new InputError('--df-cutoff must be a number in (0, 1]');
      }
      const { envelope, model } = buildReport(
        requireString(flags, 'db'),
        requireString(flags, 'bindings'),
        threshold,
        dfCutoff,
      );
      if (flags.format === 'md') {
        process.stdout.write(renderMarkdown(model));
        return 0;
      }
      emit(envelope);
      return 0;
    }
```

Add at the top of the file:

```ts
import { buildReport } from './index/report.ts';
import { renderMarkdown } from './index/markdown.ts';
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `node --test tests/index-report.test.ts tests/report-markdown.test.ts`
Expected: PASS, 9 tests

- [ ] **Step 7: Verify the human-facing output end to end**

Run: `node src/cli.ts index report --db /tmp/wos-fixture.db --bindings tests/fixtures/corpus/writing/bindings.jsonc --format md`
Expected: markdown with a bolded canonical in the term-variants table, `onboarding.skip` under missing locale, `cart.count` under missing placeholders, `cart.cta.checkout` under over budget

- [ ] **Step 8: Commit**

```bash
git add src/index/report.ts src/index/markdown.ts src/cli.ts tests/index-report.test.ts tests/report-markdown.test.ts
git commit -m "feat(kernel): add wos index report with ratifiable markdown output"
```

---

### Task 9: Domain-agnostic gate

**Files:**
- Create: `tests/domain-leak.rules.json`, `tests/domain-leak.test.ts`
- Modify: `Makefile` (no change needed if `make test` already runs the whole suite — verify)

**Interfaces:**
- Consumes: nothing (reads `src/` from disk).
- Produces: nothing importable. This task's deliverable is the gate itself.

This replaces the spec-v1 gate `src/ must not import knowledge/`, which is a dead gate because `knowledge/` holds data, not modules. The real failure mode is domain vocabulary hardcoded into kernel source.

- [ ] **Step 1: Write the rules file**

Create `tests/domain-leak.rules.json`:

```json
{
  "bannedSubstrings": ["click here", "oops", "please wait"],
  "allowedNonAscii": []
}
```

- [ ] **Step 2: Write the failing test**

Create `tests/domain-leak.test.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

type Rules = { bannedSubstrings: string[]; allowedNonAscii: string[] };

const rules = JSON.parse(readFileSync('tests/domain-leak.rules.json', 'utf8')) as Rules;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out.sort();
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function stringLiterals(source: string): string[] {
  const matches = stripComments(source).match(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g) ?? [];
  return matches.map((m) => m.slice(1, -1));
}

test('no source file contains a non-ASCII string literal', () => {
  const offenders: string[] = [];
  for (const file of sourceFiles('src')) {
    for (const literal of stringLiterals(readFileSync(file, 'utf8'))) {
      if (rules.allowedNonAscii.includes(literal)) continue;
      if (/[^\x00-\x7F]/.test(literal)) offenders.push(`${file}: ${literal}`);
    }
  }
  assert.deepEqual(offenders, [], `domain vocabulary leaked into src/:\n${offenders.join('\n')}`);
});

test('no source file contains a banned domain phrase', () => {
  const offenders: string[] = [];
  for (const file of sourceFiles('src')) {
    const lowered = readFileSync(file, 'utf8').toLowerCase();
    for (const banned of rules.bannedSubstrings) {
      if (lowered.includes(banned)) offenders.push(`${file}: ${banned}`);
    }
  }
  assert.deepEqual(offenders, [], `banned phrase in src/:\n${offenders.join('\n')}`);
});

test('the gate actually detects a planted violation', () => {
  const planted = 'const message = "Đăng xuất";';
  const literals = stringLiterals(planted);
  assert.ok(literals.some((l) => /[^\x00-\x7F]/.test(l)));
});

test('the gate ignores non-ASCII inside comments', () => {
  const commented = '// Đăng xuất là canonical term\nconst a = "ok";';
  const literals = stringLiterals(commented);
  assert.deepEqual(literals, ['ok']);
});
```

The third and fourth tests are the negative fixtures required by principle 3 of the spec — they prove the gate can fail and that it does not fail on legitimate Vietnamese comments.

- [ ] **Step 3: Run tests**

Run: `node --test tests/domain-leak.test.ts`
Expected: PASS, 4 tests. If tests 1 or 2 fail, an earlier task leaked domain vocabulary into `src/` — move it to a fixture or config and re-run.

Watch for one specific trap: `src/corpus/tokenize.ts` contains the regex `/\p{L}[\p{L}\p{M}\p{N}]*|\p{N}+/gu` written as a regex literal, not a string literal, so it is not scanned. Do not rewrite it as `new RegExp('...')` — that would put Unicode property escapes in a string literal and needlessly complicate the gate.

- [ ] **Step 4: Run the whole suite**

Run: `make lint && make test`
Expected: both exit 0; total test count ≥ 63, 0 failing. The floor is the sum of the per-task counts in this plan; review passes legitimately add tests above it, so treat a higher number as healthy and only a *lower* number or any failure as a problem.

- [ ] **Step 5: Commit**

```bash
git add tests/domain-leak.rules.json tests/domain-leak.test.ts
git commit -m "test(kernel): enforce domain-agnostic kernel with literal-scanning gate"
```

---

## Phase A Definition of Done

All of the following must hold before Phase A is called complete:

- [ ] `make lint && make test` exits 0 with ≥ 63 passing and 0 failing tests (63 is a floor, not a target — review passes add tests above it)
- [ ] `package.json` `dependencies` is `{}`
- [ ] `tests/domain-leak.test.ts` passes and its planted-violation test proves the gate can fail
- [ ] `wos index build`, `wos index query --term`, `wos index query --similar`, `wos index report --format json`, `wos index report --format md` all run end to end against the fixture corpus
- [ ] Every command prints exactly one JSON object on stdout (except `report --format md`), exit 0 on success and 2 on invalid input, never 1
- [ ] Running `index report` twice over the same database produces byte-identical output
- [ ] The markdown report contains a proposed canonical per term cluster and a p50/p90/p99 length-ratio table

**Not in this plan, deferred by design:**

- **Calque candidate list.** The spec's Phase A DoD asks the report to propose calque candidates for `style/vi/no-word-by-word`. Detecting a calque requires bilingual alignment across the EN/VI pair plus a sense of natural Vietnamese phrasing — neither can be designed against a twelve-string fixture, and a heuristic invented without real data is exactly the speculation this phase ordering exists to avoid. Build it as a follow-up once `index report` has run on the real pilot corpus and there is something to calibrate against. The p50/p90/p99 length-ratio table is the part of that DoD line this plan does deliver.
- Running against a real product repo — needs the pilot repo path.
- Glossary compilation, any lint rule, any gate that can fail a build, the plugin, and everything from spec Phase B onward.
