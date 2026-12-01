---
__default__: patch
---

New apps get Expo 58.1, and `@ng-native/expo` no longer asks npm for an `expo-modules-core` of its own, which could put a second copy in an app.

`@ng-native/expo` listed `expo-modules-core` as a required peer, so an install with no lockfile could add a newer copy beside the one `expo` pins, and an iOS or Android bundle held both. It now uses what `expo`, already a required peer, exports on SDK 57 and 58. An app that lists `expo-modules-core` only for `@ng-native/expo` can remove it; an app that imports it itself keeps it.

The templates, `ng add @ng-native/schematics` and `@ng-native/nx` write `expo` `~58.1.0`, which Expo's version checks now expect. The generators keep a workspace's own Expo from 58.0.16 up to, but not including, 59 without a warning, and an Nx app generated beside a root that lists one takes the root's range.
