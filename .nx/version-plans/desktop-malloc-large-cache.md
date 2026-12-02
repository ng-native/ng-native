---
__default__: patch
---

A packaged macOS app holds less memory after it shows and then drops a long list: about 155 MB instead of 335 MB after building and clearing 10,000 rows. React Native's differ builds a large change in one block of tens of megabytes, which macOS's allocator kept after it was freed. The app's `Info.plist` now turns that off (`MallocLargeCache` in `LSEnvironment`), which applies when macOS opens the app, not when its executable is run directly.
