---
__default__: patch
---

An iOS, Android, macOS or Linux bundle has one build of RxJS: `rxjs` and each of its entry points, such as `rxjs/operators`, now resolve to the same build wherever they are imported from.

Angular's imports of `rxjs/operators` brought in RxJS's CommonJS build, about 190 modules, beside the ES5 build `rxjs` resolves to, and so did an import of `rxjs` from the app's own code. A release bundle is about 165 KB smaller on iOS, Android and macOS, and about 110 KB smaller on Linux, and an app that imports `rxjs` itself saves more. A web bundle already had one build.
