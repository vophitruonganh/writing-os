#!/bin/sh
# PostToolUse hook for Edit|Write (plugin/hooks/hooks.json). Reads the hook
# payload Claude Code writes to stdin, and when the edited file is an i18n
# source under the nearest writing/bindings.jsonc above it, runs `wos lint`
# scoped to that one file so the agent sees findings for the file it just
# touched, not a repeat of the whole corpus.
#
# This hook NEVER blocks. It always exits 0, even when wos lint reports
# error-severity findings or fails outright -- spec §3 / ADR 8 name CI as
# the single enforcement point, on purpose: a dev adds an i18n key mid
# thought constantly, and a hook that can return non-zero here gets this
# plugin uninstalled inside a week instead of making anyone fix a rule.
# Do not "fix" this exit code without re-reading that ADR first.
#
# POSIX sh only -- this runs on whatever shell the developer's machine has,
# not necessarily bash. No jq: the one bit of real JSON parsing (pulling
# tool_input.file_path out of the hook payload) goes through `node -e`,
# which is already a hard dependency of the kernel this hook calls.

# WOS_BIN is the command prefix that invokes the kernel, everything before
# the "lint" subcommand -- overridable so this repo's own test suite (which
# *is* the wos package, not a consumer of it) can point the hook at
# `node src/cli.ts` the same way CLAUDE.md's manual-smoke section does,
# instead of requiring a real `npm ci`-installed `wos` binary. In a real
# product repo the default resolves the dependency npm ci already installed;
# --no-install keeps that resolution offline so an edit-time hook can never
# quietly trigger a network install.
WOS_BIN="${WOS_BIN:-node ${CLAUDE_PLUGIN_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}/bin/cli.js}"

# Deliberately not `set -e`: wos lint's own exit codes (1 = findings, 2 =
# invalid input) are expected control flow here, not failures to abort on.
set -u

# process.stdin below reads whatever is attached to this script's own
# stdin -- the hook payload Claude Code piped in -- so no separate `cat`
# capture is needed. Every failure mode (empty input, truncated JSON,
# missing fields) is caught inside the script and resolves to printing
# nothing, so a malformed payload can never make this exit non-zero via an
# uncaught node exception (required test 5).
file_path=$(node -e '
  let data = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { data += chunk; });
  process.stdin.on("end", () => {
    try {
      const parsed = JSON.parse(data);
      const path = parsed && parsed.tool_input && parsed.tool_input.file_path;
      if (typeof path === "string" && path.length > 0) process.stdout.write(path);
    } catch {
      // Malformed stdin: print nothing. The empty-check below exits 0.
    }
  });
' 2>/dev/null)

if [ -z "$file_path" ]; then
  exit 0
fi

# Walk up from the edited file to the nearest writing/bindings.jsonc, the
# same resolution a developer would do by hand -- a monorepo can hold
# several products' writing/ directories, and the hook must scope to the
# one that actually owns the file just edited, not the first one on disk.
dir=$(dirname "$file_path")
bindings=""
while true; do
  candidate="$dir/writing/bindings.jsonc"
  if [ -f "$candidate" ]; then
    bindings="$candidate"
    break
  fi
  parent=$(dirname "$dir")
  if [ "$parent" = "$dir" ]; then
    break
  fi
  dir="$parent"
done

if [ -z "$bindings" ]; then
  exit 0
fi

# `wos lint --file` already validates the path against the bindings' i18n
# globs (src/lint/run.ts's isI18nFile) and exits 2 with no findings when it
# does not match. Reusing that check here, instead of re-parsing JSONC and
# re-walking glob patterns in POSIX sh, keeps exactly one place in the
# whole system that knows what an i18n source path looks like -- a second,
# hand-rolled copy in shell is exactly the "multiple authorities for one
# value" failure mode the rest of this codebase avoids everywhere else.
# $WOS_BIN is intentionally unquoted: it is a command prefix that may be
# more than one word ("npx --no-install wos" or, in tests, "node
# src/cli.ts"), and each word must reach `wos lint` as a separate argument.
output=$($WOS_BIN lint --bindings "$bindings" --file "$file_path" 2>/dev/null)
status=$?

# status 0 (clean) or 1 (error-severity findings survived) both carry a
# real envelope worth showing the agent. status 2 covers everything else
# InputError raises here -- most often "not an i18n file" for this fixture,
# but also a malformed bindings.jsonc -- and this hook is a warning surface,
# not a diagnostic tool, so it stays silent on that path and leaves real
# bindings problems for CI to surface loudly.
if [ "$status" -eq 0 ] || [ "$status" -eq 1 ]; then
  printf '%s\n' "$output"
fi

exit 0
