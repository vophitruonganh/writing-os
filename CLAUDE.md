# CLAUDE.md — writing-os

**Read [`writing-os-build-spec.md`](writing-os-build-spec.md) before doing anything in this repo.** It holds the architecture, the invariants, and the phase roadmap. Work one phase at a time; do not widen scope past the phase's Definition of Done.

## What this is

`wos` — a deterministic CLI kernel for UI/UX writing. It indexes a product's i18n corpus, finds terminology drift, and (from Phase B) lints copy against a ratified glossary. A Claude Code plugin sits on top; the kernel itself makes no model calls.

## Current state

Phases A through C are complete: `wos index build | query | report`, `wos glossary compile`, five lint rule families plus `wos lint --baseline`, `wos context`, `wos lint --file`, and the full Claude Code plugin (two agents, three skills, a `PostToolUse` hook, `/copy-learn`). The plugin's structure gate (`tests/plugin-structure.test.ts`) pins the exact agent/skill/command sets, not just their shape, so deleting a component fails the suite instead of shrinking the plugin silently. 266 tests, lint clean.

None of this is closed against the spec's real Definition of Done, which requires proof on a **real** product corpus and a real second machine. That needs a pilot repo path, which nobody has supplied yet. Everything proven so far is proven on a 21-string fixture.

Phases D through F have not started. Phase D adds the brief/contract/verdict schema, the run directory (`wos run start|submit|status`), and `/copy-generate`. Phase E turns the gate on for old products via `wos baseline write` and a ratchet. Phase F is cross-product drift plus the optional MCP server.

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

## Conventions

Comments explain *why*, never *what*. Every bug fix ships a reproducing test. Every new lint rule ships a positive and a negative fixture in the same commit — a rule that exists only in prose does not exist.
