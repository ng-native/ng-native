---
__default__: patch
---

On Android, `Dialogs.choose()` with more choices than fit as three buttons, counting the cancel, now shows a dialog of rows with the cancel as its button, and `provideNativeDialogs()` from `@ng-native/expo/dialogs` gives `Dialogs.ask()` a text prompt.

Before, `choose()` logged a console error and the platform dropped every button past the third, the added Cancel among them. The dialog of rows can be dismissed with Back or a tap outside, shows a `message` as a second line of its title, and does not paint a `destructive` choice red. `ask()` on Android still resolves to `null` without the provider, in Expo Go and in a build made before this module; with it, in a development or release build, it shows the platform's alert dialog with one line of text and OK and Cancel buttons. `dialogSource()` is exported from `@ng-native/device`.
