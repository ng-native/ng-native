---
__default__: patch
---

Where the JavaScript engine offers a garbage collection to call, as Hermes does, the engine asks for one once 500 or more views have been destroyed since the last, a second after the last commit that changed something. A removed view's native memory is freed only when its JavaScript handle is collected, which Hermes otherwise leaves for as long as it likes: on the iOS simulator, an app that built and cleared 10,000 rows held about 470 MB afterwards, and now holds about 270 MB. The collection waits while the app keeps committing, as it does during a JavaScript animation, for up to 10 seconds, so an endless animation or a clock that ticks more than once a second does not put it off for good.
