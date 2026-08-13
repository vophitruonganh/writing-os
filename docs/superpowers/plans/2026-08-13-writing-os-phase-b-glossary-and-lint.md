# writing-os Phase B — Glossary and Lint Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the read-only kernel from Phase A into a gate. Compile a layered glossary with per-field provenance, run a rule engine over an i18n corpus, and fail CI on `error`-severity findings — first on the **new** product, where the corpus is clean and no baseline is needed.

**Architecture:** A glossary compiler resolves an ordered list of JSONC layers into one flat term table, recording which layer supplied each field and hashing the result so a contract can pin it. A rule engine loads every rule from a static registry, hands each one the whole corpus plus the compiled glossary, and merges their findings into the same JSON envelope Phase A already emits. Severity comes from config, never from the rule's own opinion at call time. A baseline file lets a dirty corpus adopt the gate incrementally — built now, used in Phase E.

**Tech Stack:** Unchanged from Phase A. TypeScript 5.7+ strict, Node 24, `node:test`, `node:crypto` for hashing, `tsc` for builds, zero runtime dependencies.

## Read first

- [`writing-os-build-spec.md`](../../../writing-os-build-spec.md) — sections 2 (invariants), 4.1–4.7, 7 (project store), 9 (roadmap, Phase B)
- [`CLAUDE.md`](../../../CLAUDE.md) — the invariants a test will enforce
- The Phase A plan in this directory, for the established file and test conventions

## Global Constraints

Everything in the Phase A plan's Global Constraints still applies, unchanged. Restating only what bites hardest here:

- **Zero runtime dependencies.** `node:crypto` is built in and allowed.
- **No natural-language string literals in `src/`.** This phase is where that gate earns its keep: every banned phrase, every placeholder marker, every canonical term lives in a data pack or the project store, never in a rule's source. `tests/domain-leak.test.ts` will catch a slip.
- **Deterministic output.** Findings sort by `(file, key, locale, rule)`. Glossary terms sort by `id`. A hash computed twice over the same layers must be identical.
- **Rules never decide their own severity at call time.** A rule declares `defaultSeverity`; the engine resolves the effective severity from config. This is what makes "new rules enter at `warn`" (spec invariant 8) enforceable rather than aspirational.
- **Every rule ships a positive and a negative fixture in the same commit.**

## Design decisions locked here

**Exit code refinement.** Spec §4.1 says `1` = fail with findings. With severities that is too blunt: a `warn` must not fail CI. Refine to — **exit `1` if and only if at least one finding with effective severity `error` survives the baseline.** Warnings are printed and exit `0`. Update spec §4.1 when this lands.

**Glossary merge is per-field replace, not union.** If a later layer supplies `forbidden.vi`, it replaces that list. Union would make it impossible for a product to un-forbid a term its domain pack forbade, and "you cannot override upstream" is how a shared glossary becomes something teams route around.

**Severity `off` is a valid setting.** Without it, the only way to silence a mis-calibrated rule is to delete it, and people will instead stop running the gate.

**Rules receive the whole corpus, not one string at a time.** `i18n/missing-locale` is inherently cross-record. One uniform signature (`check(ctx) => Finding[]`) beats two kinds of rule.

**Which rules ship now.** Only rules that need no calibration against a real corpus. Deferred, with reason, at the end of this plan.

## File Structure

```
src/glossary/types.ts            CompiledGlossary, GlossaryTerm, layer types
src/glossary/compile.ts          layer merge, provenance, hashing
src/lint/types.ts                Rule, RuleContext, LintTarget, Severity resolution
src/lint/registry.ts             the static rule list (sorted by id)
src/lint/run.ts                  runLint: targets + glossary -> envelope
src/lint/baseline.ts             read, apply, and write a baseline
src/lint/rules/i18n.ts           missing-locale, missing-variable, concatenation-trap
src/lint/rules/length.ts         over-budget
src/lint/rules/content.ts        placeholder, banned-phrase
src/lint/rules/term.ts           forbidden-synonym, canonical-casing
src/lint/rules/style-en.ts       sentence-case-button, punctuation-button
knowledge/factory/glossary.jsonc  factory-default terms (data, not source)
knowledge/factory/content.jsonc   placeholder markers and banned phrases per locale
ci/gitlab-wos-lint.yml           CI template product repos include
tests/fixtures/newproduct/        clean corpus for the new product (gate at error)
tests/fixtures/dirty/             deliberately non-compliant corpus for negative cases
```

