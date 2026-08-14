# writing-os Phase E–F — Finish Everything Buildable

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close every remaining item that does not require a real product repository. Fix the repair-cap defect, make the baseline a real ratchet, put the verdict into CI, populate the decision ledger that `/copy-why` and `/copy-audit` need, and build cross-product drift plus the MCP wrapper.

**What this plan cannot close, and no amount of code will:** running on a real product corpus, installing the plugin on a second machine, and one real request going brief → `QUALIFIED` → MR. Those are the spec's actual Definition of Done for Phases A–C and they need a pilot repo path and a GitLab URL. Everything here is still fixture-proven.

## Read first

- [`writing-os-build-spec.md`](../../../writing-os-build-spec.md) — §3, §4.5 (the known-defect note on the cap), §4.6, §7, §9 Phases E and F
- [`CLAUDE.md`](../../../CLAUDE.md)
- The Phase A–D plans for conventions

## Global Constraints

Unchanged. The ones that bite here:

- **Zero runtime dependencies.** The MCP server in F5 must not change that — if a spec-compliant MCP server cannot be written against `node:` builtins alone, stop and report rather than adding a dependency.
- **No `Date.now()`.** The ledger is append-ordered, never timestamped.
- **`tests/spec-sync.test.ts`** fails the build on a command or verdict condition the spec does not name. Several tasks add both.
- **No non-ASCII string literals in `src/`.**
- **Every new lint rule ships a positive and a negative fixture.**

## Design decisions locked here

**The repair cap counts within one delivery session, and prior sessions become visible instead of blocking.** The Phase D fix made the cap cumulative per `briefId` to stop `run start` being used to reset it. Measured consequence: four honest runs of one brief, one clean lint round each, and the fourth is permanently rejected. That is worse than the problem it solved — restarting produces a fresh honest run, it does not forge anything. Revert to counting rounds in the current run, and add `priorSessions` to the qualification record as **information for a human reviewer**, not a gate. A cap exists to stop a machine looping forever inside one delivery; a brief worked on four times over a year is not that.

**Manifest hardening is deferred, with reason.** The reviewer proposed storing the manifest's own hash outside the run directory. No forgery against the current design is reproducible — the candidate-byte bindings added in Phase D catch the rewrite path. Adding a second hash file now is speculative hardening against an attack nobody can demonstrate, and it would still not be tamper-proof. The CI verdict job (E3) is the layer that actually adds independent re-derivation. Record the deferral in spec §4.5; revisit if a working forgery appears.

**The ledger is kernel-written and append-only.** `wos delivery validate` appends one receipt per terminal verdict. If an agent could write it, `/copy-why` would be answering from the model's memory of what it did, which is the failure this project exists to prevent.

## File Structure

```
src/delivery/ledger.ts            append-only receipt writer + reader
src/index/merge.ts                multi-bindings unified index
src/lint/rules/term-cross.ts      term/cross-product-drift
src/mcp/server.ts                 stdio MCP wrapper over the kernel
plugin/commands/copy-why.md
plugin/commands/copy-audit.md
ci/gitlab-wos-delivery.yml        verdict job template
tests/fixtures/product-b/         second product, for cross-product drift
```

**Dependency order:** E1 → E2 → E3 → F1 → (F2, F3) → F4 → F5.

---

### Task E1: Repair cap per delivery session

**Files:** modify `src/delivery/verdict.ts`, `src/delivery/run.ts`, `writing-os-build-spec.md`; test `tests/delivery-verdict.test.ts`

- [ ] **Step 1: Write the failing test first — this is the whole point of the task.**

Add a test that runs the same brief through four **honest** deliveries, one clean lint round each, and asserts the fourth still reaches `QUALIFIED`. Run it and confirm it FAILS on the current code with `lint/repair-rounds-within-cap` and `rounds: 4`. A test that passes immediately means you have not reproduced the defect.

Add a second test asserting the cap still bites **within** one run: four `wos lint --run` calls in a single run must fail the condition.

Add a third asserting `priorSessions` appears in the record and counts sibling runs, without affecting `ok`.

