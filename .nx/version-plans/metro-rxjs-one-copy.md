---
__default__: patch
---

An iOS, Android or desktop bundle has one copy of RxJS: `rxjs/operators`, `rxjs/ajax`, `rxjs/fetch`, `rxjs/testing` and `rxjs/webSocket` now resolve to the same build as `rxjs`, where each brought in RxJS's CommonJS build beside it.

Angular imports `rxjs/operators`, so every app bundled the CommonJS build's 190 modules beside the ES5 build `rxjs` resolves to. A release bundle is about 120 KB smaller. A web bundle already had one copy.
