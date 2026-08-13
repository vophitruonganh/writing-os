---
name: style-en
description: English UI copy conventions for this product -- register,
  contractions, and how to phrase a next action. Load this alongside
  copy-patterns when drafting or judging the English candidate for any
  component type.
---

Two English conventions already have a kernel rule behind them:
`style/en/sentence-case-button` and `style/en/punctuation-button` --
button labels use sentence case, and don't end in a period. `wos lint`
catches both; a candidate that violates either is a lint finding before it
ever reaches the curator, so there's nothing more to say about them here
beyond "write buttons that way and the linter will confirm it, not you."

Everything below this line is **not** enforced by the kernel. It matters
just as much to whether a candidate is good, but nobody can point at a rule
id and a fixture to prove a violation the way `sentence-case-button` can --
which means it depends on you applying it while drafting, and on the
curator catching it if you don't. Do not read the absence of a rule as
absence of a standard.

## Register

This product's register comes from the tone entry the context packet
resolves for the component type and context in the brief -- `calm-direct`
for an error, `confident` for a cta, and so on per `writing/tone-matrix.jsonc`.
Register is not a global "sound friendly" setting applied uniformly; a
calm-direct error and a confident cta should not read like they were
written by the same voice turned up or down, they should read like two
different jobs done well. If the packet's tone entry came back `null`
because this context has no tone-matrix entry yet, that's a signal to flag
in the candidate handoff, not a license to default to whatever register
feels natural.

## Contractions

Use them. "Don't" and "can't" read as direct and conversational; "do not"
and "cannot" in the same sentence read as formal in a way this product's
voice charter (`writing/soul.md`) generally doesn't ask for. The exception
is a `reassurance` part in an error contract about something serious --
data loss, a failed charge -- where the extra half-beat of "cannot" can be
the right amount of weight. Match the register the tone entry names; don't
default one way or the other without checking it.

## Phrasing a next action

The weakest EN copy in this product's history hasn't been ungrammatical, it
has been vague at the exact point where the user needed a decision made
for them: "please try again," "check your settings," "contact support."
Each of those is a category of action, not an action. Name the specific
thing: "Try again," "Check your payment method," "Contact support at
[address]." A next action a user can act on within one read is the bar;
"cannot be actioned without more thought" is the failure this section
exists to prevent, and it is exactly the gap `copy-patterns/references/error.md`
calls the highest-cost missing part of that contract.

## What this skill does not cover

Vietnamese has its own conventions and its own risks -- see `style-vi`,
which is not a translation of this file's structure into another language,
because the risks aren't the same risks.