- [ ] **Step 2: Implement.** `checkRepairRounds` counts `lint/` in the current run only. Sibling counting moves to a new informational field on the record.

- [ ] **Step 3:** Update spec §4.5 — the condition row, and replace the "known defect" note with what shipped. `tests/spec-sync.test.ts` must stay green.

- [ ] **Step 4:** `make lint && make test`, then commit.

```bash
git commit -m "fix(kernel): bound repair rounds per delivery, not per brief lifetime"
```

---

### Task E2: Baseline ratchet

**Files:** `src/lint/baseline.ts` (extend), `src/cli.ts`, spec §4.2 and §4.6; test `tests/baseline.test.ts`

A baseline that only ever grows is amnesty, not a ratchet. Add:

- `wos baseline status --bindings <f> --baseline <f>` — entries per rule, and how many entries no longer match any live string (**stale**, because the string was deleted or edited). Stale entries are the ratchet's slack: they can be dropped for free.
- `wos baseline write --prune` — rewrite dropping stale entries.

Both informational: exit `0`, or `2` on invalid input. Never `1`.

**Required tests:** status counts per rule on the dirty fixture; an entry whose string was deleted is reported stale; an entry whose text changed is reported stale (the hash key already guarantees this); `--prune` removes exactly the stale entries and leaves the rest byte-identical; pruning an already-clean baseline is a no-op; status on a missing baseline file exits 2 naming the path.

```bash
git commit -m "feat(kernel): make the baseline a ratchet with stale-entry reporting and prune"
```

---

### Task E3: Verdict job in CI

**Files:** `ci/gitlab-wos-delivery.yml`, `plugin/README.md` or repo `README.md`, spec §3; test `tests/ci-template.test.ts` (extend)

Spec §3 promises CI re-runs `wos lint` **and** `wos delivery validate`. Only the first exists, and §4.5's honesty argument leans on the second. Build it.

The job runs on merge requests carrying a run id (a commit trailer or an MR variable — pick one, document it, and say why). It re-runs `wos delivery validate` against the run directory committed or attached to the MR, and fails the pipeline on any verdict other than `QUALIFIED`.

**Being honest about the limit:** if the run directory is gitignored, CI cannot see it, and this job can only work if the run directory is attached to the MR as an artifact. Decide, implement one way, and write the constraint into the spec rather than shipping a job that silently never runs.

**Test:** the same line-inspection approach as the existing CI template test. Assert the job name, that it invokes `delivery validate`, that it fails on non-`QUALIFIED`, and that the Node image major matches `engines.node`.

```bash
git commit -m "feat(ci): re-derive the delivery verdict independently on merge requests"
```

---

### Task F1: Decision ledger

**Files:** `src/delivery/ledger.ts`, modify `src/delivery/verdict.ts`, `src/config/bindings.ts`, `src/cli.ts`, spec §7; test `tests/delivery-ledger.test.ts`

`wos delivery validate` appends one JSON line to `writing/memory.jsonl` (path from bindings, default `writing/memory.jsonl`, absent means no ledger and no error) for every terminal verdict.

Receipt fields: `briefId`, `runId`, `verdict`, `glossaryHash`, `locales`, `failedConditions` (ids only), `priorSessions`. **No timestamp** — order is append order.

**Required tests:** a `QUALIFIED` validate appends exactly one line; a rejected validate also appends, with its failed condition ids (a ledger of only successes teaches nothing); two identical validates append two lines and the file stays valid JSONL; a bindings file with no ledger path configured writes nothing and does not throw; the reader parses the file back and tolerates a trailing newline; a malformed existing line makes the reader raise `InputError` naming the line number rather than silently skipping.

```bash
git commit -m "feat(kernel): append a decision receipt to the ledger on every verdict"
```

---

### Task F2: `/copy-why`

**Files:** `plugin/commands/copy-why.md`, modify `tests/plugin-structure.test.ts`

Answers "why is this the wording?" from two kernel-owned sources: glossary **provenance** (which layer supplied this canonical, from `wos glossary compile`) and the **ledger** (which deliveries touched this key and what the verdict was).