**Dependency order:** 1 → 2 → (3, 4, 5, 6 in any order) → 7 → 8.

---

### Task 1: Glossary compile with layers, provenance, and hash

**Files:**
- Create: `src/glossary/types.ts`, `src/glossary/compile.ts`
- Create: `knowledge/factory/glossary.jsonc`
- Create: `tests/fixtures/newproduct/writing/glossary.jsonc`, `tests/fixtures/newproduct/writing/bindings.jsonc`
- Modify: `src/config/bindings.ts` (add the `glossary` section), `src/cli.ts` (add `glossary compile`)
- Test: `tests/glossary-compile.test.ts`, plus new cases in `tests/bindings.test.ts`

**Interfaces:**

```ts
export type LocaleMap = Record<string, string>;
export type LocaleListMap = Record<string, string[]>;

export type GlossaryLayerTerm = {
  id: string;
  canonical?: LocaleMap;
  forbidden?: LocaleListMap;
  note?: string;
};

export type GlossaryTerm = {
  id: string;
  canonical: LocaleMap;
  forbidden: LocaleListMap;
  note: string;
  provenance: Record<string, string>;   // "canonical.vi" -> layer path
};

export type CompiledGlossary = {
  terms: GlossaryTerm[];                // sorted by id
  layers: string[];                     // in application order
  hash: string;                         // "sha256:..." over terms without provenance
};

export function compileGlossary(bindings: Bindings): CompiledGlossary;
export function glossaryHash(terms: GlossaryTerm[]): string;
```

`bindings.glossary.layers` is an ordered array of paths relative to `bindings.root`. Earlier entries are more general; later entries win. A missing layer file is an `InputError`, not a silent skip — a typo'd path must not look like an empty layer.

- [ ] **Step 1: Write the failing tests**

Create `tests/glossary-compile.test.ts` covering exactly these behaviours:

1. A single layer compiles to its own terms, sorted by `id` regardless of file order.
2. A later layer overrides `canonical.vi` while leaving `canonical.en` from the earlier layer intact, and `provenance['canonical.vi']` names the later layer while `provenance['canonical.en']` names the earlier one.
3. A later layer's `forbidden.vi` **replaces** the earlier list rather than unioning it — assert the earlier entries are gone.
4. A term present only in a later layer is added, not dropped.
5. `hash` is identical across two compiles of the same layers.
6. `hash` changes when any `canonical` or `forbidden` value changes, and does **not** change when only `note` changes. (Pin the semantic content, not the prose.)
7. A layer path that does not exist raises `InputError` naming the path.
8. A layer whose JSON is malformed raises `InputError` naming the file.
9. A term with an empty `id` raises `InputError`.
10. Two terms with the same `id` **within one layer** raise `InputError` — silent last-wins inside a file hides typos.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/glossary-compile.test.ts`
Expected: FAIL — module not found

- [ ] **Step 3: Extend `Bindings`**

Add to the `Bindings` type and `loadBindings` validation:

```ts
glossary: { layers: string[] };
```

Validate: `glossary` may be absent (default `{ layers: [] }`), but if present, `layers` must be an array of non-empty strings. Add a `bindings.test.ts` case for a `glossary.layers` containing a non-string.

- [ ] **Step 4: Write `src/glossary/types.ts` and `src/glossary/compile.ts`**

The merge, written out because the provenance bookkeeping is where this goes wrong:

```ts
function mergeTerm(base: GlossaryTerm | undefined, incoming: GlossaryLayerTerm, layer: string): GlossaryTerm {
  const merged: GlossaryTerm = base ?? {
    id: incoming.id,
    canonical: {},
    forbidden: {},
    note: '',
    provenance: {},
  };
  for (const locale of Object.keys(incoming.canonical ?? {}).sort()) {
    merged.canonical[locale] = incoming.canonical![locale]!;
    merged.provenance[`canonical.${locale}`] = layer;
  }
  for (const locale of Object.keys(incoming.forbidden ?? {}).sort()) {
    merged.forbidden[locale] = [...incoming.forbidden![locale]!].sort();
    merged.provenance[`forbidden.${locale}`] = layer;
  }
  if (incoming.note !== undefined) {
    merged.note = incoming.note;
    merged.provenance.note = layer;
  }
  return merged;
}
```

Hash over semantic content only — `note` and `provenance` excluded so that editing a comment does not invalidate every pinned contract:

```ts
export function glossaryHash(terms: GlossaryTerm[]): string {
  const semantic = terms.map((t) => ({
    id: t.id,
    canonical: sortedEntries(t.canonical),
    forbidden: sortedEntries(t.forbidden),
  }));
  return 'sha256:' + createHash('sha256').update(JSON.stringify(semantic)).digest('hex');
}
```

`sortedEntries` must emit `[key, value]` pairs sorted by key so object insertion order cannot leak into the hash.

- [ ] **Step 5: Write the factory glossary and the new-product fixture**

`knowledge/factory/glossary.jsonc` holds a handful of genuinely universal UI terms with EN and VI canonicals. Keep it small — this file is a starting point teams override, not a dictionary.

`tests/fixtures/newproduct/writing/glossary.jsonc` overrides at least one factory term's `canonical.vi` and adds one product-specific term, so tests 2 and 4 have something real to assert against.

- [ ] **Step 6: Wire `wos glossary compile` into the CLI**

`wos glossary compile --bindings <path> [--out <path>]`. Without `--out`, emit the envelope with the compiled glossary in `meta`. With `--out`, write the compiled JSON to that path and put only the hash and term count in `meta`. Exit `0`; invalid input exits `2`.

- [ ] **Step 7: Run tests, lint, and the full suite**

Run: `node --test tests/glossary-compile.test.ts && make lint && make test`
Expected: all green, suite count up by at least 11

- [ ] **Step 8: Commit**

```bash
git add src/glossary src/config/bindings.ts src/cli.ts knowledge tests/glossary-compile.test.ts tests/bindings.test.ts tests/fixtures/newproduct
git commit -m "feat(kernel): compile layered glossary with per-field provenance and a stable hash"
```

---

### Task 2: Lint engine core

**Files:**
- Create: `src/lint/types.ts`, `src/lint/registry.ts`, `src/lint/run.ts`
- Modify: `src/config/bindings.ts` (add the `lint.severity` section), `src/cli.ts` (add `lint`)
- Test: `tests/lint-engine.test.ts`

**Interfaces:**

```ts
export type Severity = 'error' | 'warn' | 'off';

