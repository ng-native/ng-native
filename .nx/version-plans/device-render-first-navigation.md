---
__default__: patch
---

In a test that runs inside the app, `render()` from `@ng-native/testing/device` now starts the first navigation of a router given in its `providers`, so a component whose template holds Angular's `<router-outlet>` shows its first route.

Before, the outlet stayed empty and `router.navigated` stayed `false` unless the component called `router.initialNavigation()` itself, though the same component mounted by the app navigated. A component with a `<native-stack-outlet>` is unchanged.
