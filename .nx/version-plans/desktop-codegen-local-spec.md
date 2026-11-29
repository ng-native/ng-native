---
__default__: patch
---

On macOS and Linux, a library in the app's own workspace has its Fabric codegen run again when its component spec changes. Before, the desktop host kept a linked library's codegen by its name, version and folder, so a prop added to a local library's spec was not picked up until its version changed or the cache was deleted: the view failed to compile against the old `Props.h`, or the prop was dropped. An installed package is cached as before.
