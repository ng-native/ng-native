---
__default__: patch
---

On Android with React Native before 0.88, a view that was disabled, such as a `<pressable>` whose `[disabled]` goes back to false, is enabled natively again, so it takes presses on its background and is no longer announced as disabled.

React Native before 0.88 enables an Android view only when its `accessibilityState` says `disabled: false`. On Android, when a view's last committed state said `disabled: true` and its next one is gone or leaves `disabled` out, the engine now sends `disabled: false` with whatever else the state says. This covers a component's `disabled`, `aria-disabled` and `accessibilityState`, on components and on plain elements. It does so on every React Native version, so a test that renders as Android reads `{ disabled: false }` there instead of `null`. A view whose `editable` or `enabled` prop is false, or whose `disabled` prop is true, such as a read-only text field, is not sent it.
