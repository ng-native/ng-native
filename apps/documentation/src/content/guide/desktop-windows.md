---
title: Build for Windows
summary: The same Angular app as a native Windows app with WinUI 3 views, in an alpha host.
---

# Build for Windows

An Angular Native app runs on Windows as a native app: WinUI 3 views drawn by the
[desktop host](/packages/desktop), React Native's C++ core and Hermes, with no web view.

The Windows host is in alpha and still being built. Try it, and do not ship an app on it yet. It
draws views, text, images and SVG, scrolls, takes the pointer and the keyboard, and has the menu
bar, the header row's items, context menus, modals, split views, audio and video, tray icons,
notifications, printing and Fast Refresh from the dev server. It does not yet record audio, drag out
of the app, or have a prebuilt host, which the pages about the [Mac](/guide/desktop) and
[Linux](/guide/desktop-linux) describe.

## Start

The desktop template lists Windows beside macOS and Linux:

```sh
npx create-expo-app@latest my-app --template @ng-native/template-desktop
cd my-app
npm start            # the dev server, in one terminal
npm run windows      # on Windows: builds the host the first time, then opens the app
```

`npm run windows` is `ng-native-desktop run --os windows`, and it runs on Windows only. On another
OS it stops before it fetches or builds anything.

To add Windows to an app you have, add `windows` to `expo.platforms` in `app.json`, set
`expo.experiments.outOfTreePlatforms` to `true`, and add the script
`"windows": "ng-native-desktop run --os windows"` to `package.json`. See
[Desktop setup](/packages/desktop#setup), which also covers Nx and the Angular CLI.
`npx expo export -p windows` is refused by Expo until `app.config.js` calls `registerWindows` from
`@ng-native/metro/windows.cjs`:

```js
// app.config.js
require('@ng-native/metro/windows.cjs').registerWindows(__dirname);
module.exports = ({ config }) => config;
```

`npm start` and `npm run windows` do not need it.

## What runs where

The host needs Windows 10 version 1809 or later, on x64 or arm64. It asks Windows for UTF-8 as its
code page, which takes version 1903, so on an older one a path or an argument that is not ASCII can
go wrong.

The host carries the Windows App SDK's runtime beside its executable, and links the C runtime
statically, so a machine needs neither installed to run it.

## Build the host from source

There is no prebuilt Windows host, so `npm run windows` builds one from source: React Native,
Hermes and libcurl compile, which takes a long time on the first run. Later runs reuse it, in
`%LOCALAPPDATA%\ng-native\desktop`, or in `NGN_DESKTOP_CACHE` when that is set. The build needs:

| Tool                            | Notes                                                   |
| ------------------------------- | ------------------------------------------------------- |
| Visual Studio 2022, Build Tools | with "Desktop development with C++"                     |
| clang-cl and lld-link           | Visual Studio's "C++ Clang tools for Windows", or LLVM  |
| CMake                           | 3.25 or later, on `PATH`                                |
| Ninja                           | on `PATH`                                               |
| Git                             | on `PATH`: the pinned sources are fetched with it       |
| MSVC ARM64 build tools          | for an arm64 host only, "C++ ARM64/ARM64EC build tools" |

`NGN_LLVM` names the directory of the LLVM to use. Without it the build takes the `clang-cl` on
`PATH`, then Visual Studio's, then the one in `%ProgramFiles%\LLVM`. Nothing needs Bash.

## Test it

`render(X, { os: 'windows' })` renders a component as on Windows, with recording fakes of the
windows, menus and tray, and the desktop template's `node-windows` project resolves `.windows`
files. `npm test` runs it. The fakes answer for parts the Windows host does not have yet, so a
passing test does not show that a feature works in the host. There is no in-app test project for
Windows yet.

## Package the app

`ng-native-desktop package --os windows` builds the release host and writes, for each architecture
in `dist/windows`, a folder that runs where it is unpacked and its `.zip`: `<name>.exe`, the
Windows App SDK's runtime, the bundle compiled to Hermes bytecode and its assets. `expo.icon`
becomes the window's and the taskbar's icon. `--arch x64` or `--arch arm64` makes one; without it
both are made. An x64 machine cross-builds the arm64 one, with Visual Studio's ARM64 build tools.
On Windows, `--os` defaults to `windows`. It runs on Windows only.

The package is not signed, and there is no installer or MSIX yet, so SmartScreen warns on a
machine that downloaded it.

## What differs on Windows

- **Modals.** A `<modal>` or a presented screen is a sheet: a card over the dimmed window, with a
  presented screen's title and buttons. A full-screen one covers the window below its header row,
  and one with an `anchor` is a flyout at that view. Escape asks the app to close it, and Return
  presses a sheet's default button.
- **Dialogs.** An alert is Windows' task dialog. `Dialogs.ask()` and `Alert.prompt` show a dialog
  in the window with a text field, a password field or both, and up to three buttons.
- **Date pickers.** A `<date-time-picker>` is Windows' calendar date picker for a date and its
  time picker for a time, both side by side for `datetime`, and a 24-hour time for `countdown`. A
  choice outside `minimumDate` and `maximumDate` is moved inside them, on the `minuteInterval`.
- **Notifications.** `@ng-native/expo/notifications` shows each as a Windows toast, and the app
  hears it delivered. Triggers fire while the app runs. A click on a toast, as it shows or in the
  notification centre, raises the app and is the response it hears. The badge is a count drawn
  over the taskbar buttons of the app's windows.
- **Split views.** A `<split-view>`'s sidebar sits beside its content below the header row, with a
  divider that drags it wider or narrower, and shut past its narrowest. Show Sidebar (F9) hides
  and shows it, and a window too narrow for both shows one at a time. Its sections are drawn as
  Windows draws a navigation pane's items. A tabs host is not drawn as a sidebar yet.
- **Media.** `@ng-native/expo/audio`'s players and `<expo-video>` play through Windows' own media
  player and codecs, the video view with Windows' transport controls. A video has no full screen
  or picture in picture, and audio is not recorded yet.
- **Edit and undo.** Edit's Undo, Redo, Cut, Copy, Paste, Delete and Select All act on the text
  box that has the focus. Without one, Undo and Redo go through the app's `UndoStack`.
- **Drag and drop.** Files, links and text dragged in from File Explorer or another app reach a
  `(fileDrop)` view under the pointer. A `[dragItem]` view does not drag out of the app yet.
- **Printing.** `Printing.print()` shows Windows' print dialog for HTML, a PDF, an image or a
  window, and `printToPdf()` writes the PDF, both through WebView2. The dialog does not block the
  app, so `print()` resolves as it shows, and the dialog chooses the orientation.
- **Tray.** A `<tray-icon>` is an icon in the taskbar's notification area, which Windows may keep
  in the overflow until the user pins it. A click opens its menu, or presses an icon with none. Its
  SVG icon is drawn in the taskbar's text colour; an `sfSymbol` or an image leaves the app's icon.
- **Appearance.** `ColorScheme.set()` draws the windows, their title bars and their controls light
  or dark. Without it the app follows Windows' own setting, and changes with it.
- **The OS.** The `OS` token and `Platform.OS` are `'windows'`, `DESKTOP` is true and `APPLE` is
  false.
- **Files.** A Windows build resolves `.windows`, then `.ios`, then `.native` files, and
  `Platform.select` answers from `windows`, then `ios`, `native` and `default`.
- **Styles.** The root has the `platform-windows` class, so
  `:host-context(.platform-windows)` styles a component for Windows. Tailwind has no `windows:`
  variant yet, and its `desktop:` and `native:` variants do not match on Windows.
- **Expo modules.** The services in `@ng-native/expo` use the Windows host's modules, as on macOS
  and Linux. Those the host does not have yet, such as notifications and the camera, are absent.
- **Intl.** Hermes is built without `Intl`, as on Linux, and `import 'expo'` installs polyfills with
  English data. See [Localization](/guide/localization-formatting).
- **Network.** HTTP requests use HTTP/1.1, not yet HTTP/2, over Windows' own TLS and certificate
  store.
