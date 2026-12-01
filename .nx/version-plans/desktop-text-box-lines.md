---
__default__: patch
---

On macOS and Linux, a `<text>` whose words are a fraction of a point wider than its box no longer draws on one line in a box two lines high.

Measuring broke the line, since the text did not fit, but drawing laid it out with half a point of slack (which keeps a line that fitted from wrapping in a box Yoga rounded down) and so fitted it on one line, leaving an empty line under it. The desktop host now draws a paragraph with the lines its box was measured for: when the layout with the slack is not the box's height, it takes the layout at the box's own width, or half a point under it, if that one's height is closer. `onTextLayout`'s lines are still read with the slack alone.
