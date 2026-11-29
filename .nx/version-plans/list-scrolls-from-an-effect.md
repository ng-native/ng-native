---
__default__: patch
---

Scrolling a `<virtual-list>` or `<section-list>` from an effect no longer makes the effect depend on the list's own state, which could run it again without end.

`scrollToOffset()`, `scrollToIndex()` and `scrollToEnd()` on a virtual list, and `scrollToLocation()` on a section list, read the list's signals. An effect that called one ran again when the list changed, such as when the user scrolled to other rows. `scrollToOffset()` and `scrollToEnd()` to rows that were not rendered failed with NG0103, "Infinite change detection".

A scroll made from an after-render effect also replaces one the list queued in that render, which could come after it: back to the end of items that got shorter, or to hold its position with `maintainVisibleContentPosition`.

An effect now runs again only for the signals it reads itself. One that should scroll when the items change has to read them, such as `this.messages(); this.list().scrollToEnd();`.
