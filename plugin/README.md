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
- `commands/copy-learn.md` — the brownfield glossary-ratification workflow

`tests/plugin-structure.test.ts` at the repo root gates every one of these against the shape
Claude Code actually requires (component directories at `plugin/`, never nested inside
`.claude-plugin/`; agent frontmatter without `hooks`/`mcpServers`/`permissionMode`; every hook
script path prefixed with `${CLAUDE_PLUGIN_ROOT}`). The agent, skill, and command sets, and the
`copy-patterns` reference files, are pinned to an exact expected list rather than just checked
for shape — deleting a file out of this directory fails the suite instead of silently shrinking
the plugin, and adding one requires updating that list in the same commit.

## Prerequisite: the `wos` kernel must be resolvable

Neither the agents nor the hook work from a bare `/plugin install` in a repo that doesn't also
have this kernel available. The hook shells out to `npx --no-install wos` (see
`lint-if-i18n.sh`), and both `copy-writer.md` and `copy-curator.md` shell out to `wos context`
directly. The consuming repo needs `wos` installed as a dependency (so `npx --no-install`
resolves it) before either the hook or the agents will do anything but fail.

## Install from the marketplace

This repository's `marketplace/` directory is a private plugin marketplace. Once this repo has a
real self-hosted GitLab remote, replace the placeholder URL in
[`marketplace/.claude-plugin/marketplace.json`](../marketplace/.claude-plugin/marketplace.json)
(`https://gitlab.example.com/your-group/writing-os.git`) with that remote, then:

```bash
/plugin marketplace add https://<your-gitlab-host>/<your-group>/writing-os.git
/plugin install writing-os@writing-os-marketplace
/reload-plugins   # only if the install summary asks for it
```

**Manual verification, not automatable from this repo:** install the plugin from the marketplace
on a second machine and confirm the `PostToolUse` hook fires on an i18n file edit there. That is
the spec's stated Phase C Definition of Done and needs a real second machine plus a real GitLab
remote — neither exists inside this development environment.

## Why the plugin references the kernel via `git-subdir`, not a relative path

`marketplace.json` lives at `marketplace/.claude-plugin/marketplace.json`, so the marketplace
root — the directory Claude Code resolves relative plugin sources against — is `marketplace/`,
not the repository root. A relative source can't reach `plugin/`, which sits outside that root as
a sibling directory, and the plugin sources reference documents this explicitly: relative paths
must start with `./` and must not traverse outside the marketplace root via `../`. The
`git-subdir` source type is built for exactly this shape — a marketplace and the plugin(s) it
lists living in the same repository, with the plugin outside the marketplace root — so the
marketplace entry above uses it instead.
