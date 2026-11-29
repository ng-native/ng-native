---
__default__: minor
---

`corner-shape: squircle` now gives a rounded corner Apple's continuous curve, on iOS and macOS, and `border-curve: continuous` now works on macOS as it did on iOS.

Before, `corner-shape` was dropped, and the desktop host never read `borderCurve`, so a view beside the system's own windows and controls had circular corners where theirs are continuous. `round` is the circular corner. Android and Linux have no continuous curve and keep round corners, and any other shape is refused with a warning.
