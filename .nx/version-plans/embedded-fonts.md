---
__default__: patch
---

On iOS and Android, `loadFonts()` and `Fonts.load()` now register a face whose file `expo-font`'s config plugin built into the app from that copy, under the same names as before, and fetch only the faces with no copy. A dev build otherwise fetches every face from Metro into the app's cache on each fresh install.

To build a stylesheet's faces into the app, list their files in `expo-font`'s plugin: `["expo-font", { "fonts": ["./assets/fonts/Inter-Regular.ttf"] }]`. On Android the copy is matched by file name in the APK's `assets/fonts`, for files listed as plain paths whose names do not end `_bold`, `_italic` or `_bold_italic`; on iOS by file name in the app bundle, and a face with no copy there is fetched as before.