export type LintTarget = {
  product: string;
  locale: string;
  file: string;
  key: string;
  text: string;
  componentType: string | null;
};

export type RuleContext = {
  bindings: Bindings;
  glossary: CompiledGlossary;
  targets: LintTarget[];
  content: ContentPack;                 // placeholder markers, banned phrases
};

export type Rule = {
  id: string;
  defaultSeverity: Severity;
  check: (ctx: RuleContext) => Omit<Finding, 'severity'>[];
};

export function resolveSeverity(bindings: Bindings, rule: Rule): Severity;
export function runLint(options: {
  bindingsPath: string;
  baselinePath?: string;
}): { envelope: Envelope; errorCount: number; warnCount: number };
```

A rule returns findings **without** severity. The engine stamps it. That is the mechanical guarantee behind spec invariant 8 — a rule physically cannot promote itself to `error`.

- [ ] **Step 1: Write the failing tests**

Create `tests/lint-engine.test.ts`. Use a private test-only rule registry injected into `runLint` (add an optional `rules` option) so engine behaviour is tested independently of the real rule set:

1. A rule whose `check` returns nothing produces an `OK` envelope and exit-relevant `errorCount` of 0.
2. A rule's `defaultSeverity` is applied when config says nothing.
3. `bindings.lint.severity` overrides `defaultSeverity` — a rule defaulting to `error` set to `warn` yields a `warn` finding and `errorCount` 0.
4. Severity `off` removes the rule's findings entirely, and the rule's `check` is still allowed to run (assert it does not appear in output, not that it is not invoked).
5. Findings sort by `(file, key, locale, rule)` regardless of the order rules return them or the order rules appear in the registry.
6. Two runs over the same corpus produce identical envelopes.
7. An unknown rule id in `bindings.lint.severity` raises `InputError` — a typo in config must not silently leave a rule at its default.
8. `errorCount` counts only `error` findings; `warnCount` only `warn`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/lint-engine.test.ts`
Expected: FAIL — module not found

- [ ] **Step 3: Extend `Bindings` with `lint.severity`**

