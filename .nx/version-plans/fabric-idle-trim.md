---
__default__: patch
---

After the garbage collection the engine asks for once the app is idle, it now gives Hermes's unused heap back to the system. Hermes frees the objects of removed views but keeps the memory its heap grew to, and returns at most one 4 MB segment per collection. So where the runtime reports its heap size, as Hermes does, the engine asks for more collections, one every 16 ms, while the heap keeps shrinking, up to 64 more, and stops as soon as a commit changes something. Each takes a few milliseconds when little is left alive. An app that built and cleared 10,000 rows held about 150 MB afterwards on macOS and now holds about 55 MB, and on the iOS simulator about 245 MB and now about 150 MB, with no change in how long operations take.
