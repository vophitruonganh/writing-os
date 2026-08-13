---
name: style-vi
description: Vietnamese UI copy conventions for this product, and why
  judging whether a Vietnamese candidate reads as natively written is
  entirely a human/curator job right now, with no kernel rule behind it.
  Load this alongside copy-patterns when drafting or judging the
  Vietnamese candidate for any component type.
---

Read this whole file before writing or judging Vietnamese copy, not just
the section with a heading that looks relevant. The single most important
fact in it is the one in the next paragraph, and it changes how much weight
your own judgment has to carry.

## There is no `style/vi/no-word-by-word` rule

Spec §4.3 names `style/vi/no-word-by-word` as a candidate rule -- a
heuristic that would flag Vietnamese calqued from English structure. It
does not exist in this kernel yet, and per spec §11 it is required to enter
at `warn` severity, only after its calque list has been measured for false
positives against a real corpus. Neither of those has happened. `wos lint`
will not catch word-by-word Vietnamese today, on any candidate, at any
severity.

That means judging whether a Vietnamese candidate reads as natively written
is, right now, entirely your job if you are the curator, and entirely your
discipline if you are the writer. Do not treat the rule's absence as
evidence that word-by-word translation isn't a real problem in this
product's copy -- it is spec principle 3's stated hardest case (§11: "the
rule most likely to cost trust if it's wrong"), which is exactly why it
hasn't shipped carelessly. The gap is temporary and known, not a signal
that this dimension doesn't matter yet.

This skill is not a substitute rule list either. Spec principle 3 is
explicit: a standard that exists only in prose is not a standard, it's a
suggestion nobody can point to when a candidate slips through. The
paragraphs below are judgment aids for a human reader, not a checklist a
future lint rule will encode verbatim -- when `style/vi/no-word-by-word`
does ship, it will be built from a calque list measured against this
product's real corpus (spec §4.3), which may look nothing like the examples
here.

## What a calque looks like, versus native phrasing

A calque is Vietnamese built by mapping an English sentence's words and
structure across one at a time, instead of starting from what a Vietnamese
sentence about the same situation would naturally be. It is usually still
grammatical, which is exactly why it's hard to catch without deliberately
reading for it.

Signs worth checking a candidate against:

- **A pronoun subject carried over where Vietnamese UI copy usually drops
  it.** "We couldn't reach the server" calqued as "Chúng tôi không thể kết
  nối máy chủ" keeps a subject Vietnamese error copy doesn't need --
  compare `copy-patterns/references/error.md`'s worked pair, which opens
  with the event ("Kết nối ... bị gián đoạn") rather than an actor.
- **English's linking words doing work Vietnamese expresses differently.**
  "in order to," "so that," "as a result of" each have a literal Vietnamese
  gloss, and every one of those glosses reads stiffer in UI copy than the
  more compact Vietnamese phrasing a native writer would reach for instead.
- **A sentence that only parses correctly if you mentally reconstruct the
  English original.** If reading the Vietnamese candidate out loud requires
  translating it back to English to understand why it's phrased that way,
  it was written backward from English, and a native reader will feel that
  even without being able to name what's off.
- **Length and rhythm mirroring the English candidate almost clause for
  clause.** Two locales built independently from the same brief (see
  `copy-writer`'s instructions on why locales are drafted separately, not
  translated) will sometimes land on similar lengths by coincidence, but a
  Vietnamese candidate that mirrors the English sentence's clause breaks
  exactly is a strong sign one was translated from the other rather than
  each written from the brief.

None of these are mechanical tests. They're the kind of thing a native
Vietnamese reader notices in under a second and a non-native reader can
miss entirely even after study -- which is the real argument for why this
has to stay a human/curator judgment call rather than something delegated
to instructions alone, lint rule or no lint rule.

## When you find one

Per `copy-curator`'s instructions: say so explicitly in the finding, and
describe what native phrasing would look like instead of only lowering a
severity. "Reads as translated" without an example of the alternative
teaches the writer nothing about what to change next time -- and there is
no rule output to point to instead, so the finding's own wording is the
only artifact that carries the correction forward.