The command must say plainly when it has no answer. A `/copy-why` that invents a rationale is worse than one that says the ledger has no entry for this key.

Extend the structure gate's expected command set.

```bash
git commit -m "feat(plugin): add /copy-why answering from provenance and the ledger"
```

---

### Task F3: `/copy-audit`

**Files:** `plugin/commands/copy-audit.md`, modify `tests/plugin-structure.test.ts`

Audits a product's current copy state: run `wos lint`, `wos index report`, and `wos baseline status`, then summarise what a human should act on — new violations, drift clusters awaiting ratification, and how much baseline slack can be pruned for free.

It reports; it does not fix. Extend the structure gate.

```bash
git commit -m "feat(plugin): add /copy-audit summarising lint, drift, and baseline slack"
```

---

### Task F4: Cross-product drift

**Files:** `src/index/merge.ts`, `src/lint/rules/term-cross.ts`, `src/cli.ts`, `tests/fixtures/product-b/`, spec §4.2 §4.3 §7.2; tests

`wos index build` accepts repeated `--bindings` to build one index across several products; the `product` column already exists. Then `term/cross-product-drift` (default `warn`, per spec invariant 8) fires when one concept has different canonical terms in different products.

"Same concept" is decided by the glossary term `id` — a term id present in two products' glossaries with different canonicals for a locale. Not by semantics: the kernel does not guess.

**Required tests:** two fixture products, one shared term id with the same canonical → no finding; the same id with different `canonical.vi` → one finding naming both products and both terms; a term present in only one product → no finding; the merged index keeps rows from both products and stays deterministic across two builds.

```bash
git commit -m "feat(kernel): detect cross-product terminology drift over a merged index"
```

---

### Task F5: MCP server

**Files:** `src/mcp/server.ts`, `src/cli.ts` (`wos mcp serve`), spec §6 and §4.2; test `tests/mcp-server.test.ts`

A thin stdio JSON-RPC wrapper exposing exactly four read-only tools per spec §6: `glossary_lookup`, `corpus_search`, `lint_text`, `context_packet`.

**No workflow or verdict logic.** The MCP server is another transport for the kernel, and anything it can do must already be a kernel function.

**Zero dependencies still applies.** Implement the protocol over `node:readline` and stdin/stdout. If the current MCP protocol cannot be satisfied that way, stop and report — do not add a dependency to make it work.

**Required tests:** a `tools/list` request returns exactly the four tools; each tool round-trips a request to the expected kernel result; an unknown tool returns a JSON-RPC error rather than throwing; malformed JSON on stdin returns a parse error and the server stays alive; no tool can write anything to disk.

```bash
git commit -m "feat(mcp): expose the kernel read-only over a dependency-free stdio server"
```

---

## Definition of Done

- [ ] `make lint && make test` exits 0, 0 failing, count above 356
- [ ] Four honest deliveries of one brief all reach `QUALIFIED`; four lint rounds inside one run still fail the cap
- [ ] `wos baseline status` reports stale entries and `--prune` removes exactly those
- [ ] The CI verdict job exists, its constraint about run-directory visibility is written into the spec, and its test asserts behaviour not existence
- [ ] `writing/memory.jsonl` gains one line per verdict, rejections included, no timestamps, byte-identical on replay
- [ ] `/copy-why` and `/copy-audit` exist and the structure gate pins them
- [ ] `term/cross-product-drift` fires on two fixture products and is `warn` by default
- [ ] `wos mcp serve` lists exactly four tools and `package.json` dependencies is still `{}`
- [ ] `tests/spec-sync.test.ts` green — every new command and condition is in the spec
- [ ] Spec records the deferred manifest hardening with its reason

## Still blocked after this plan — by design, not by effort

Three items need the user, and no code closes them:

1. **A real product corpus.** Everything is fixture-proven. `wos index report` has never seen a real i18n tree, and the glossary is three invented terms.
2. **A second machine and a GitLab URL.** The marketplace source is a placeholder; the plugin has never been installed from it.
3. **One real request brief → `QUALIFIED` → MR.** The pipeline works on fixtures end to end; it has never produced copy a person shipped.
