---
__default__: patch
---

Windows is a third desktop OS, in alpha: `ng-native-desktop run --os windows` builds a WinUI 3 host from source on Windows and opens the app in it.

The host in `@ng-native/desktop` draws a first screen of views, text and images, scrolls and takes the pointer. It does not yet have menus, more than one window, `package`, a prebuilt download or most of the desktop host's modules. It needs Windows 10 version 1809 or later (1903 for its UTF-8 code page) on x64 or arm64, and building it needs Visual Studio 2022 with "Desktop development with C++", clang-cl, CMake 3.25 or later, Ninja and Git. `@ng-native/device` reports `'windows'`, which `DESKTOP` counts and `APPLE` does not, and `@ng-native/metro` bundles `.windows`, then `.ios`, then `.native` files, with `registerWindows` from `@ng-native/metro/windows.cjs` for `expo export`. A new desktop app from the template or the generators lists `windows` beside `macos` and `linux`, with a `windows` script or target, and the Nx and Angular CLI `desktop` generators add Windows to an app that runs on macOS already.
