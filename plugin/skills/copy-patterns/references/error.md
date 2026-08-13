# error

## Structure contract

```
["what_happened", "reassurance", "next_action"]
```

This is the exact array spec §4.4 shows for `copy-contract.json`'s
`structure_contract` field on an error brief -- this reference is not a
paraphrase of that contract, it *is* that contract, written out with the
reasoning behind each part so a candidate can be checked against it before
Phase D exists to check it mechanically.

- **`what_happened`** -- state the failure in plain terms, without blaming
  the user or the system. This comes first because a user who hits an error
  is oriented around "what just happened to me," not around what to do
  about it -- answer that question before asking for their attention on
  anything else.
- **`reassurance`** -- say what did *not* happen, if there's something at
  stake (money moved, data lost, an action partially applied). Skip this
  part only when nothing was at risk; do not pad it in with a generic "we
  apologize" when there is no actual reassurance to give -- an apology
  standing in for information is exactly the vague-error failure mode
  `content/vague-error` exists to flag once that rule ships.
- **`next_action`** -- one concrete thing the user can do right now. "Try
  again later" is a next action only if there's a reason to believe later
  will differ from now; if the retry is immediate and likely to work, say
  so.

A candidate missing `next_action` is not a shorter error message, it is a
dead end -- the highest-cost gap of the four patterns in this skill, which
is why this pattern is the one spec §4.4 uses as its worked example.

## Worked pair

Brief: a payment gateway timeout during checkout. The card was not charged;
the order is held for 15 minutes; retrying immediately is likely to work.

**EN**

> We couldn't reach the payment gateway. Your card hasn't been charged, and
> your order is held for 15 minutes. Try again, or come back and finish
> later.

**VI**

> Kết nối tới cổng thanh toán bị gián đoạn. Thẻ của bạn chưa bị trừ tiền và
> đơn hàng vẫn được giữ trong 15 phút. Bạn có thể thử lại ngay, hoặc quay
> lại hoàn tất sau.

Notice the VI version does not open with a subject-first "We" the way the
EN does -- Vietnamese error copy states the event first, closer to "the
connection was interrupted" than "we couldn't reach." Both fill the same
three parts; neither is a translation of the other's sentence shape. See
`style-vi` for why that distinction is the whole point.

## Common mistake

Writing `reassurance` as an apology instead of information: "We're sorry,
please try again" fills no part of this contract. It doesn't say what
happened, it doesn't reassure the user of anything concrete, and "please
try again" only counts as `next_action` if it's true that trying again is
likely to help -- say that, don't just gesture at it.
