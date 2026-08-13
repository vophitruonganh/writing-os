# writing-os Phase C — Claude Code Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put a Claude Code plugin on top of the kernel so a writer works in natural language instead of CLI flags — a scoped context packet, two separated agents, pattern and style skills, a warning-only edit hook, and a private marketplace to install from.

**Architecture:** The kernel gains one command (`wos context`) that assembles a *scoped* packet — glossary terms actually used by a component type, the voice charter, the tone entry, the budget, and real examples from the corpus. The plugin is data: markdown agents and skills plus a hook script that shells out to `wos lint`. No workflow logic moves into the plugin that the kernel could own, because the plugin only exists inside Claude Code and the kernel has to serve CI and the MCP server too.

**Tech Stack:** Unchanged. Plus POSIX `sh` for the hook script — no bash-isms, since it runs on whatever the developer has.

## Read first

- [`writing-os-build-spec.md`](../../../writing-os-build-spec.md) — sections 2, 4.7, **5 in full** (the plugin gotchas), 7, 9
- [`CLAUDE.md`](../../../CLAUDE.md)
- The Phase A and Phase B plans for the established conventions

## Global Constraints

Phase A and B constraints carry over unchanged. What matters most here:

- **Zero runtime dependencies**, no non-ASCII string literals in `src/`, deterministic output, `error`/`warn`/`off` severities resolved by the engine.
- **`tests/spec-sync.test.ts` will fail the build** if you add a command the spec's §4.2 table does not list, or a rule the spec never names. Update the spec in the same commit — that is the point of the gate.
- **The hook never blocks.** It exits `0` even when it finds errors. CI is the only place that blocks. A hook that blocks gets the plugin uninstalled in week one.

## Design decisions locked here

**`wos lint --file <path>` filters output, not input.** Cross-record rules like `i18n/missing-locale` need the whole corpus to be correct, so the filter applies to findings after the run. The hook uses it to report only the file the developer just touched.

**The context packet is scoped, never a dump.** Spec §5.2 says so and the reason is token cost: four products' glossaries in every agent turn is not viable. Scope by component type and surface; `--all` exists for debugging, not for agents.

**Glossary scoping is by observed usage plus explicit tag.** A term is in scope for a component type if it appears in a corpus string whose key matches that component's glob, or if the glossary entry explicitly lists the component. Guessing by semantics is exactly the thing the kernel is not allowed to do.

**Plugin structure gets a test.** Spec §5.1 gotcha 1: components in the wrong directory make the plugin load with everything silently missing, no error. A failure class that reports success is the worst kind, so it gets a gate rather than a warning in prose.

## File Structure

```
src/context/packet.ts             scoped context packet assembly
src/context/soul.ts               soul.md and tone-matrix.jsonc loading
plugin/.claude-plugin/plugin.json ONLY this file lives here
plugin/agents/copy-writer.md
plugin/agents/copy-curator.md
plugin/commands/copy-learn.md
plugin/skills/copy-patterns/SKILL.md
plugin/skills/copy-patterns/references/{error,empty-state,cta,confirmation-dialog}.md
plugin/skills/style-en/SKILL.md
plugin/skills/style-vi/SKILL.md
plugin/hooks/hooks.json
plugin/scripts/lint-if-i18n.sh
plugin/README.md
marketplace/.claude-plugin/marketplace.json
tests/fixtures/newproduct/writing/soul.md
tests/fixtures/newproduct/writing/tone-matrix.jsonc
tests/context-packet.test.ts
tests/plugin-structure.test.ts
tests/hook-script.test.ts
```

**Dependency order:** 1 → 2 → (3, 4, 5, 6 in any order) → 7.

---

### Task 1: `wos context` and `wos lint --file`

**Files:**
- Create: `src/context/packet.ts`, `src/context/soul.ts`
- Create: `tests/fixtures/newproduct/writing/soul.md`, `tests/fixtures/newproduct/writing/tone-matrix.jsonc`
- Modify: `src/config/bindings.ts`, `src/lint/run.ts`, `src/cli.ts`, `writing-os-build-spec.md`
- Test: `tests/context-packet.test.ts`, new cases in `tests/lint-engine.test.ts`

**Interfaces:**

```ts
export type ToneEntry = { context: string; register: string; guidance: string };

export type ContextPacket = {
  product: string;
  scope: { componentType: string | null; surface: string | null; locales: string[] };
  glossary: { hash: string; terms: GlossaryTerm[] };
  soul: string;
  tone: ToneEntry | null;
  budget: number | null;
  examples: { locale: string; key: string; text: string }[];
};

export function buildContextPacket(options: {
  bindingsPath: string;
  componentType?: string;
  surface?: string;
  all?: boolean;
  maxExamples?: number;
}): ContextPacket;
```

