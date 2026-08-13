# empty-state

## Structure contract

```
["situation", "value_explanation", "primary_action"]
```

This is not spec-locked the way `error`'s contract is (spec §4.4 only shows
`error`'s array explicitly) -- treat it as the working contract for this
component type until Phase D's schema work either confirms or revises it.
It is designed on the same principle: a part exists because leaving it out
produces a specific, nameable failure, not because three parts is a rule of
thumb for structure.

- **`situation`** -- state plainly that there's nothing here yet. This
  sounds like it needs no explaining, which is exactly why it gets
  under-written; skipping it and going straight to `value_explanation`
  reads as a message that assumes the user already knows what screen
  they're looking at.
- **`value_explanation`** -- say why this space matters once it isn't
  empty. An empty state is frequently the *first* time a user sees this
  part of the product, so it is also the only chance to explain the value
  before the user decides on their own that the feature is broken, or not
  for them. Missing this part is the highest-cost gap for this pattern, the
  way missing `next_action` is for `error`.
- **`primary_action`** -- the one thing to do to stop the state being
  empty. Name the action, not a vague invitation -- "get started" tells the
  user nothing about what starting involves.

## Worked pair

Brief: a first-time user opens a saved-items list with nothing saved yet.
Saved items sync across the user's devices.

**EN**

> You haven't saved anything yet. Items you save here stay with you across
> every device, so you can pick up where you left off. Browse the catalog
> to save your first item.

**VI**

> Bạn chưa lưu món nào ở đây. Những gì bạn lưu sẽ đồng bộ trên mọi thiết
> bị, nên lúc nào cũng có thể xem lại. Hãy khám phá danh mục để lưu món đầu
> tiên.

The EN opens with what's missing ("you haven't saved anything"); the VI
opens the same way but doesn't carry over the EN's "yet," which has no
natural one-word Vietnamese equivalent that doesn't sound like a literal
substitution -- the VI conveys the same absence through "chưa" doing that
work inside the sentence instead of bolting a trailing word onto the end.

## Common mistake

Filling `situation` and stopping there: "Nothing here yet" with a button
labeled "Add item" satisfies `situation` and gestures at `primary_action`,
but skips `value_explanation` entirely. That reads as complete to a writer
who already knows why the feature matters, and reads as empty scaffolding
to a first-time user who doesn't.
