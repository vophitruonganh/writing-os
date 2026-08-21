# CLAUDE.md — writing-os

**Read [`writing-os-build-spec.md`](writing-os-build-spec.md) before doing anything in this repo.** It holds the architecture, the invariants, and the phase roadmap. Work one phase at a time; do not widen scope past the phase's Definition of Done.

## What this is

`wos` — a deterministic CLI kernel for UI/UX writing. It indexes a product's i18n corpus, finds terminology drift, and (from Phase B) lints copy against a ratified glossary. A Claude Code plugin sits on top; the kernel itself makes no model calls.

## Current state

Phases A through D are complete: `wos index build | query | report`, `wos glossary compile`, the lint rule families plus `wos lint --baseline`, `wos context`, `wos lint --file`, the hand-written brief/contract validators (`wos brief|contract validate`), the kernel-owned run directory (`wos run start|status|submit`) with tamper-evident manifest, `wos lint --run` and `wos budget check` writing evidence into that run, `wos delivery validate` emitting the `QUALIFIED` / `DRAFT_WITH_CONCERNS` / `BLOCKED_BY_EVIDENCE` verdict from kernel-written artefacts only (spec §4.5), `wos key check`, and the full Claude Code plugin (two agents, three skills, a `PostToolUse` hook, `/copy-learn`, `/copy-generate`). The plugin's structure gate (`tests/plugin-structure.test.ts`) pins the exact agent/skill/command sets, not just their shape, so deleting a component fails the suite instead of shrinking the plugin silently. 457 tests, lint clean. The plugin now ships the compiled kernel in `plugin/bin/`, so it installs as one self-contained unit with no separate `wos` install; `make bundle` refreshes it and two tests fail if that copy goes stale.

Two adversarial reviews attacked the verdict and found six ways to obtain `QUALIFIED` without editing a single file — stale lint evidence, a contract narrower than its brief, a swapped `--brief` at validate time, a decorated `--run` id that defeated the repair-round cap, evidence produced under a different brief, and loosened `bindings.jsonc`. All six are fixed and re-verified by hand. The lesson is recorded in spec §4.5: hashing each file protects the file, not the relationship between files, and the verdict lives in the relationships.

None of this is closed against the spec's real Definition of Done, which requires proof on a **real** product corpus, a real second machine, and one real request that actually goes brief → `QUALIFIED` → MR. That needs a pilot repo path, which nobody has supplied yet. Everything proven so far — including the forged-run fixtures the verdict rejects — is proven on fixtures, not a real product.

Phases E and F are complete too, and this paragraph used to claim otherwise -- it said they had not started long after they had, which is exactly the failure mode a stale "current state" section causes: a later session reads it, believes the feature is missing, and either rebuilds it or tells the user it does not exist. Re-verify by running the commands before trusting this text. What now exists and was smoke-tested by hand on 2026-08-19: the baseline ratchet (`wos baseline write | status`), cross-product drift (repeat `--bindings` on `wos glossary compile`), the decision ledger (`src/delivery/ledger.ts`, wired through `bindings.ledger`), the MCP server (`wos mcp serve`, answers `tools/list` over stdio), and both remaining commands, `/copy-audit` and `/copy-why`.

`wos key check` takes `--key` and checks one proposed key at a time -- naming-pattern violations gate the exit code, near-duplicate collisions come back as `warn`. It is not a corpus-wide sweep, so calling it without `--key` exits 2.

## Commands

```bash
make lint && make test
```

Use `make`, not `npm run`, as the habitual entry point — the Makefile is what the plan's DoD and CI reference.

`npm run lint` runs `tsc --noEmit` over both `tsconfig.json` and `tsconfig.test.json`, so tests are type-checked too. `npm test` runs `node --test` over `tests/**/*.test.ts` directly — Node 24 strips types, so there is no build step for tests.

Manual smoke against the fixture corpus:

```bash
node src/cli.ts index build --bindings tests/fixtures/corpus/writing/bindings.jsonc --out /tmp/wos.db
```

## Invariants that a test will enforce

Breaking any of these fails the suite, not just review.

- **Zero runtime dependencies.** `package.json` `dependencies` stays `{}`. Only `typescript` and `@types/node` in devDependencies.
- **No natural-language string literals in `src/`.** `tests/domain-leak.test.ts` scans every string literal for non-ASCII and for banned phrases. Domain vocabulary belongs in `tests/fixtures/` or a data pack. Vietnamese *comments* are fine and must never be translated.
- **Deterministic output.** No `Date.now()`, no `Math.random()`, no Map/Set iteration reaching stdout or the database without an explicit sort. `index report` run twice must be byte-identical.
- **Exit codes.** `0` pass, `1` fail-with-findings, `2` invalid input. `wos index *` is informational and never exits `1` — findings are data, not failure. Exit `1` is used by the gate commands shipped in Phase B (`wos lint`).
- **TypeScript strict**, and no `enum`, `namespace`, or parameter properties — Node's type stripping rejects those three.
- **Imports carry `.ts` extensions.** `rewriteRelativeImportExtensions` handles emit.

## Things that bit us already

- **`npm run lint` used to be silently rewritten to `rtk lint`** by the global RTK PreToolUse hook. `rtk lint` hardcodes ESLint, which this repo does not use, so it ran nothing and **exited 0** — a false green. Fixed by adding `npm run lint` to `exclude_commands` in RTK's own `config.toml`. If lint ever starts passing suspiciously fast, check that exclusion is still there.
- **`char_len` must be counted on NFC-normalised text, in code points.** The tokenizer normalises; if the stored text does not, the same Vietnamese string measures 25 or 29 characters depending on the source file's normalisation form, which flips over-budget verdicts.
- **Index DDL belongs inside the transaction.** `DROP TABLE` outside it commits immediately, so a build that fails midway destroys a working index instead of leaving it stale.
- **Clustering joins transitively.** A chain of pairwise-similar strings becomes one huge cluster whose ends are unrelated. `--max-cluster-size` (default 8) routes those to a separate report section instead of drowning the table people ratify.

- **A plugin shipping ESM needs its own `package.json` with `"type": "module"`.** Node only sniffs a `.js` file for ESM syntax when no `package.json` sits above it. Claude Code installs plugins under `~/.claude/`, whose manifest declares `"type": "commonjs"`, so the nearest manifest above an installed plugin said CommonJS and `plugin/bin/cli.js` died on its first `import` -- for every user, from Phase C until 2026-08-21. Every check runnable from this repo passed throughout: in-repo runs inherit the root manifest's `"type": "module"`, and a copy to `/tmp` has no ancestor manifest at all so Node falls back to sniffing. Two bugs in two days (this and the marketplace path) shared that shape -- **a step with no gate is unverified, not correct, however green the suite is.**

## Conventions

Comments explain *why*, never *what*. Every bug fix ships a reproducing test. Every new lint rule ships a positive and a negative fixture in the same commit — a rule that exists only in prose does not exist.