`lint.severity` is `Record<string, Severity>`, optional, defaulting to `{}`. Validate values against the three allowed strings and reject unknown rule ids against the registry — the registry must therefore be importable from the validation path without a cycle. Keep `registry.ts` free of imports from `run.ts`.

- [ ] **Step 4: Write the engine**

`runLint` loads bindings, compiles the glossary, reads the corpus through Phase A's `readCorpus`, resolves `componentType` per target using the existing `resolveComponentType`, runs every rule, stamps severities, drops `off`, applies the baseline if one is given, sorts, and returns the envelope.

Envelope `meta` carries: `product`, `strings`, `rules` (count run), `errorCount`, `warnCount`, `glossaryHash`, and `baseline` (path or null).

- [ ] **Step 5: Wire `wos lint` into the CLI**

`wos lint --bindings <path> [--baseline <path>]`.

**Exit code:** `errorCount > 0` → `1`. Otherwise `0`. Invalid input → `2`. This is the first command in the kernel that can return `1`; add a comment saying so, because it is the line where `wos` stops being a reporting tool and becomes a gate.

- [ ] **Step 6: Run tests, lint, and the full suite**

Run: `node --test tests/lint-engine.test.ts && make lint && make test`
Expected: all green

- [ ] **Step 7: Commit**

```bash
git add src/lint src/config/bindings.ts src/cli.ts tests/lint-engine.test.ts
git commit -m "feat(kernel): add lint engine with config-resolved severities and a gating exit code"
```

---

### Task 3: i18n structural rules

**Files:**
- Create: `src/lint/rules/i18n.ts`
- Modify: `src/lint/registry.ts`
- Create: `tests/fixtures/dirty/` corpus and bindings
- Test: `tests/rules-i18n.test.ts`

**Rules:**

| id | Default | Fires when |
|---|---|---|
| `i18n/missing-locale` | `error` | A key exists in one configured locale but not another |
| `i18n/missing-variable` | `error` | A `{placeholder}` present in one locale's text is absent from another locale's text for the same key |
| `i18n/concatenation-trap` | `warn` | Text has leading or trailing whitespace, or ends with `,` `:` `;` `-` `+` |

`concatenation-trap` is deliberately mechanical rather than clever. A string ending mid-clause is how runtime concatenation gets built, and mechanical beats a heuristic that argues with writers.

- [ ] **Step 1: Write the failing tests**

Create `tests/rules-i18n.test.ts`. Each rule gets both fixtures:

