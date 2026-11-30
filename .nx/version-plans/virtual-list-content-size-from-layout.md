---
__default__: patch
---

`<virtual-list>` counts its footer in the size of its content. It read that size from a `contentSizeChange` event that native never sends a scroll view, so the list only ever knew its header and rows: `endReached` fired a footer's height early, and a list holding its place with `maintainVisibleContentPosition`, a sticky row or a jump made by the app stopped short of the end by the footer's height. The size now comes from the layout of the list's content view, as `<scroll-view>` reads its own.

`(contentSizeChange)` on a `<virtual-list>` is now an output that fires with the content's width and height, where before it never fired.
