---
__default__: patch
---

A desktop app no longer crashes in `PointerEventsProcessor` when a hovered view is freed while its pointer event is being dispatched.

React Native's `PointerHoverTracker` hands out a raw pointer to the newest clone of a hovered node and lets go of the `shared_ptr` it came from, so a commit from another thread could free the node before its leave event read its props. The desktop host now compiles a copy of that file which keeps the clones until the tracker's next event.
