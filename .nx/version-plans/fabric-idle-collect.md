---
__default__: patch
---

Where the JavaScript engine offers a garbage collection to call, as Hermes does, the engine asks for one a second after a commit that removed 500 or more views, once no other commit has followed. A removed view's native memory is freed only when its JavaScript handle is collected, which Hermes otherwise leaves for as long as it likes: on the iOS simulator, an app that built and cleared 10,000 rows held about 470 MB afterwards, and now holds about 270 MB. Nothing collects while the app keeps committing, as it does during a JavaScript animation.
