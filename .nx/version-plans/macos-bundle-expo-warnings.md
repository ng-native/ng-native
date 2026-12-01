---
__default__: patch
---

A macOS or Linux bundle no longer prints Metro warnings that Expo's `package.json` is invalid.

`@ng-native/metro`'s desktop runtime named three of Expo's files with a `.js` that Expo SDK 58's `exports` adds too. Metro warned about each, then found the file another way, so the bundle itself worked.
