---
__default__: patch
---

An app that links native desktop code builds its host again after `@ng-native/desktop` is upgraded. Its build folder was named for the app alone, so after an upgrade moved the package's native sources, CMake refused the folder configured from the old ones ("does not match the source ... used to generate cache") until it was deleted by hand. The folder is now named for the app and the install of the native sources, and one whose sources an upgrade has removed is cleared before the next build.
