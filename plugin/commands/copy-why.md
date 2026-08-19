---
description: Answer "why is this the wording?" from two kernel-owned sources -- glossary
  provenance (which layer supplied a canonical, from `wos glossary compile`) and the decision
  ledger (which deliveries a brief went through and what verdict each reached, from
  `writing/memory.jsonl`). Says plainly when a source has no entry rather than guessing.
argument-hint: "<glossary term id, or brief id, or run id> [path to bindings.jsonc, default writing/bindings.jsonc]"
---

> **Chạy kernel.** `wos` được đóng gói sẵn trong plugin này, không phải cài gì thêm.
> Mọi lệnh viết `wos …` bên dưới thực chất chạy là:
> `node "$CLAUDE_PLUGIN_ROOT/bin/cli.js" …`

This command is read-only. It never edits `writing/glossary*.jsonc` or `writing/memory.jsonl`
-- if the human's real question is "this should change," that is `/copy-learn` (for the
glossary) or a fresh `/copy-generate` (for a delivery), not this one. Its only job is to trace
an answer back to a record the kernel wrote, and to say so plainly when no such record exists,
rather than reconstructing a plausible-sounding reason from memory. Spec §7.1 and §4.5 are the
two artefacts this command reads; skim them if the shapes below are unfamiliar.

## 1. Two sources, two different keys -- this command does not bridge them

Glossary provenance is keyed by **glossary term id** (`writing/glossary.jsonc`'s `id` field).
The decision ledger is keyed by **`briefId`** (and, per receipt, a `runId`). Nothing in the
kernel links the two: a ledger receipt (`src/delivery/ledger.ts`) carries `glossaryHash` -- a
hash of the *whole* compiled glossary at that delivery -- not which term ids the candidates
actually used. Do not paper over this by guessing which deliveries "probably" touched a term.
If the human wants both halves of the answer for one term, they need to give you both a term id
and a brief/run id; asking for the second one is a fine thing to do here.

Given the argument, try each lookup below in order and answer from whichever source actually
has an entry for it. Report every source you found something in, not just the first match --
a term id and a brief id are different vocabularies, so an argument matching one does not rule
out also trying the other if the human gave you more than one identifier.

## 2. If the argument is copy text, not an id

Someone will paste the rendered string ("Đăng xuất", "Sign out") instead of a term id. Do not
guess a term id from it. Compile the glossary (step 3's command) and search every `canonical.*`
value across all terms for an exact match:

- Exactly one term matches → use that term's `id` for step 3, and tell the human which id you
  resolved it to, so they can correct you if it's the wrong concept.
- Zero or more than one term matches → stop and ask which term id they meant, showing the
  candidates if there is more than one. A silent pick between two plausible terms is exactly
  the kind of invented answer this command exists to avoid.

## 3. Glossary provenance -- "which layer decided this canonical?"

```
wos glossary compile --bindings <bindings path>
```

Read the envelope's `data.glossary.terms`, and find the entry whose `id` equals the resolved
term id. No match: state plainly "no glossary term named `<id>`" and move on to step 4 -- do
not widen the search into a fuzzy guess.

If found, report per locale present in `canonical`:

- The canonical text, and the layer that supplied it: `provenance["canonical.<locale>"]`. That
  value is a path from `bindings.jsonc`'s `glossary.layers` list -- open it if the human wants
  to see the line itself, since a layer file may carry a comment explaining the choice that
  `provenance` itself cannot (it only names the file, not the author's reasoning).
- Any `forbidden.<locale>` variants and their own `provenance["forbidden.<locale>"]` -- the
  negative half of "why this wording": what it was deliberately chosen over.
- `note`, if non-empty, and `provenance.note` -- often the most direct answer, especially for
  a term still carrying `/copy-learn`'s draft-status convention (spec §7.1) in its text.

This is the full answer provenance can give: which layer, not why that layer's author chose it.
Point at the source line; do not narrate a rationale the file itself does not contain.

## 4. Ledger -- "which deliveries touched this brief, and what happened?"

Read `<bindings path>`'s `ledger` field yourself (there is no CLI command that surfaces it).
Absent or `null` means this product has never turned the ledger on -- say so plainly (spec
§7.1's "absent means not configured" contract, same as `soul`/`toneMatrix`) and stop; there is
nothing to read. Otherwise the path is relative to the bindings root (the directory containing
`writing/`, i.e. one level above `writing/bindings.jsonc`).

The file is plain JSONL, one receipt object per line, in append order -- there is no timestamp
field to sort by; order in the file *is* chronological order (spec §7.1, same "no `Date.now()`"
invariant as run ids). Read it directly. If a line fails to parse as JSON, say so by line
number and stop reading further lines from that file rather than skipping past a line you
cannot trust -- `src/delivery/ledger.ts`'s own reader (`readLedger`) treats a malformed line
the same way, for the same reason: a ledger that is only partly trustworthy is not trustworthy.

Filter to receipts whose `briefId` **or** `runId` equals the argument -- exact match only, no
fuzzy matching an id that merely looks similar. For each match, report in file order:

- `runId` and `verdict`.
- If `verdict` is not `QUALIFIED`: `failedConditions`, verbatim, as condition ids -- do not
  paraphrase into a vaguer summary (the same rule `/copy-generate` step 8 follows when it
  reads a live qualification record).
- `glossaryHash`, and whether it matches the glossary's *current* hash -- recompile with step
  3's command and compare `data.glossary.hash`. A mismatch means the glossary has drifted
  since this delivery ran; that drift, not a text change, may be the real answer to "why does
  this look different now."
- `priorSessions` -- how many earlier deliveries of the same brief the kernel had already
  counted at that point (spec §4.5's repair-cap information field; it never gated this
  delivery's verdict, and it should not be read as if it had).

If the file exists, is configured, and parses cleanly, but has zero receipts matching the
argument, say that plainly too: "no ledger entries for `<id>`" is a real, useful answer -- not
a failure to find one -- distinct from "the ledger is not configured for this product" (step 4,
first paragraph) and from "the ledger file is corrupted at line N" (previous paragraph). Keep
these three outcomes distinguishable in what you tell the human; collapsing them into one
generic "nothing found" throws away information the human needs to know what to do next.

## 5. When neither source has an answer

State each miss in its own sentence: "no glossary term named `<id>`", and/or one of the three
ledger outcomes from step 4. Do not offer a guess dressed up as an answer, and do not fall back
on your own model-level reasoning about why the wording might be what it is -- a `/copy-why`
that invents a rationale is worse than one that says it does not know, because from outside the
two look identical until someone checks.
