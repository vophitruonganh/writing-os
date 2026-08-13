# confirmation-dialog

## Structure contract

```
["action_summary", "consequence", "confirm_label", "cancel_label"]
```

Four parts because a confirmation dialog is the one pattern in this skill
where getting the copy wrong doesn't just read badly -- it produces a user
who confirms something they didn't understand. Two of the four parts are
the button labels themselves; that is intentional, not a template
requirement. `confirm_label` and `cancel_label` are as load-bearing as the
body text, because a user under time pressure reads the buttons before the
sentence above them.

- **`action_summary`** -- name the action about to happen, as a question or
  a statement, using the same verb the triggering control used. If the
  button that opened this dialog said "Delete," the summary should say
  "delete," not a softer synonym -- a mismatch here is where a user starts
  to distrust what the dialog is actually confirming.
- **`consequence`** -- what happens as a result, stated in concrete terms.
  This part carries the most weight when the action is destructive or
  irreversible; if it is neither, say so plainly rather than omitting the
  part, since silence on consequence reads as "something bad might happen"
  by default.
- **`confirm_label`** -- restate the action as a short verb phrase, not a
  generic "Yes" or "OK." A user scanning only the buttons should be able to
  tell what confirming does without reading the body text.
- **`cancel_label`** -- almost always "Cancel," but must exist as its own
  part rather than an assumed default, because some flows need a more
  specific escape ("Keep editing" instead of "Cancel," for a dialog that
  would otherwise discard a draft).

## Worked pair

Brief: confirming deletion of a project. The action is irreversible and
removes all of the project's files.

**EN**

> Delete this project? This removes all its files and can't be undone.
>
> Confirm: **Delete project** · Cancel: **Cancel**

**VI**

> Xóa dự án này? Thao tác sẽ xóa toàn bộ tệp trong dự án và không thể hoàn
> tác.
>
> Xác nhận: **Xóa dự án** · Hủy: **Hủy**

Both versions put `consequence` right after `action_summary` in the same
sentence rather than as a separate paragraph -- for a destructive action,
the two belong close together so a user skimming past the question doesn't
skip past the irreversibility.

## Common mistake

`confirm_label` as "OK" and `cancel_label` as "Cancel" on a destructive
action. "OK" confirms nothing specific -- it works identically whether the
dialog is about deleting a project or sending an email, which means it
carries none of the "read the buttons, not the body" safety this pattern
exists to provide. If a user could tab through five different confirmation
dialogs in this product and not be able to tell which one they're looking
at from the buttons alone, the labels have failed this contract even if
`action_summary` and `consequence` are both well written.
