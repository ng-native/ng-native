---
__default__: minor
---

`scrollbar-color: transparent transparent` now hides a desktop scroll view's scroll bars and keeps their place, and `scrollbar-color: auto` draws them again.

A scroll bar shown only on hover used to move the content on a Mac set to always show scroll bars, or on a Linux desktop with classic ones: `scrollbar-width: none` gives the bar's strip to the content, so each hover laid the content out again. Hiding the bar with `scrollbar-color` keeps the strip, so nothing moves. The system colours a scroll bar, so any other colour is refused with a warning.
