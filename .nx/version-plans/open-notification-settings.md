---
__default__: patch
---

`DeepLinks.openSettings('notifications')` opens the app's notification settings, on Android through the `APP_NOTIFICATION_SETTINGS` screen and on iOS through the `app-settings:notifications` url.

On Android the screen has to be told the app's package name, which comes from `expo-application`'s native module; without it, or when the screen will not open, the app's own page in the system settings opens, as `openSettings()` with no argument does. On iOS the app's own page opens if the url will not. `DeepLinkSource.openSettings` takes the page as an optional argument, and the `AppSettingsPage` type is exported from `@ng-native/device`.
