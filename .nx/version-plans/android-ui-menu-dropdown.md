---
__default__: patch
---

On Android, `ui-menu` is now a button that opens a Material dropdown menu of its `ui-button`s, so one template opens a menu on iOS and Android.

The trigger is a Compose button with the menu's `label`, or its label slot, inside it, and `accessibilityLabel` becomes its content description. Each `ui-button` is a dropdown menu item that presses the button and closes the menu, greyed when SwiftUI's `disabled` modifier is set, and a press on one is reported to interaction observers as a click on that `ui-button`, as on iOS, while opening the menu is not reported. A `ui-divider` is a divider, and a `ui-section` is set apart by dividers under its `title`. Before, the menu drew its buttons in place of a trigger and never opened. `systemImage`, a button's `role`, a nested `ui-menu` and any other view among the items are still not drawn on Android.
