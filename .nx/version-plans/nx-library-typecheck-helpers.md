---
__default__: patch
---

`nx typecheck` for a library from `nx g @ng-native/nx:library` in the TypeScript preset no longer fails with `TS2354: This syntax requires an imported helper but module 'tslib' cannot be found` at each of its components.

The library's `tsconfig.typecheck.json` now sets `importHelpers` to `false`. A library generated before this takes the same line by hand.
