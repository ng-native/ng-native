---
__default__: patch
---

A device test run with a launcher now launches the app once more when it exits before it connects, and fails only when the second launch exits too. The first exit, with its crash report where the launcher has one, is printed before the second launch.

Before, the first such exit failed the run. A dev build's first launch on a fresh emulator can die in its own startup while the next one comes up.
