---
title: Text prompt on Android
summary: Ask for a line of text on Android with the platform's own alert dialog.
---

# Text prompt on Android

`provideNativeDialogs()` gives [`Dialogs.ask()`](/packages/device/dialogs) a prompt on Android,
from this package's native half. React Native's `Alert.prompt` is iOS only, so without it `ask()`
resolves to `null` on Android with nothing shown.

With this provider, `ask()` on Android shows the platform's alert dialog with the title, the
message, one line of text holding `value`, and OK and Cancel buttons. It resolves to what was typed
on OK or the keyboard's Done key, and to `null` on Cancel, Back or a tap outside. Every other
dialog stays React Native's own.

```ts
const name = await inject(Dialogs).ask('Rename', { value: 'Old name' });
```

## Install

Nothing beyond this package: the native module is part of it, so it needs a development build.

```ts
import { provideNativeDialogs } from '@ng-native/expo/dialogs';

export const appConfig = { providers: [provideNativeDialogs() /* ... */] };
```

On iOS it provides nothing of its own, and `ask()` is React Native's `Alert.prompt` there. On
Android in a build without the module, and in Expo Go, `ask()` resolves to `null` as it does without
the provider.

## Compatibility

<!-- platforms: provideNativeDialogs -->
