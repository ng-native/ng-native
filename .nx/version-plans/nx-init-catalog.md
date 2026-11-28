---
__default__: patch
---

`nx add @ng-native/nx` in a pnpm workspace that lists Nx as `catalog:` now adds `@nx/expo` at the version of the Nx that is running.

Before, it copied `catalog:` to `@nx/expo`, which has no entry in the workspace's catalog, and the install stopped with `ERR_PNPM_CATALOG_ENTRY_NOT_FOUND_FOR_SPEC`. The same holds for any other way of listing Nx that is not a version or a range, such as `workspace:*`. Move the version into the catalog afterwards if the workspace keeps every version there.
