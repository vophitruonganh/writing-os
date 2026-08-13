# cta

## Structure contract

```
["action"]
```

`cta` is the one component type in this skill with a single-part contract,
and that is a deliberate answer, not a gap. A call-to-action is a control
label, not a passage -- there is no `reassurance` or `next_action` to add
because the whole string *is* the next action. Treating a one-part contract
as unfinished and padding it toward "error"'s three parts is itself the
mistake to avoid here: a button that reads "Add to cart -- it only takes a
second" has smuggled a second, unnecessary part into a component type built
to be read in under a second.

- **`action`** -- the verb and object naming exactly what the control does,
  from the user's point of view, when pressed. Not what the system does
  internally, and not a feeling ("Get started!") standing in for a verb.

The tone-matrix entry for `cta` (register: confident) exists because a
one-word contract leaves nothing else to carry the product's voice --
register is doing more work here than in any other pattern, precisely
because there's only one part to carry it in.

## Worked pair

Brief: the primary action on a product page is adding the item to the
cart.

**EN**

> Add to cart

**VI**

> Thêm vào giỏ

Both name the action and the object of that action; neither hedges with a
vague verb. Contrast with the common mistake below, which is the same
brief written badly.

## Common mistake

`Submit` or `Gửi` -- the vaguest verb available for almost any control,
because it describes the mechanism (sending a request) instead of the
outcome the user cares about (their cart now has this item in it). The
tone-matrix guidance for `cta` names this exact word as the example to
avoid. If the honest answer to "submit what, and then what happens" takes
more than the label itself to explain, the label is wrong, not the user's
understanding of it.
