---
__default__: patch
---

A `<virtual-list>` no longer undoes a `scrollToOffset()` or `scrollToEnd()` made in the handler that makes its items shorter.

The list gets its new items at the next render, and could then scroll back to their end, after the app's scroll. On Android this undid a jump (`animated: false`) to an offset, and on iOS an animated scroll to one. The list now makes the app's scroll again after that render when its own would undo it, or when the app's was to past the new end. An animated scroll starts from the new end when the list was past it.

The same goes for a list with `maintainVisibleContentPosition` when the handler adds or removes rows above the ones on screen: a jump to an offset goes to that offset in the new items, and an animated scroll starts from the held position.
