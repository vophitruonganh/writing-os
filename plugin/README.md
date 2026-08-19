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

`make bundle` rebuilds `bin/` from `src/`. Two tests in `tests/plugin-structure.test.ts` stop
that copy going stale: one asserts the bundled kernel dispatches every command `src/cli.ts`
does, the other asserts nothing in `bin/` imports outside `node:`. A forgotten `make bundle`
fails the suite here rather than failing in a user's editor later.

## Install from the marketplace

This repository's `marketplace/` directory is the plugin marketplace, and
[`marketplace/.claude-plugin/marketplace.json`](../marketplace/.claude-plugin/marketplace.json)
now points at the real remote, so no edit is needed before installing:

```bash
/plugin marketplace add https://github.com/vophitruonganh/writing-os.git
/plugin install writing-os@writing-os-marketplace
/reload-plugins   # only if the install summary asks for it
```

The repository is public, so `/plugin marketplace add` needs no authentication. That makes
installing easy and makes `marketplace/`'s own description ("private marketplace") inaccurate --
reconcile the two if the repo ever goes private.

**Manual verification, not automatable from this repo:** install the plugin from the marketplace
on a second machine and confirm the `PostToolUse` hook fires on an i18n file edit there. That is
the spec's stated Phase C Definition of Done; the remote now exists, the second machine still has
to be a real one.

## Why the plugin references the kernel via `git-subdir`, not a relative path

`marketplace.json` lives at `marketplace/.claude-plugin/marketplace.json`, so the marketplace
root — the directory Claude Code resolves relative plugin sources against — is `marketplace/`,
not the repository root. A relative source can't reach `plugin/`, which sits outside that root as
a sibling directory, and the plugin sources reference documents this explicitly: relative paths
must start with `./` and must not traverse outside the marketplace root via `../`. The
`git-subdir` source type is built for exactly this shape — a marketplace and the plugin(s) it
lists living in the same repository, with the plugin outside the marketplace root — so the
marketplace entry above uses it instead.
