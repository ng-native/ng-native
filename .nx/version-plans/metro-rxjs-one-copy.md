---
__default__: patch
---

A bundle has one copy of RxJS: `rxjs/operators` now resolves to the same build as `rxjs`, where it brought in RxJS's CommonJS build (about 190 modules) beside the build `@angular/core` already uses. An app's bundle is about 170 KB smaller.
