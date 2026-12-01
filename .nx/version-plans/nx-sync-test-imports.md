---
__default__: patch
---

The `@ng-native/nx:sync-native-modules` sync generator no longer adds a native module to an app when only a library's Node tests, their setup or its tools' root config files import it.

A library made by `nx g @ng-native/nx:library` imports `@ng-native/testing` in its test and its Vitest config, and that package has native code. In an integrated workspace, an app that used such a library was out of sync: `start`, `export` and `prebuild` could stop in CI, and `nx sync` added `@ng-native/testing` to the app's `dependencies`, which links its native module into the app.

A module counts as before when any other file of the library names it, or no file does. The files that do not count are `.test` and `.spec` files, `test-setup` files, and a tool's `.config` file at the library's root, with any JavaScript or TypeScript extension. The generator only adds, so if `nx sync` added `@ng-native/testing` to an app's `dependencies`, remove it there by hand.
