---
description: Audit a product's current copy state -- run `wos lint`, `wos index report`,
  and `wos baseline status`, then summarise what a human should act on -- new violations,
  drift clusters awaiting ratification, and how much baseline slack can be pruned for free.
  Reports only; never edits copy, glossary, or baseline files.
argument-hint: "[path to writing/bindings.jsonc, default writing/bindings.jsonc]"
---

> **Chạy kernel.** `wos` được đóng gói sẵn trong plugin này, không phải cài gì thêm.
> Mọi lệnh viết `wos …` bên dưới thực chất chạy là:
> `node "$CLAUDE_PLUGIN_ROOT/bin/cli.js" …`

This command answers "where does this product's copy stand today?" by running three
kernel commands that already exist and already produce this data -- `wos lint`,
`wos index report`, `wos baseline status` -- and turning their output into one summary a
human can act on. It never fixes anything itself. If the answer to "what should happen next"
is "edit a file," that edit belongs to a human, to `/copy-learn` (glossary ratification), or
to a fresh `/copy-generate` delivery -- never to this command reaching for Write or Edit.

## 1. Find bindings

Use the path given as an argument, or `writing/bindings.jsonc` in the current repo if none
was given. If it does not exist, this product has never run the corpus or lint tools -- say
so and point the human at `/copy-learn`, which walks through creating it. Do not invent
`i18n` globs, `locales`, or `budgets` to keep going; a wrong glob does not error, it silently
indexes nothing or the wrong files, and every section below would report a false clean state.

## 2. New violations -- `wos lint`

```
wos lint --bindings <bindings path>
```

This runs the full corpus, unfiltered by any baseline, so its exit code alone is not what
this command reports on -- a product that has never called `wos baseline write` is expected
to still have plenty of `error`-severity findings if the corpus is dirty (spec §4.6: the
baseline only exists for **brownfield** products, and a product may legitimately have none).
Read `data.findings` from the JSON envelope and group by `severity`, then by `rule`. Report:

- Count of `error`-severity findings, since those are what would gate a job that runs this
  same command without `--baseline` (spec §4.2). If this product's CI job runs with
  `--baseline` (step 4 tells you whether one exists), say so explicitly -- an `error` count
  here is not automatically what would fail CI once step 4's baseline is subtracted out.
- Count of `warn`-severity findings, per rule -- these never gate but are real signal,
  especially `style/vi/no-word-by-word`, which spec §11 names as the rule most likely to
  need human judgment before anyone considers promoting it to `error`.
- For each rule with findings, one representative example (file, key, message) rather than
  the whole list -- this command summarises, it does not dump the raw envelope at the human.

## 3. Drift clusters awaiting ratification -- `wos index report`

This needs an index. If `.wos/copy-audit/index.db` already exists and the human has not said
the i18n files changed, reuse it -- rebuilding is cheap but not free, and this command runs
repeatedly as a status check, not once like `/copy-learn`'s onboarding flow. Otherwise (or if
asked to refresh):

```
wos index build --bindings <bindings path> --out .wos/copy-audit/index.db
wos index report --db .wos/copy-audit/index.db --bindings <bindings path> --format md
```

`.wos/` is already gitignored -- this database is disposable scratch space, not a store this
command is responsible for keeping in sync incrementally.

From the rendered report, pull out and report:

- How many near-duplicate clusters are waiting -- these are the same "term variants to
  ratify" table `/copy-learn` walks a human through one at a time. This command does not
  walk the human through ratifying them; it only says how many are outstanding, so someone
  can decide whether it is worth a `/copy-learn` session.
- How many clusters were too large to ratify (spec §4.7's transitive-chaining note) --
  informational, since ratifying one of these requires re-running with a higher
  `--threshold` or splitting by hand, not a decision this command can make.
- Counts for missing-locale keys, missing-variable keys, and length outliers -- each is a
  distinct problem class in the report; do not collapse them into one number, since the fix
  for each is different (add a translation, add a variable, shorten copy or raise the
  budget).

## 4. Baseline slack -- `wos baseline status`

Look for a baseline path. Bindings does not name one directly (spec §7.1's tree shows
`lint-baseline.json` living at the project store's conventional path,
`writing/lint-baseline.json`, only for brownfield products per spec §9 Phase E). Check that
conventional path first; if the human named a different one as part of the argument or told
you where it lives, use that instead. If no baseline file exists anywhere findable, say
plainly that this product has no baseline (expected for greenfield products gating at
`error` directly, spec ADR 9) and skip this section -- do not treat a missing baseline as an
error, since most products will not have one.

If a baseline exists:

```
wos baseline status --bindings <bindings path> --baseline <baseline path>
```

Report `data.entries` (total baseline size), `data.stale` (entries that no longer match any
live finding -- spec §4.6: the string was deleted, or its text changed enough to change the
hash key), and the per-rule breakdown in `data.byRule`. Frame the stale count as free slack:
every stale entry can be dropped by `wos baseline write --prune --bindings <bindings path>
--baseline <baseline path> --out <baseline path>` without re-introducing a single violation
the baseline has not already seen, because prune only ever removes entries that no longer
match anything live (spec §4.6). Name the `--prune` invocation for the human to run; do not
run it yourself -- pruning a baseline changes a file this command's job is only to describe,
not to write.

## 5. Close with one summary, ranked by what needs a human first

End every run with a short list, in this order:

1. **New `error`-severity findings** (step 2) -- these already gate or would gate CI; put
   them first.
2. **Drift clusters awaiting ratification** (step 3) -- these need a `/copy-learn` session,
   not a code fix.
3. **Baseline slack available to prune** (step 4) -- free cleanup, lowest urgency, but worth
   naming so the ratchet does not just grow forever (spec §4.6's amnesty warning).

If a section found nothing to report, say so plainly rather than omitting it -- a clean
`wos lint` run is itself useful information, not something to skip past silently. This
command never opens a file to fix what it found; it only tells the human where to look next.
