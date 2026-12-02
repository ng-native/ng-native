---
__default__: patch
---

On iOS, reordering, removing and clearing the rows of a long list mounts much faster. In the benchmark's release build on an iOS simulator, swapping two rows of 1,000 went from about 560 ms to 38 ms, removing one row from about 150 ms to 47 ms, clearing 1,000 rows from about 440 ms to 50 ms, and replacing 1,000 rows from about 840 ms to 455 ms.

`@ng-native/platform` asks for a new `NgNativeMounting` module from `@ng-native/components` when an app mounts on iOS. It mounts the children a transaction moves within one parent as only the moves needed, where React Native removes and inserts every child after the first one moved; it keeps a paragraph's drawn text when the paragraph only changed position; and in a release build it removes a child view without the assertion that rebuilt its parent's list of subviews on every removal. LayoutAnimation still animates the moves it mounts. Without the module, as in Expo Go, a list mounts as before.
