---
description: Run the Phase D delivery pipeline end to end -- open a run, ground a
  contract, generate and curate candidates, gate on kernel-owned evidence, and on
  QUALIFIED write the i18n files and hand off for a merge request. Never writes into
  `.wos/run/` directly; every artefact in that directory is written by the kernel, and
  the verdict is only worth trusting because of that.
argument-hint: "[path to copy-brief.json]"
---

> **Chạy kernel.** `wos` được đóng gói sẵn trong plugin này, không phải cài gì thêm.
> Mọi lệnh viết `wos …` bên dưới thực chất chạy là:
> `node "$CLAUDE_PLUGIN_ROOT/bin/cli.js" …`

This command orchestrates spec §8's delivery pipeline. Read spec §2 principle 1 and §4.5
before running this the first time -- everything below exists because the kernel, not you,
has to own every artefact the final verdict depends on.

## 0. The one rule that makes the verdict worth trusting

**Never write into `.wos/run/<id>/` yourself -- not with Write, not with Edit, not with a
Bash redirect or `sed -i`, regardless of how correct the content would be.** `writeOwned` is
the only thing that updates `manifest.json` in the same call that writes a file, and
`wos delivery validate` trusts `manifest.json`, never the mere presence of a file on disk. A
file you place there lands as `unknown`; a kernel file you edit lands as `tampered`. Either
one flips the verdict to a rejection, and there is no repair for it short of starting a fresh
run from a fresh brief -- you cannot patch your way out of having touched the run directory
once the kernel has recorded that you did.

Every command below that produces content -- candidates, curator findings -- writes to a
scratch file *outside* `.wos/run/` first (suggested: `.wos/copy-generate/<runId>/`, since
`.wos/` is already gitignored and disposable), then hands that path to `wos run submit`. The
kernel reads it, validates it, and writes it into the run itself. You never touch the run
directory's contents directly at any point in this flow.

## 1. Locate bindings and the brief

Expect `writing/bindings.jsonc` to already exist. If it doesn't, this product has never run
the corpus or lint tools, and Phase D's config (`keyNaming`, `evidenceRefPatterns`, budgets)
depends on it -- point the human at `/copy-learn` first rather than inventing bindings here.

