---
__default__: patch
---

On the desktop, fetching an update that takes many assets in a row from the update already kept, such as a JavaScript-only update to an app with several hundred images on macOS, no longer crashes the app.

Each asset taken from the kept update called the next step from inside the last one, so the stack grew by one call per asset, and around 600 of them overflowed the network thread's stack on macOS (on Linux, several thousand). The assets are now taken in a loop, in the same order and with the same checks.
