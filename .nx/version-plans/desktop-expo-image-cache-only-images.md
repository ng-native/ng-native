---
__default__: patch
---

On macOS, an `expo-image` whose URL once answered with something other than an image, such as a captive portal's sign-in page or an empty body, loads the image again on the next try instead of failing from the cache.

The response was kept in the cache before it was decoded, so the image failed on every later load with no request made: until the cache was cleared under the default `disk` policy and `memory-disk`, which outlast a relaunch, and until the app quit under `memory`. Only a response that decodes as an image is kept now, and a cached entry that does not decode, such as one an earlier version kept, is dropped when it is read.
