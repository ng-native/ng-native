---
__default__: patch
---

On Android, changing the system font size no longer restarts an app whose `app.json` lists `@ng-native/metro`'s config plugin, which now adds `fontScale` to the main activity's `android:configChanges`.

Before, Android recreated the activity, so the app started again on its first screen and lost what was typed. Now it keeps running and lays its text out again at the new size. The change applies from the next `expo prebuild`. A change of display size still restarts the app.
