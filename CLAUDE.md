# CLAUDE.md — writing-os

**Read [`writing-os-build-spec.md`](writing-os-build-spec.md) before doing anything in this repo.** It holds the architecture, the invariants, and the phase roadmap. Work one phase at a time; do not widen scope past the phase's Definition of Done.

## What this is

`wos` — a deterministic CLI kernel for UI/UX writing. It indexes a product's i18n corpus, finds terminology drift, and (from Phase B) lints copy against a ratified glossary. A Claude Code plugin sits on top; the kernel itself makes no model calls.

## Current state

Phase A is complete: `wos index build | query | report` run against a fixture corpus, 102 tests, lint clean.

Phase A is **not** closed against the spec's real Definition of Done, which requires a report a PO/UX can ratify in one sitting on a **real** product corpus. That needs a pilot repo path, which nobody has supplied yet. Everything proven so far is proven on a 21-string fixture.

Phases B through F have not started. Phase B is glossary compilation plus the first lint rules, gated on the **new** product where the corpus is clean; brownfield rollout with a baseline is Phase E.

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
- **Exit codes.** `0` pass, `1` fail-with-findings, `2` invalid input. `wos index *` is informational and never exits `1` — findings are data, not failure. Exit `1` is reserved for the gate commands arriving in Phase B.
- **TypeScript strict**, and no `enum`, `namespace`, or parameter properties — Node's type stripping rejects those three.
- **Imports carry `.ts` extensions.** `rewriteRelativeImportExtensions` handles emit.

## Things that bit us already

- **`npm run lint` used to be silently rewritten to `rtk lint`** by the global RTK PreToolUse hook. `rtk lint` hardcodes ESLint, which this repo does not use, so it ran nothing and **exited 0** — a false green. Fixed by adding `npm run lint` to `exclude_commands` in RTK's own `config.toml`. If lint ever starts passing suspiciously fast, check that exclusion is still there.
- **`char_len` must be counted on NFC-normalised text, in code points.** The tokenizer normalises; if the stored text does not, the same Vietnamese string measures 25 or 29 characters depending on the source file's normalisation form, which flips over-budget verdicts.
- **Index DDL belongs inside the transaction.** `DROP TABLE` outside it commits immediately, so a build that fails midway destroys a working index instead of leaving it stale.
- **Clustering joins transitively.** A chain of pairwise-similar strings becomes one huge cluster whose ends are unrelated. `--max-cluster-size` (default 8) routes those to a separate report section instead of drowning the table people ratify.

## Conventions

Comments explain *why*, never *what*. Every bug fix ships a reproducing test. Every new lint rule ships a positive and a negative fixture in the same commit — a rule that exists only in prose does not exist.
