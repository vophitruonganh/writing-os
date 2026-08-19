---
description: Run the Phase A corpus workflow end to end -- build the index, generate the
  ratification report, and walk a human through turning proposed canonicals into draft
  glossary entries. Never writes a ratified glossary itself.
argument-hint: "[path to writing/bindings.jsonc, default writing/bindings.jsonc]"
---

> **Chạy kernel.** `wos` được đóng gói sẵn trong plugin này, không phải cài gì thêm.
> Mọi lệnh viết `wos …` bên dưới thực chất chạy là:
> `node "$CLAUDE_PLUGIN_ROOT/bin/cli.js" …`

This command exists because Phase A's own Definition of Done (spec §9) is a report a PO or
UX writer can ratify in one sitting, not a CLI incantation they have to remember. Everything
below is you running that workflow on their behalf and then getting out of the way for the
one part that is genuinely theirs: deciding what a term means.

## 1. Find or start `writing/bindings.jsonc`

Use the path given as an argument, or `writing/bindings.jsonc` in the current repo if none
was given. If it exists, read it and move to step 2.

If it does not exist, this product has never run the corpus tools before. Do not invent the
`i18n` glob, `locales`, or `budgets` fields to get moving faster -- a wrong glob does not
error, it just indexes the wrong files or nothing at all, and nobody notices until the report
comes back suspiciously empty or full of files that were never i18n sources. Ask the human,
one question at a time: which locales, where the i18n files live and in what format
(`flat-json` or `nested-json`, see spec §7.1's sample), and whether they already have
per-component budgets or want the spec's defaults (button 25, tooltip 80, push 120,
toast 90). Write `writing/bindings.jsonc` from their answers before continuing. Leave
`glossary.layers` empty for now -- step 5 explains why this command never adds to it.

## 2. Build the index

```
wos index build --bindings <bindings path> --out .wos/copy-learn/index.db
```

`.wos/` is already gitignored, so this database is disposable scratch space; rebuild it any
time the i18n files change rather than trying to keep it in sync incrementally.

## 3. Generate the report

```
wos index report --db .wos/copy-learn/index.db --bindings <bindings path> --format md
```

Show the human the whole rendered report, not just the section you are about to act on.
Phase A's DoD is that *this* document is ratifiable in one sitting -- the missing-locale,
missing-variable, and over-budget sections are real findings even though this command does
not turn them into glossary entries. They are Phase B's lint thresholds' business, and
Phase B already shipped the rules that read them; your job here is the glossary.

## 3b. Check the scale before starting any interview

Count the rows in "Exact duplicates" and the clusters in "Term variants to ratify" before you
ask the human a single question, and say both numbers out loud. Phase A's DoD is a report
ratifiable in one sitting; walking several hundred clusters one at a time is not a sitting, and
starting anyway is how this command turns into the multi-day slog it exists to prevent.

**Do the exact duplicates first, always.** They are already-identical strings under different
keys, so there is no canonical to choose and nothing to decide -- only keys to consolidate.
They need no interview at all: hand the human the table and move on. On the first real corpus
this tool ran against, that section alone covered 17% of the product's keys.

**Do not assume a higher `--threshold` will shrink the rest to a sitting.** It helps, then it
flattens, because what remains is genuinely-distinct wording rather than chaining artefacts.
Measured on a 3,024-string bilingual corpus:

| `--threshold` | clusters | oversized |
|---|---|---|
| 0.6 (default) | 206 | 13 |
| 0.7 | 133 | 0 |
| 0.8 | 99 | 0 |
| 0.9 | 60 | 0 |

Raising it to 0.7 does clear the oversized-cluster problem outright, which is worth doing. Past
that the curve barely moves, so if the count is still too large at 0.8, the answer is not a
higher number.

When the remaining count is larger than one sitting, offer the human a scope instead of a
threshold: the report's keys carry their feature prefix (`auth.*`, `billing.*`), so one session
can cover one area and finish it, rather than sampling the whole product and finishing nothing.
Let them pick the area. Do not pick it for them, and do not silently truncate the table to the
first N clusters -- a report that quietly drops findings is the thing the kernel refuses to do
anywhere else.