- `missing-locale`: **negative** — the dirty corpus has an EN-only key, assert one finding naming that key and the missing locale. **Positive** — the new-product corpus is complete, assert zero findings.
- `missing-variable`: **negative** — `{count}` in EN, absent in VI, assert one finding carrying the variable name. **Positive** — a key with `{count}` in both, assert zero. Add a third case: the same placeholder appearing **twice** in one locale and once in the other must **not** fire — this rule is about presence, not arity, and a false positive here would be constant.
- `concatenation-trap`: **negative** — one string with a trailing space, one ending in `:`. **Positive** — a normal sentence ending in `.` and one ending in `?`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/rules-i18n.test.ts`
Expected: FAIL

- [ ] **Step 3: Write the rules and register them**

Reuse the `PLACEHOLDER` regex already in `src/index/report.ts` by moving it to a shared module rather than copying it — two divergent placeholder definitions is exactly the "nhiều authority cho cùng một giá trị" failure the working principles call the most dangerous root-cause class. Put it in `src/corpus/placeholder.ts` and update `report.ts` to import it.

- [ ] **Step 4: Run tests, lint, and the full suite; commit**

```bash
git commit -m "feat(kernel): add i18n parity and concatenation lint rules"
```

---

### Task 4: Length and content rules

**Files:**
- Create: `src/lint/rules/length.ts`, `src/lint/rules/content.ts`, `knowledge/factory/content.jsonc`
- Modify: `src/lint/registry.ts`, `src/config/bindings.ts` (content pack path)
- Test: `tests/rules-length.test.ts`, `tests/rules-content.test.ts`

**Rules:**

| id | Default | Fires when |
|---|---|---|
| `length/over-budget` | `error` | `[...text].length` exceeds `budgets[componentType]` |
| `content/placeholder` | `error` | Text matches a placeholder marker from the content pack |
| `content/banned-phrase` | `warn` | Text contains a banned phrase for its locale, from the content pack |

`content.jsonc` shape:

```jsonc
{
  "placeholderMarkers": ["lorem ipsum", "TODO", "TBD", "FIXME", "xxx", "[placeholder]"],
  "bannedPhrases": { "en": ["click here"], "vi": [] }
}
```

Every one of those strings lives in this data file. None may appear in `src/` — the domain-leak gate enforces it.

Matching is case-insensitive with word boundaries where the phrase is alphanumeric, so `xxx` does not fire inside `xxxlarge`. Bracketed markers like `[placeholder]` match literally.

Length counts code points on NFC-normalised text, matching the `char_len` invariant from spec §4.7. Do not reintroduce `.length`.

- [ ] **Step 1–4: Same TDD cycle**

Positive and negative fixtures per rule. For `length/over-budget`, include a Vietnamese string in NFD form in the dirty fixture whose NFC code-point count is under budget but whose UTF-16 length is over — this test is the regression guard for the Phase A finding, and it must pass.

```bash
git commit -m "feat(kernel): add length budget and content marker lint rules"
```

---

### Task 5: Term rules against the compiled glossary

**Files:**
- Create: `src/lint/rules/term.ts`
- Modify: `src/lint/registry.ts`
- Test: `tests/rules-term.test.ts`

**Rules:**

| id | Default | Fires when |
|---|---|---|
| `term/forbidden-synonym` | `error` | Text contains a forbidden variant for its locale; the finding names the canonical to use |
| `term/canonical-casing` | `warn` | Text contains a canonical term with different casing |

Matching is word-boundary aware and locale-scoped. For Vietnamese, "word boundary" cannot rely on `\b`, which is ASCII-only and will split on every diacritic — use the Phase A tokenizer and match on token sequences instead. This is the single highest-risk detail in the task: an ASCII `\b` here produces both false positives and silent misses on exactly the locale the product cares most about.

**Required tests:**

1. **Negative** — a VI string containing `Thoát` where the glossary forbids it in favour of `Đăng xuất`; the finding must name both.
2. **Positive** — the same string using `Đăng xuất` produces nothing.
3. A forbidden term that appears as a **substring of a longer word** must not fire. Construct a Vietnamese case, not just an English one.
4. Locale scoping — a term forbidden in `vi` only must not fire on an `en` string that happens to contain it.
5. `canonical-casing` fires on `sign out` when canonical is `Sign out`, and does **not** fire on the canonical itself.
6. A glossary with no `forbidden` entries for a locale produces no findings for that locale rather than throwing.

```bash
git commit -m "feat(kernel): add glossary-driven term lint rules with token-aware matching"
```

---

### Task 6: English style rules

**Files:**
- Create: `src/lint/rules/style-en.ts`
- Modify: `src/lint/registry.ts`, `knowledge/factory/content.jsonc` (component groups)
- Test: `tests/rules-style-en.test.ts`

**Rules:**

| id | Default | Fires when |
|---|---|---|
| `style/en/sentence-case-button` | `warn` | An EN string on a button-like component has a capitalised word after the first that is not an acronym or a placeholder |
| `style/en/punctuation-button` | `warn` | A button-like string ends with `.` |

"Button-like" is a configured set of component types, not a hardcoded list. Add `styleGroups: { buttonLike: ["button", "cta"] }` to the content pack.

Both rules default to `warn` because they are the first rules in this codebase that make a judgement about prose rather than a structural check, and spec invariant 8 says judgement rules enter at `warn` until false positives are measured.

**Required tests:** `Save changes` passes; `Save Changes` fires; `Export to PDF` passes (acronym); `Save {count} items` passes (placeholder); `Save changes.` fires punctuation; a VI string on a button-like component is untouched by both rules.

```bash
git commit -m "feat(kernel): add English sentence-case and button punctuation rules"
```

---

### Task 7: Baseline ratchet

**Files:**
- Create: `src/lint/baseline.ts`
- Modify: `src/cli.ts` (add `baseline write`, wire `lint --baseline`)
- Test: `tests/baseline.test.ts`

**Interfaces:**

```ts
export type BaselineEntry = { rule: string; file: string; key: string; textHash: string };
export type Baseline = { version: 1; entries: BaselineEntry[] };

