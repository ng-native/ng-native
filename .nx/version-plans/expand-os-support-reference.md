---
__default__: patch
---

`OS_SUPPORT` now has rows for more native controls and services, and marks the cells that describe a fallback.

`fallbackOnly` on a row lists the OSes where the feature itself does not work and the cell says what happens instead. New rows include the date picker, segmented control and search field, which Linux draws too, and widgets, Live Activities and ongoing notifications, with the OS versions they need. A `<modal>`'s `anchor` is now marked ignored on iPadOS, and the community `masked-view` has a row of its own, as macOS and Linux draw it and do not draw `slider` or `picker`.
