---
__default__: patch
---

In an Android development build, a full reload no longer aborts the app with "Scheduler was destroyed with outstanding Surfaces" when LogBox is showing, as it is when an edit fixes a compile error.

A full reload that `@ng-native/platform` asks for (the hot reload's fallback for an edit it cannot patch, Metro's own full reload, and `DevMenu.reload()`) now first asks LogBox to hide and waits until React Native has stopped LogBox's surface, for a second at the most. React Native on Android dropped the stop of a surface that hid after a reload had begun, and its debug build aborted on the surface left behind. With no LogBox showing a reload does not wait. It applies in development on Android only: iOS, and release bundles, are unchanged.