export function loadBaseline(path: string): Baseline;
export function applyBaseline(findings: Finding[], baseline: Baseline, targets: LintTarget[]): Finding[];
export function writeBaseline(findings: Finding[], targets: LintTarget[], path: string): Baseline;
```

`textHash` is a sha256 of the NFC-normalised text. Keying on the text and not just the location is what stops a baseline from being a blanket amnesty: edit the string and the finding is new again.

**Required tests:**

1. A finding whose `(rule, file, key, textHash)` is in the baseline is suppressed.
2. Changing the text un-suppresses it — same rule, same key, different hash.
3. A finding not in the baseline survives.
4. A baseline entry with no matching finding is silently ignored (strings get deleted; a stale entry is not an error).
5. `writeBaseline` output is sorted and stable across two runs.
6. A baseline with an unknown `version` raises `InputError`.
7. `errorCount` after baselining reflects only surviving findings — the gate must go green on a dirty corpus with a full baseline, and red when one new violation is added.

Test 7 is the whole point of the task. Write it against the dirty fixture.

```bash
git commit -m "feat(kernel): add baseline ratchet so brownfield adoption fails only on new violations"
```

---

### Task 8: GitLab CI template

**Files:**
- Create: `ci/gitlab-wos-lint.yml`
- Create: `tests/ci-template.test.ts`
- Modify: `README.md` (create if absent) with the include snippet

The template defines one job that runs `wos lint` when a merge request touches configured i18n paths. It must:

- run on merge requests only, with `rules: changes:` scoped to the i18n globs
- pin the Node image to a version that satisfies `engines.node`
- pass `--baseline` only when `writing/lint-baseline.json` exists, so the new product and the old products can share one template
- surface the JSON envelope as a job artifact so a reviewer can read findings without scrolling logs

**Test:** parse the YAML — without a YAML dependency, this means the template is written as a strict subset that `tests/ci-template.test.ts` validates by line inspection, or the test shells out to `node -e` checks on the literal text. Assert: the job name is stable, the Node image major version matches `engines.node`, and the baseline flag is conditional. A test that only checks the file exists is not a test.

**Manual verification (record the result in the commit message):** run the template's command locally against both fixtures — new product exits 0, dirty product without a baseline exits 1, dirty product with a baseline exits 0.

```bash
git commit -m "feat(ci): add GitLab template running wos lint on merge requests touching i18n"
```

---

## Phase B Definition of Done

- [ ] `make lint && make test` exits 0, 0 failing, suite count above Phase A's 102
- [ ] `package.json` dependencies is still `{}`
- [ ] `wos glossary compile` resolves the factory layer under the product layer, and `provenance` names the right layer per field
- [ ] The glossary hash is stable across runs and changes only on semantic edits
- [ ] `wos lint` on the **new-product fixture** exits 0 with zero `error` findings
- [ ] `wos lint` on the **dirty fixture** exits 1, and every rule in the registry has at least one negative fixture that provably fires
- [ ] Adding one violating string to the new-product fixture flips the exit code to 1, and the finding text is readable without consulting the source
- [ ] `wos lint --baseline` on the dirty fixture exits 0; adding one new violation flips it to 1
- [ ] Setting any rule to `off` in `bindings.jsonc` removes its findings; setting a typo'd rule id exits 2
- [ ] No non-ASCII string literal in `src/` — `tests/domain-leak.test.ts` still passes, and still fails on a planted leak
- [ ] Spec §4.1 updated with the error-severity exit-code refinement

## Deferred, with reason

These are in the spec's rule list but are **not** in this plan. Each needs a real corpus to calibrate, and inventing a threshold now is the speculation the phase ordering exists to prevent.

- **`style/vi/no-word-by-word`** — needs a calque list measured against real Vietnamese copy, plus a false-positive rate before it can even enter at `warn`. It is the highest-risk rule in the whole system; shipping it uncalibrated would cost the writing team's trust once.
- **`i18n/expansion-ratio`** — the threshold must come from the p90 that `wos index report` measures on the pilot corpus. The fixture's p90 of 1.125 is an artifact of six strings.
- **`content/vague-error`** — "does this error tell the user what to do next" is a judgement a linter approximates badly. Revisit once the curator agent exists in Phase D and there is evidence about what it misses.
- **`term/cross-product-drift`** — needs the unified index from Phase F.

## Still blocked

Phase B's engine does not need a real corpus, but its **rule content** does: canonical terms, the banned-phrase list, and every threshold. The fixtures in this plan prove the machinery works; they do not produce a glossary anyone should ratify. Closing Phase B against the spec's real intent still needs the pilot repo paths.
