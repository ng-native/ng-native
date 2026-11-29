---
__default__: patch
---

On Android, a `<virtual-list>` scrolled just after its rows grow no longer stops at the end of the old rows.

Android can run a scroll sent after a render before it mounts that render's rows. This stopped three kinds of scroll short: a jump (`animated: false`) past the old end with `scrollToEnd()`, `scrollToIndex()` or `scrollToOffset()`, an animated `scrollToEnd()` when the rows grew by more than the viewport, and the list's own scroll to hold its position near the end with `maintainVisibleContentPosition`. The list now makes such a scroll again two frames later, once the rows are mounted, unless the app or the list has scrolled it again, or the user has started dragging it.
