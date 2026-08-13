# writing-os Phase D — Run Directory and Verdict Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the verdict real. The kernel takes ownership of the delivery lifecycle through a run directory, produces every artefact its verdict depends on, and emits `QUALIFIED` / `DRAFT_WITH_CONCERNS` / `BLOCKED_BY_EVIDENCE` from evidence no agent can fabricate.

**Why this phase carries the most design risk:** spec principle 1 is the whole point of the system, and v1 of the spec violated it — a kernel that reads `system_behavior_verified: true` from a file the model just wrote is not a gate, it is a ceremony. Everything here exists to make the verdict's inputs kernel-produced. Read spec §4.5 before anything else.

## Read first

- [`writing-os-build-spec.md`](../../../writing-os-build-spec.md) — **§2 principle 1, §4.4, §4.5 in full**, §7, §8, §9
- [`CLAUDE.md`](../../../CLAUDE.md)
- The Phase A–C plans for conventions

## Global Constraints

All prior constraints hold. What bites hardest here:

- **Zero runtime dependencies**, no non-ASCII string literals in `src/`, TypeScript strict.
- **`tests/spec-sync.test.ts` fails** if a new CLI command is missing from the spec's §4.2 table. This phase adds many. Update the spec in the same commit as each command.
- **No `Date.now()`.** This is not a style preference here — it is why run ids are content-derived, below.
- **Deterministic output**, byte-identical across runs.

## Design decisions locked here

**Run ids are content-derived, not timestamps.** `sha256(brief bytes)` truncated to 12 hex chars, with a numeric suffix when that directory already exists. A clock would break determinism and the repo's own invariant, and nothing needs wall-clock ordering. Spec §4.5 mentions a timestamp in `meta.json`; drop it and record the deviation in the spec.

**Tamper-evidence, not tamper-proofing — say so plainly.** The kernel writes `manifest.json` listing the sha256 of every file it produced, and `delivery validate` recomputes them. A hand-edited `lint/000.json` fails. A sufficiently determined agent could rewrite the manifest too, and the plan does not pretend otherwise. The real guarantee is layered: CI re-runs `wos lint` independently on the MR (spec §3), so a forged run buys nothing downstream. Write this honestly in the spec — overclaiming a security property is worse than the gap.

**Unknown files in the run directory are a finding.** Anything present that the manifest does not list and `run submit` did not write is rejected. Without this, forgery needs no tampering at all — just a new file.

**`qualification-record.json` is an OUTPUT, not an input.** v1 had the kernel validate a record the agent submitted. In v2 the kernel *derives* the record from artefacts it owns and emits it. There is no input schema for it. This is the single largest change from spec §4.4 and the spec must be updated to match.

**Validators are hand-written, not a JSON Schema engine.** Spec §4.4 says "JSON Schema, đặt ở `schemas/`". A generic JSON Schema validator is a dependency's worth of code for three fixed shapes, and `loadBindings` already establishes the hand-written pattern with better error messages. Ship hand-written validators only, and amend the spec — two sources of truth for one shape is the multiple-authority failure this project treats as the most dangerous class.

## File Structure

```
src/delivery/brief.ts             Brief type + validator + evidence resolution
src/delivery/contract.ts          Contract type + validator
src/delivery/run.ts               run start/status, manifest, tamper detection
src/delivery/submit.ts            candidate and curator submission
src/delivery/budget.ts            truncation check, kernel-computed
src/delivery/verdict.ts           the verdict rules and the emitted record
src/delivery/keys.ts              key naming validation and collision check
plugin/commands/copy-generate.md  the orchestration
tests/fixtures/delivery/          briefs, contracts, candidates, forged runs
```

**Dependency order:** 1 → 2 → 3 → 4 → 5 → 6 → 7.

---

### Task 1: Brief and contract validators

**Files:** `src/delivery/brief.ts`, `src/delivery/contract.ts`, fixtures, `tests/delivery-brief.test.ts`, `tests/delivery-contract.test.ts`; modify `src/cli.ts` and the spec §4.2 table.

Shapes follow spec §4.4 with the v2 correction already recorded there: **no `system_behavior_verified`**. A brief carries `evidence_refs`, and validation resolves each one — either a file that exists relative to `bindings.root`, or a string matching one of `bindings.evidence_ref_patterns`. Empty or unresolvable → the brief is invalid, and the eventual verdict is `BLOCKED_BY_EVIDENCE`.

**Required tests:** a valid brief passes; an empty `evidence_refs` fails; a ref naming a missing file fails and the message names the path; a ref matching a configured ticket pattern passes; a locale in the brief that is not in `bindings.locales` fails; an unknown `component_type` fails; a contract whose `brief_id` does not match its brief fails; a contract with an empty `structure_contract` fails.

Add `wos brief validate` and `wos contract validate`. Both exit `2` on invalid input — they validate shape, they do not gate a build.

