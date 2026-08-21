# writing-os plugin

A Claude Code plugin that puts the `wos` kernel behind natural language: a writer agent and a
curator agent that never edit text, copy pattern and per-locale style skills, and a warning-only
edit hook that shells out to `wos lint`. The kernel makes every gating decision; this plugin is
data and glue, nothing more. See [`writing-os-build-spec.md`](../writing-os-build-spec.md)
section 5 for the architecture this follows.

## What ships here

Phase C is complete. This directory holds:

- `agents/copy-writer.md`, `agents/copy-curator.md` — the two agents, mechanically separated
  (the curator declares `disallowedTools: Write, Edit, NotebookEdit` and cannot touch copy)
- `skills/copy-patterns/`, `skills/style-en/`, `skills/style-vi/` — pattern references and
  per-locale conventions the linter cannot check
- `hooks/hooks.json`, `scripts/lint-if-i18n.sh` — the `PostToolUse` edit hook
- `commands/` — `copy-learn`, `copy-generate`, `copy-audit`, `copy-why`
- `bin/` — the compiled kernel, shipped with the plugin so there is nothing else to install

`tests/plugin-structure.test.ts` at the repo root gates every one of these against the shape
Claude Code actually requires (component directories at `plugin/`, never nested inside
`.claude-plugin/`; agent frontmatter without `hooks`/`mcpServers`/`permissionMode`; every hook
script path prefixed with `${CLAUDE_PLUGIN_ROOT}`). The agent, skill, and command sets, and the
`copy-patterns` reference files, are pinned to an exact expected list rather than just checked
for shape — deleting a file out of this directory fails the suite instead of silently shrinking
the plugin, and adding one requires updating that list in the same commit.

## The kernel ships inside this plugin

There is nothing to install alongside it. `bin/` holds the compiled kernel, and every command,
agent and the edit hook invoke it as `node "$CLAUDE_PLUGIN_ROOT/bin/cli.js"`. This is only
possible because the kernel has zero runtime dependencies (spec principle 7): the whole thing is
a tree of `.js` files importing nothing but `node:` builtins, so bundling it pulls in no
`node_modules` and no install step. It needs Node 24 or newer, the same as the kernel itself.

`package.json` here exists for exactly one reason: it declares `"type": "module"` so Node
resolves the bundled `.js` files as ESM. Node only sniffs a file for ESM syntax when no
`package.json` sits above it; Claude Code installs plugins under `~/.claude/`, whose own
manifest says `"type": "commonjs"`, so without this file the kernel fails on its first
`import` on every real install while passing every check runnable from this repo.

`make bundle` rebuilds `bin/` from `src/`. Two tests in `tests/plugin-structure.test.ts` stop
that copy going stale: one asserts the bundled kernel dispatches every command `src/cli.ts`
does, the other asserts nothing in `bin/` imports outside `node:`. A forgotten `make bundle`
fails the suite here rather than failing in a user's editor later.

## Install from the marketplace

The marketplace manifest is [`.claude-plugin/marketplace.json`](../.claude-plugin/marketplace.json)
at the repository root, which is where `/plugin marketplace add` looks:

```bash
/plugin marketplace add https://github.com/vophitruonganh/writing-os.git
/plugin install writing-os@writing-os-marketplace
/reload-plugins   # only if the install summary asks for it
```

The repository is public, so `/plugin marketplace add` needs no authentication.

**Manual verification, not automatable from this repo:** install the plugin from the marketplace
on a second machine and confirm the `PostToolUse` hook fires on an i18n file edit there. That is
the spec's stated Phase C Definition of Done; the remote now exists, the second machine still has
to be a real one.

## Why the manifest sits at the repository root

It used to live at `marketplace/.claude-plugin/marketplace.json`, and that was wrong in a way no
test caught: `/plugin marketplace add <git-url>` clones the repo and looks for
`.claude-plugin/marketplace.json` **at the top of the clone**. A manifest one directory down is
not found at all, so the add fails outright — the plugin was never installable by the commands
this repo told people to run, and nobody noticed because installing was the one step that could
only be checked on a second machine.

Moving it up also dissolves the reason the entry used a `git-subdir` source. The marketplace root
is now the repository root, `plugin/` lives inside it, and a relative source is legal — it must
start with `./` and must not escape the root with `../`, and `./plugin` does neither. That reuses
the tree Claude Code has already cloned instead of cloning the same repository a second time to
reach a subdirectory of itself.
