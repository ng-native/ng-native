---
__default__: patch
---

`flattenSections` is exported from `@ng-native/components`, so sections can be built on `<virtual-list>` itself: its rows bound to `items`, and `[virtualListStickyLevel]` pinning the headers. Such sections do what `<section-list>` does not: a grid with `[virtualListFullLine]` giving each header and footer a line of its own, a horizontal or inverted list, rows that size themselves, `keyExtractor`, `maintainVisibleContentPosition` and viewability events.

`<section-list>` is unchanged.