```bash
git commit -m "feat(kernel): add brief and contract validators with resolvable evidence"
```

---

### Task 2: Run directory, manifest, and tamper detection

**Files:** `src/delivery/run.ts`, `tests/delivery-run.test.ts`; modify `src/cli.ts`, `.gitignore`, spec §4.2 and §4.5.

```ts
export type RunManifest = { version: 1; files: { path: string; sha256: string }[] };
export type RunMeta = {
  runId: string;
  briefHash: string;
  contractHash: string | null;
  glossaryHash: string;
  locales: string[];
};

export function runStart(options: { briefPath: string; bindingsPath: string }): { runId: string; dir: string };
export function runStatus(runId: string, root: string): RunStatus;
export function verifyManifest(dir: string): { ok: boolean; tampered: string[]; unknown: string[] };
export function writeOwned(dir: string, relPath: string, content: string): void;
```

`writeOwned` is the only way kernel content enters a run directory, and it updates the manifest in the same call. Nothing else writes there — if a later task needs to add a file, it goes through this function, or the manifest and reality drift and every run fails validation.

Run ids: `sha256(brief bytes).slice(0, 12)`; if `.wos/run/<id>` exists, append `-1`, `-2`, … deterministically.

**Required tests:**

1. `run start` creates the directory, writes `meta.json` and `manifest.json`, and returns an id derived from the brief.
2. The same brief started twice yields two distinct run ids, and the second is a deterministic suffix of the first.
3. `verifyManifest` returns ok on a fresh run.
4. Editing a byte of a kernel-written file makes `verifyManifest` report it under `tampered`.
5. Adding an unlisted file makes it report under `unknown`.
6. Deleting a listed file is reported too — an agent could otherwise remove an inconvenient lint report.
7. `meta.json` contains no timestamp, and two runs from identical inputs differ only in the id suffix.

Add `.wos/` to `.gitignore` — verify it is not already there before adding.

```bash
git commit -m "feat(kernel): add kernel-owned run directory with manifest tamper detection"
```

---

### Task 3: Candidate and curator submission

**Files:** `src/delivery/submit.ts`, `tests/delivery-submit.test.ts`; modify `src/cli.ts`, spec §4.2.

`wos run submit --run <id> --candidates <f>` and `--curator <f>`. Submission validates the payload's shape, then writes it through `writeOwned` so the manifest stays authoritative. The agent never writes into the run directory itself — that is the mechanism, not a convention.

Candidate payload: `{ locale, text }[]`, max 3 per locale per spec §5.2, every locale in the contract. Curator payload: `{ candidateId, severity, evidence, suggestion, status }[]` where `status` is `open` or `resolved` — the kernel only ever counts `open`, it never interprets the prose.

**Required tests:** a valid submission lands and the manifest verifies; a submission naming a locale absent from the contract fails; a fourth candidate for one locale fails; a curator finding with an unknown `status` fails; submitting twice replaces rather than appends, and the manifest still verifies; a run directory that already fails `verifyManifest` refuses further submissions.

That last one matters: once a run is tampered, nothing more should be accepted into it.

```bash
git commit -m "feat(kernel): route agent artefacts through kernel-owned submission"
```

---

### Task 4: Kernel-produced evidence

**Files:** `src/delivery/budget.ts`, `tests/delivery-budget.test.ts`; modify `src/lint/run.ts`, `src/cli.ts`, spec §4.2.

`wos lint --run <id>` runs the existing engine over the run's candidates and writes `lint/<n>.json` through `writeOwned`, where `n` is the next unused index. **The repair-round count is the number of these files** — the kernel counts what it wrote, per spec §4.5.

`wos budget check --run <id>` computes truncation from the contract's `length_budget` and the component budget, writing `budget.json`. Count code points on NFC text, per §4.7.

**Required tests:** two successive `lint --run` calls produce `lint/000.json` and `lint/001.json`; the count is derived from the directory, not from any field; a candidate over budget appears in `budget.json` with the measured and allowed lengths; budget check on a run with no candidates fails clearly rather than writing an empty pass.

```bash
git commit -m "feat(kernel): produce lint and budget evidence inside the run directory"
```

---

### Task 5: The verdict

**Files:** `src/delivery/verdict.ts`, `tests/delivery-verdict.test.ts`; modify `src/cli.ts`, spec §4.2 and §4.5.

`wos delivery validate --run <id>` emits a qualification record and a verdict. Every input comes from the table in spec §4.5. Implement exactly that table, and structure the code so each condition names its evidence source — a reader must be able to see, per condition, which file the kernel wrote to justify it.

`QUALIFIED` requires all of: manifest verifies with no tampered, unknown, or missing files; the latest lint report has zero `error` findings; `repair_rounds ≤ 3` counted from `lint/`; every contract locale has at least one candidate; `budget.json` exists and reports no overflow; the recomputed glossary hash equals `meta.json`'s; zero `open` curator findings; every brief `evidence_ref` still resolves.

