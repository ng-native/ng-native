---
__default__: patch
---

Windows is a third desktop OS, in alpha: `ng-native-desktop run --os windows` builds a WinUI 3 host from source on Windows and opens the app in it.

The host in `@ng-native/desktop` draws views, text, images and SVG, scrolls, takes the pointer and the keyboard, and has the menu bar, the header row's items, context menus, modals, prompts, tray icons, notifications shown as toasts, a light or dark scheme that follows Windows or the app, and Fast Refresh. `ng-native-desktop package --os windows` makes a folder that runs where it is unpacked, and its `.zip`, for each architecture. It does not yet have split views, media, drag and drop, a signed installer or a prebuilt download. It needs Windows 10 version 1809 or later (1903 for its UTF-8 code page) on x64 or arm64, and building it needs Visual Studio 2022 with "Desktop development with C++", clang-cl, CMake 3.25 or later, Ninja and Git. `@ng-native/device` reports `'windows'`, which `DESKTOP` counts and `APPLE` does not, and `@ng-native/metro` bundles `.windows`, then `.ios`, then `.native` files, with `registerWindows` from `@ng-native/metro/windows.cjs` for `expo export`. A new desktop app from the template or the generators lists `windows` beside `macos` and `linux`, with a `windows` script or target, and the Nx and Angular CLI `desktop` generators add Windows to an app that runs on macOS already.
