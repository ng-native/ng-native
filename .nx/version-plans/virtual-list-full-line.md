---
__default__: patch
---

`virtual-list[virtualListNumColumns]` takes `[virtualListFullLine]`, a function of each item and its index that gives a row a line to itself across the grid, as a sticky row already has: a header that scrolls with its items rather than pinning, or a footer under them. The row after it starts a new line, and `scrollToIndex`, separators and the content's size count it as its own line.

Before, only a sticky row spanned the grid, so a header that did not pin was laid out as one more item in a column.