Get the brief path from the argument, or ask the human for one. `copy-brief.json`'s
`product_truth` (what happened, the user's state, the recovery path) and `evidence_refs` are
facts about the product, not copy -- they come from the human or a ticket, never from you
guessing at what would make the brief pass validation. Inventing a plausible-sounding
`evidence_refs` entry to get past `BLOCKED_BY_EVIDENCE` faster defeats the entire reason that
condition exists.

Once you have a brief, validate its shape before doing anything else:

```
wos brief validate --bindings <bindings path> --brief <brief path>
```

Exit `2` here means the brief itself is malformed or an `evidence_refs` entry does not
resolve. Show the human the exact message. Do not guess a fix -- either a referenced file is
missing or an `evidenceRefPatterns` entry in `bindings.jsonc` doesn't match what the human
gave you, and only they (or the ticket system) know which.

## 2. Open the run

```
wos run start --bindings <bindings path> --brief <brief path>
```

This is the last point where nothing has been produced yet. It returns a `runId` derived from
the brief's own bytes (spec §4.5) -- record it, everything from here references it. From this
line forward, every artefact under `.wos/run/<runId>/` is kernel-written; see rule 0.

## 3. Ground the contract

Author `copy-contract.json` as a scratch file (`structure_contract`, `length_budget`, `tone`,
`glossary_version`, `locales`, `forbidden` -- spec §4.4). `brief_id` must equal the brief's
`id`. Draw the structure and tone from the brief's `component_type`/`surface` against
`writing/tone-matrix.jsonc`; draw the budget from `bindings.jsonc`'s `budgets` table or the
component-specific override. `glossary_version` here is informational for a human reader --
the kernel recomputes and compares its own value at `delivery validate` time and never reads
this field back (spec §4.4).

```
wos contract validate --bindings <bindings path> --brief <brief path> --contract <contract path>
```

## 4. Writer generates candidates

Invoke `@copy-writer` with the brief and contract. Its own instructions already have it call
`wos context` itself, scoped by the brief's `component_type` and `surface`, before drafting --
you do not need to fetch context on its behalf. Take the candidates it produces, write them to
a scratch file as a JSON array of `{ "locale": ..., "text": ... }` (no id -- the kernel derives
`<locale>-<position>` from position within the array, deterministically), then:

```
wos run submit --run <runId> --bindings <bindings path> --brief <brief path> \
  --contract <contract path> --candidates <candidates path>
```

This is the only point the writer's text formally enters the run. Never write the candidates
into `.wos/run/<runId>/candidates/` yourself to save a step -- submission is what makes the
manifest, and therefore the verdict, aware the file exists at all.

## 5. Lint the run, repair everything each round, cap at three rounds

```
wos lint --run <runId> --bindings <bindings path> --brief <brief path>
```

This writes `lint/<n>.json` into the run. On exit `1`, hand back **every** finding to
`@copy-writer` in one batch, not the worst one first -- v1's per-finding repair loop could
never converge with five findings and a three-round cap, and spec §4.5 requires fixing all of
them each round for exactly that reason. Have it revise and resubmit candidates (step 4 again,
same command -- a resubmission for a locale replaces that locale's file), then re-run
`wos lint --run`.

`repair_rounds` is the number of files under `lint/` -- the kernel counts them by reading the
directory; this command does not keep its own counter, and nothing you do here can make that
number read differently. **Stop after the third `lint --run` call if findings remain.** A
fourth round will not change the outcome: `wos delivery validate` rejects on `repair_rounds`
regardless of how clean the fourth round's output is, so spending it buys nothing. Report to
the human that repair did not converge in three rounds and stop here.

## 6. Budget check

```
wos budget check --run <runId> --bindings <bindings path> --brief <brief path> \
  --contract <contract path>
```

Writes `budget.json`. An overflow reported here is a copy problem, not a config problem -- send
it back to `@copy-writer` to shorten, same as a lint finding. **Any candidate text change
requires re-running `wos lint --run` before the next `budget check` or `delivery validate`**:
`delivery validate` checks that the latest lint report's recorded candidate hashes match what
is currently submitted, and a budget-only resubmission that skips relinting will fail that
condition even though the text itself may be fine. This still counts toward the three-round
cap in step 5 -- there is one repair budget for the whole run, not one per check.

## 7. Curator review

Once lint is clean and the budget check reports no overflow, invoke `@copy-curator`. Like the
writer, it pulls its own scoped context via `wos context`. Take its findings and write a
scratch JSON array of `{ "candidateId": ..., "severity": ..., "evidence": ..., "suggestion":
..., "status": "open" | "resolved" }`, then:

```
wos run submit --run <runId> --bindings <bindings path> --curator <curator findings path>
```

The kernel only ever counts `status` -- it never interprets `evidence` or `suggestion`, so
resolving a finding without changing text (the curator agrees, on discussion, that it was a
misread) just means resubmitting with `status: "resolved"`, no lint round spent. A finding
that names a real text problem goes back to `@copy-writer` -- same repair loop as step 5, same
shared three-round cap, because fixing it means resubmitting candidates and relinting.

## 8. Emit the verdict

```
wos delivery validate --run <runId> --bindings <bindings path> --brief <brief path> \
  --contract <contract path>
```

Read the emitted `qualification-record.json`'s `conditions` array directly -- report what it
says, do not summarize it into your own judgment call about whether the run "looks fine."

- **Exit `0`, `QUALIFIED`** -- continue to step 9.
- **`BLOCKED_BY_EVIDENCE`** -- stop. This is a missing-fact problem, not a copy-quality one; no
  amount of writer/curator looping fixes it. Tell the human exactly which condition failed and
  which file or evidence ref it checked (the condition's own `evidenceSource`), and stop --
  someone has to supply real evidence before this brief can proceed.
- **`DRAFT_WITH_CONCERNS`** -- report every condition where `ok` is `false`, verbatim: its id,
  its `evidenceSource`, and its `detail`. Do not paraphrase into a vaguer summary that drops
  which file backed the failure. Stop; do not silently start a fourth repair round to try
  again.

## 9. Ship: write the i18n files, then hand off for the MR

Only after `QUALIFIED`. For each candidate that is becoming a new i18n key, run:

```
wos key check --bindings <bindings path> --key <proposed key> --text <candidate text> \
  [--index <path to a built corpus index, if one exists for this product>]
```

so the naming convention and any near-duplicate existing string both get checked before the
key is final -- reusing an existing key beats adding a synonym. Then write the i18n files
through the normal editor (Write/Edit), following `bindings.jsonc`'s `i18n` glob and format.
**This step is outside `.wos/run/` entirely -- `writeOwned` has no role here**, because these
are the product's real i18n files, not run evidence.

Commit the changed i18n files on a new branch, push, and open the merge request through the
team's normal GitLab flow (the plugin does not itself hold GitLab credentials or an MCP
connection to do this on your behalf -- hand the branch to the human, or use whatever
GitLab CLI the repo already has configured, if any). The local `PostToolUse` hook (spec §5.3)
will warn on the edit; it is not the gate. CI re-running `wos lint` independently on the MR
(spec §3) is the actual enforcement point -- this run's `QUALIFIED` verdict is evidence for
the human reviewer, not a bypass of that gate, and CI is exactly what makes a forged or
never-actually-run verdict worthless (spec §4.5).

## 10. What this command does not do yet

- **No ledger write from this command.** `wos delivery validate` (step 8) already appends the
  receipt to `writing/memory.jsonl` itself, kernel-side, if `bindings.jsonc` has `ledger`
  configured (spec §7.1, task F1) -- this command does not need to, and must not, write a
  second one. `/copy-why` (task F2) is what reads it back later; `/copy-audit` (task F3)
  remains unbuilt.
- **No automatic evidence generation.** `BLOCKED_BY_EVIDENCE` always routes back to a human;
  this command has no path that manufactures evidence to get past it, on purpose.