`BLOCKED_BY_EVIDENCE` when the brief's evidence does not resolve. `DRAFT_WITH_CONCERNS` when the run is intact but some non-evidence condition fails. Exit `0` for `QUALIFIED`, `1` otherwise, `2` for invalid input.

**Required tests — each is a forged-run fixture that must NOT pass:**

1. Hand-edited `lint/000.json` claiming zero findings → rejected as tampered.
2. A hand-written `lint/003.json` added to fake a fourth round → rejected as unknown.
3. A deleted lint report → rejected as missing.
4. Four genuine lint rounds → rejected on `repair_rounds`.
5. A contract with two locales, candidates for one → rejected.
6. A brief whose evidence file was deleted after `run start` → `BLOCKED_BY_EVIDENCE`.
7. A glossary edited after `run start` → rejected on drift.
8. An open curator finding → rejected.
9. A genuinely clean run → `QUALIFIED`, exit 0.

Test 1 is the one that matters most. If it passes, the whole phase is decorative.

```bash
git commit -m "feat(kernel): emit verdict from kernel-owned evidence only"
```

---

### Task 6: Key naming and collision

**Files:** `src/delivery/keys.ts`, `tests/delivery-keys.test.ts`; modify `src/cli.ts`, spec §4.2 and §7.

`wos key check --bindings <f> --key <k> [--text <t>]` validates a proposed i18n key against `bindings.key_naming.pattern` and `slug_max_words`, and — when `--text` is given and an index exists — reports near-duplicate existing strings via the Phase A similarity code, so a writer reuses a key instead of adding a synonym.

Spec §7 already defines `key_naming`; add it to `Bindings` validation if it is not there yet.

**Required tests:** a conforming key passes; a key with too many slug words fails; a key not matching the pattern fails naming the pattern; a proposed text near-identical to an existing string reports the existing key; with no index configured, the naming check still works and the similarity part is reported as unavailable rather than throwing.

```bash
git commit -m "feat(kernel): validate proposed i18n keys and surface reusable strings"
```

---

### Task 7: `/copy-generate` and spec reconciliation

**Files:** `plugin/commands/copy-generate.md`; modify `tests/plugin-structure.test.ts`, `writing-os-build-spec.md`, `CLAUDE.md`.

The command orchestrates spec §8 end to end: `run start`, `context`, contract, writer submits candidates, `lint --run`, repair **all** findings each round capped at 3, `budget check`, curator submits, `delivery validate`, and on `QUALIFIED` write the i18n files and open an MR.

State in the command that the agent must never write into `.wos/run/` directly, and why: the kernel's verdict is only worth something because the agent cannot produce its inputs.

Extend `tests/plugin-structure.test.ts`'s expected command set to include `copy-generate.md` — the gate pins exact sets, so this is required, not optional.

**Spec reconciliation, all in this commit:**

- §4.4 — `qualification-record.json` becomes an emitted output, not an input schema
- §4.4 — validators are hand-written; no `schemas/` directory of JSON Schema
- §4.5 — `meta.json` has no timestamp, and run ids are content-derived; state why
- §4.5 — the manifest gives tamper-*evidence*, not tamper-proofing, and CI re-running `wos lint` is the layer that makes a forged run worthless
- §4.2 — every command this phase added

```bash
git commit -m "feat(plugin): add /copy-generate and reconcile the spec with the built verdict"
```

---

## Phase D Definition of Done

- [ ] `make lint && make test` exits 0, 0 failing, count above Phase C's 266
- [ ] `tests/spec-sync.test.ts` passes — every new command is in the spec's §4.2 table
- [ ] All nine forged-run fixtures in Task 5 produce the expected rejection, and the clean run produces `QUALIFIED` with exit 0
- [ ] Hand-editing a kernel-written lint report inside an otherwise clean run flips `QUALIFIED` to a rejection — demonstrate by doing it, then reverting
- [ ] `repair_rounds` is provably derived from the `lint/` directory: add a lint round and watch the number change with no field edited anywhere
- [ ] A brief with unresolvable evidence yields `BLOCKED_BY_EVIDENCE` and never reaches generation
- [ ] `tests/plugin-structure.test.ts` still pins the exact component set, now including `copy-generate.md`
- [ ] The spec no longer promises anything Phase D chose not to build

## Deferred, with reason

- **Screenshot-based context evidence.** Spec §11 leaves this open past Phase D. Char-budget truncation is the cheap 80%; headless rendering is a large surface for the remaining 20% and should wait until the budget check demonstrably misses something real.
- **`copy-audit` and `copy-why` commands.** They read the memory ledger, which no phase has populated yet.

## Still blocked

Unchanged, and now the sharpest it has been. Phase D can produce a `QUALIFIED` verdict against a glossary of invented terms — the machinery will be correct and the output will be worthless. Pilot repo paths remain the one thing standing between this system and being real.
