---
__default__: patch
---

On Android 16 and later, closing a `native-search-bar` open in a `native-header` with Back now takes two presses while the keyboard is up, one to hide the keyboard and one to close the field, instead of three.

The press after the keyboard hid only took the field's focus, because the field handles that press natively and React Native never hears of it. A blur the page did not ask for with `blur()`, arriving while the field is open in the screen in front and the keyboard is down, now closes the field as Back does. With no keyboard showing, one press closes it.