Add to `Bindings`: `soul: string | null`, `toneMatrix: string | null`. Both optional; absent means an empty charter and a null tone, never an error — a product adopting the tool mid-flight should get a useful packet before it has written a voice charter.

**Required tests:**

1. Scoping by component type includes a term that appears in that component's strings and **excludes** one that only appears elsewhere. This is the test that proves scoping is real rather than a filter that passes everything.
2. A glossary entry explicitly tagging a component is included even when it appears in no string yet.
3. `--all` returns every term.
4. `soul` is the file's text; a bindings file with no `soul` yields an empty string, not a throw.
5. `tone` resolves the entry matching the component type's tone context; an unmatched context yields `null`.
6. `budget` is the component's budget, or `null` when unconfigured.
7. `examples` are capped by `maxExamples`, drawn from the corpus, and deterministic across runs.
8. Two runs produce identical packets.
9. An unknown `--component-type` exits 2 rather than silently returning an empty packet — a typo must not look like "no terms apply".

For `wos lint --file`: cross-record correctness must survive filtering. Add a test asserting that linting a corpus with `--file` pointing at the EN file still reports `i18n/missing-locale` for a key missing from VI — the finding belongs to the EN file, and filtering must not lose it because the rule needed both files to run.

- [ ] **Steps:** tests first, confirm they fail, implement, wire both CLI commands, update the spec §4.2 table in the same commit so `tests/spec-sync.test.ts` stays green, then `make lint && make test`.

```bash
git commit -m "feat(kernel): add scoped context packet and per-file lint filtering"
```

---

### Task 2: Plugin scaffold and marketplace

**Files:**
- Create: `plugin/.claude-plugin/plugin.json`, `plugin/README.md`, `marketplace/.claude-plugin/marketplace.json`
- Create: `tests/plugin-structure.test.ts`

**Before writing anything**, fetch <https://code.claude.com/docs/en/plugins-reference> and check the current required shape of `plugin.json`, the component directory layout, and `marketplace.json`. Spec §5.1 records five gotchas from an earlier reading; confirm each still holds and record in `notes` anything that has changed. If the fetch fails, say so in `notes` and proceed from the spec — do not guess silently.

**`tests/plugin-structure.test.ts` is the deliverable that matters.** Assert:

1. `plugin/.claude-plugin/` contains `plugin.json` and nothing else — gotcha 1 is that a component directory placed here loads with its contents silently missing.
2. `plugin.json` parses and carries `name`, `version`, `description`, `author`.
3. Component directories (`agents`, `commands`, `skills`, `hooks`) live at `plugin/`, not under `.claude-plugin/`.
4. No `CLAUDE.md` at `plugin/` root — gotcha 2 is that it is not loaded as context, so its presence would be a lie about where instructions live.
5. Every `plugin/skills/*/` contains a `SKILL.md`.
6. Every file under `plugin/agents/` has YAML frontmatter with `name` and `description`.
7. No agent frontmatter contains `hooks`, `mcpServers`, or `permissionMode` — gotcha 5, these are rejected for security and would fail at load.
8. Every script path referenced in `plugin/hooks/hooks.json` starts with `${CLAUDE_PLUGIN_ROOT}` — gotcha 4, a relative path breaks on other machines.

Tests 5 through 8 will pass vacuously until later tasks add those files. That is fine and expected; they must not be written to skip when the directory is empty, or they will keep passing after the files arrive.

```bash
git commit -m "feat(plugin): scaffold plugin manifest, marketplace entry, and structure gate"
```

---

### Task 3: Writer and curator agents

**Files:** `plugin/agents/copy-writer.md`, `plugin/agents/copy-curator.md`

Both follow spec §5.2. The mechanical separation is the whole point, so:

- `copy-curator.md` **must** declare `disallowedTools: Write, Edit`. `tests/plugin-structure.test.ts` gains an assertion for exactly this — the separation is load-bearing and prose cannot enforce it.
- Both agents' first action is `wos context`, scoped to the component type from the brief. Not `--all`.
- The writer generates each locale independently. State plainly that translating one locale into another is an anti-pattern the linter will catch, and why: spec ADR 5 makes VI/EN a dimension of the contract, not a post-step.
- The curator returns findings and never rewrites text. If asked to fix copy, it refuses and returns a finding.

Write these as instructions to a capable colleague, not as checklists. Say what to do and why the constraint exists; an agent that understands the reason handles the case the instructions did not anticipate.

```bash
git commit -m "feat(plugin): add separated copy-writer and copy-curator agents"
```

---

### Task 4: Pattern and style skills

**Files:**
- `plugin/skills/copy-patterns/SKILL.md` + `references/{error,empty-state,cta,confirmation-dialog}.md`
- `plugin/skills/style-en/SKILL.md`, `plugin/skills/style-vi/SKILL.md`

