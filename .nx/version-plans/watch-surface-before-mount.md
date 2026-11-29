---
__default__: patch
---

`watchSurface()` in `@ng-native/platform` says whether the surface an app was started on has stopped, for an app that waits for something, such as `loadFonts()`, before it calls `mount()`.

An app mounted on a surface that has already stopped, as when Android recreates the activity during the wait, keeps running with nothing on screen. Call `watchSurface(Number(rootTag))` before the wait, and do not call `mount()` when its `stopped` is true afterwards. An app that mounts at once does not need it. When React Native's renderer is first loaded during the wait, a stop after that is not seen until something calls `watchSurface()` or `mount()` again.

The device test host in `@ng-native/testing/device/host` no longer mounts when its surface stopped during `beforeMount` and no other surface replaced it.
