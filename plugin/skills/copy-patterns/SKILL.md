---
name: copy-patterns
description: Structure contracts for the four UI copy component types this
  product writes most often -- error, empty-state, cta, confirmation-dialog.
  Load this before drafting any candidate so the pieces you write map onto
  what copy-contract.json will require in Phase D, not onto a structure you
  improvised for this one string.
---

A structure contract is the list of parts a piece of copy for a given
component type must fill, in order. It exists because "write a good error
message" is not a spec a linter or a curator can check against, but "does
this candidate have a `what_happened`, a `reassurance`, and a `next_action`"
is. Phase D's `copy-contract.json` will carry exactly this kind of list per
component type (spec §4.4); these references are where that list lives
today, before the schema exists to enforce it mechanically. Treat the
contract as load-bearing now, not as a preview of a rule that will start
mattering later -- the curator judges candidates against it in the meantime,
by hand.

## Why four patterns, and why these four

Spec §5.1 names these as the first pattern set because they cover the bulk
of what a writer is asked for day to day, and because they sit at different
points on the same axis: how much can go wrong if a part is missing.

- **[error](references/error.md)** -- the highest cost of a missing part.
  Skip `next_action` and the user is stuck with no path forward, not just
  reading worse copy.
- **[empty-state](references/empty-state.md)** -- easy to under-write
  because "nothing here yet" feels like it needs no explanation, but a
  first-time empty state is the only chance to explain *why* before the
  user decides the feature is broken or not for them.
- **[cta](references/cta.md)** -- the shortest surface, and the one where
  "just write a good verb" hides the most disagreement about what the
  control actually does.
- **[confirmation-dialog](references/confirmation-dialog.md)** -- the one
  where getting the structure wrong is not just worse copy, it is a user
  confirming an action they didn't understand.

## How to use a reference while drafting

1. Open the reference for the component type in the brief. Do not guess the
   structure from a similar string you remember writing elsewhere --
   product truth and tone context both change what belongs in each part,
   even when the shape stays the same.
2. Fill every part the contract lists. A candidate missing a part is not a
   faster candidate to hand to the curator; it is a finding the curator now
   has to spend a review cycle naming instead of judging the copy that *is*
   there.
3. Write the parts as one coherent sentence or short passage per locale, not
   as labeled fields concatenated together -- the structure contract shapes
   what you write, it is not the literal output shown to a user.
4. Check the worked EN/VI pair in the reference. It exists to show two
   independently-written locales that fill the same structure differently,
   not two locales that are translations of each other -- see `style-vi`
   for why translating between them is exactly the failure mode this
   guards against.

## What this skill does not cover

These references describe structure -- which parts, in what order, for what
reason. They do not cover register, punctuation, or how natural a sentence
reads in a given locale; that is `style-en` and `style-vi`. A candidate can
satisfy every part of a structure contract and still read as stiff,
translated, or tonally wrong -- structure is necessary, not sufficient.