## 4. Walk the "Term variants to ratify" table with the human

Each cluster in that table is a group of strings the kernel judged similar by text
comparison, with the most-used variant proposed in bold. The kernel can measure similarity;
it cannot know what a cluster *means*, because that is a naming decision, not a
measurement -- the same reason spec principle 1 keeps the kernel out of the verdict tier
generally applies here to glossary ratification specifically. Assigning a term id yourself to
move faster would be making that call in the human's place with no evidence they'd endorse
it.

For each cluster, ask the human:

- Does the bold proposed canonical look right, or should a different variant in the cluster
  win instead?
- What term id names this concept? (`sign-out`, not `logout-button-text` -- the id names the
  concept the term stands for, so the same id can be reused across component types and
  locales the way `writing/glossary.jsonc`'s existing entries already are.)
- Which locale(s) does this decision cover? A cluster from one locale's variants does not
  imply the human has also decided the other locale's canonical.

Do not present all clusters at once and ask for a batch decision back -- a report with
several dozen clusters turns into exactly the multi-day slog Phase A's DoD exists to prevent
if the human has to hold all of them in their head at once. Go one at a time, or in small
groups the human explicitly asks to batch.

## 5. Record decisions as drafts, never as ratified entries

Write confirmed decisions to `writing/glossary-draft.jsonc`, a new file, as an array of
entries shaped like `writing/glossary.jsonc`'s layers (`id`, `canonical`, `forbidden`, `note`
-- see spec §4.4 and `src/glossary/types.ts`). Mark each entry's draft status in `note`, for
example `"note": "status: draft -- proposed by /copy-learn from the sign-out cluster, needs ratification"`,
the same status-in-prose convention spec §7.1 already uses for `soul.md`'s own draft/ratified
marker. There is no `status` field in the compiled schema to set instead --
`src/glossary/compile.ts` rejects any field it does not recognise by name, on purpose, so a
typo never compiles silently into an empty section. `note` is the field built for exactly
this kind of human-readable annotation.

**Never add `writing/glossary-draft.jsonc` to `bindings.jsonc`'s `glossary.layers`, and never
write these entries into a file that is already listed there.** Being listed in
`glossary.layers` is not a detail -- it is the literal mechanism by which `wos glossary
compile` and `term-lint` start treating a canonical as enforced. Wiring the draft file in is
the ratification act itself, and it belongs to the human, done deliberately, after they've
confirmed every entry -- not to this command, on their behalf, as a side effect of them
answering your questions.

## 6. Oversized clusters get a note, not a decision

If the report's "Clusters too large to ratify" section is non-empty, tell the human what it
means: these grew by chaining (A resembles B, B resembles C, but A and C may not resemble
each other -- spec §4.7), not by containing one real concept with many variants. Do not ask
the human to pick a canonical for one of these as if it were an ordinary cluster; that
canonical would be meaningless. Offer the two real options instead: re-run step 3 with a
higher `--threshold` to break the chain and see if it splits into ratifiable clusters, or
open the full JSON report (not the markdown one) and split the cluster by hand. Either way,
this is their call, not something to resolve by picking the biggest sub-group yourself.

## 7. End with an explicit list, not a summary

Close every run of this command with a plain list titled "Decisions needing you", covering
whatever is still open:

- Each cluster whose canonical or term id you did not get an explicit answer for yet.
- Each oversized cluster and the two options from step 6.
- A reminder that `writing/glossary-draft.jsonc` (if you wrote one) is not live yet, and the
  one remaining step -- adding it to `glossary.layers`, or merging its entries into a layer
  that already is -- is theirs to do once they're satisfied, not this command's to do for
  them.

If every cluster in the report was resolved and there is nothing left open, say that plainly
too. A run that produces no draft entries because the report had nothing to ratify is a
successful run, not an incomplete one.