Each pattern reference gives the structure contract for that component type, what each part is for, and at least one worked EN/VI pair. The structure contract must match what `copy-contract.json` will carry in Phase D — `error` is `["what_happened", "reassurance", "next_action"]` per spec §4.4.

The style skills carry the conventions the linter **cannot** check, and must say so explicitly. `style-en` covers sentence case and terminal punctuation only in passing — those have rules; its real content is register, contractions, and how to phrase a next action. `style-vi` is the one that matters: it must say plainly that `style/vi/no-word-by-word` does not exist yet, that judging natural Vietnamese is the human's job for now, and what "written natively" looks like versus a calque. Do not invent a rule list here that the kernel does not enforce — a standard that exists only in prose is the failure mode spec principle 3 forbids.

```bash
git commit -m "feat(plugin): add copy pattern references and per-locale style skills"
```

---

### Task 5: Edit hook

**Files:** `plugin/hooks/hooks.json`, `plugin/scripts/lint-if-i18n.sh`, `tests/hook-script.test.ts`

`lint-if-i18n.sh` reads the `PostToolUse` JSON from stdin, extracts `tool_input.file_path`, walks up from that path to find the nearest `writing/bindings.jsonc`, checks the file against the bindings' i18n globs, and if it matches runs `wos lint --bindings <found> --file <edited>`.

**It always exits 0.** Findings go to stdout for the agent to read. Write that as a comment in the script with the reason, because the next person to read it will assume the exit code is a bug.

POSIX `sh` only. No `jq` — parse the JSON with `node -e`, which is already a hard dependency of the kernel.

**Required tests** (drive the script with fixture stdin, assert on its output and exit code):

1. A non-i18n path produces no output and exits 0.
2. An i18n path with a clean file produces an OK envelope and exits 0.
3. An i18n path with a violating file reports the finding **and still exits 0**. This is the test that stops someone "fixing" the exit code later.
4. A path with no `writing/bindings.jsonc` anywhere above it exits 0 silently rather than erroring.
5. Malformed stdin exits 0 without a stack trace.

```bash
git commit -m "feat(plugin): add warning-only i18n lint hook on edit"
```

---

### Task 6: `/copy-learn` command

**Files:** `plugin/commands/copy-learn.md`

Wraps the Phase A workflow as an agent operation, following spec §5.2: read bindings (create with the user if absent), `wos index build`, `wos index report --format md`, then walk the human through ratifying the proposed canonicals into `writing/glossary.jsonc`.

The command must end with an explicit list of decisions needing a human, and must not write a ratified glossary itself — spec non-goal: the tool proposes, people ratify. Draft entries go in with `status: draft`.

Note in the command that an oversized cluster section means the tool could not split those; the human decides, or re-runs with a higher `--threshold`.

```bash
git commit -m "feat(plugin): add /copy-learn brownfield ratification workflow"
```

---

### Task 7: Structure gate completion and README

**Files:** `tests/plugin-structure.test.ts` (extend), `plugin/README.md`, `CLAUDE.md` (update state)

Now that every component exists, tighten the structure test from vacuous to real:

- Assert the exact expected set of agents, skills, and commands, so deleting one fails rather than silently shrinking the plugin.
- Assert `copy-curator.md` declares `disallowedTools` including both `Write` and `Edit`.
- Assert each `copy-patterns` reference file exists and is non-empty.

Update `CLAUDE.md`'s "Current state" section to say Phase C is done and what remains.

```bash
git commit -m "test(plugin): make the structure gate exhaustive and document install"
```

---

## Phase C Definition of Done

- [ ] `make lint && make test` exits 0, 0 failing, count above Phase B's 213
- [ ] `tests/spec-sync.test.ts` passes — `wos context` is in the spec's §4.2 table
- [ ] `wos context --component-type <t>` returns a packet that **excludes** a glossary term used only by other components, and two runs are byte-identical
- [ ] `wos lint --file` reports a cross-record finding that needed the whole corpus to detect
- [ ] `tests/plugin-structure.test.ts` fails when a component directory is moved into `.claude-plugin/`, when `disallowedTools` is removed from the curator, and when a skill loses its `SKILL.md` — prove all three by planting each break and reverting
- [ ] The hook reports a finding on a violating i18n edit and exits 0
- [ ] Plugin structure was checked against the live plugins reference, and any divergence from spec §5.1 is recorded

**Manual, cannot be automated here:** installing the plugin from the marketplace on a second machine and confirming the hook fires there. That is the spec's stated Phase C DoD and it needs a real second machine and a GitLab remote. Leave it for the user, with the exact commands in `plugin/README.md`.

## Still blocked

Same as Phase A and B. The plugin will happily generate copy against a glossary of three invented terms. Phase C makes the machinery reachable from natural language; it does not make the vocabulary real. That still needs the pilot repo paths.
