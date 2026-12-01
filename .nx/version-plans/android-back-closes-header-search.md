---
__default__: patch
---

On Android, hardware Back (or the Back gesture) now closes a `native-search-bar` open in a `native-header` before it leaves the screen, as a native search toolbar does.

Before, the stack popped the screen with the search still open. Once the field has closed, by Back or by its own close button, the next Back leaves the screen. A screen pushed over the one whose search is open still gets the press.
