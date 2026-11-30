---
__default__: patch
---

On Android, a shortcut on a key a scroll view scrolls with, such as Alt with an arrow key, fires while the focus is in the scroll view, unless text is being edited.

The scroll view took the key first, so `shortcut="alt+ArrowDown"` scrolled it to its end instead. With a modifier, a shortcut on an arrow key, `Space`, `Home`, `End`, `PageUp` or `PageDown` now goes before the focused view and the scroll views around it, and holding the keys down fires it once. Any other shortcut still goes after the focused view.
