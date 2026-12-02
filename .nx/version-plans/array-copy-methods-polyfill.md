---
__default__: patch
---

`Array.prototype.toSorted` now works in an app on Hermes, where it threw `undefined is not a function` before.

The Metro preset adds it with a polyfill that runs before `@angular/core`, along with `toReversed`, `toSpliced`, `with`, `findLast` and `findLastIndex`, each only when the runtime lacks it. Hermes already ships those five, so on iOS and Android they keep their built-in versions.
