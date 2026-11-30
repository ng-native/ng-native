---
title: Build for desktop
summary: The same Angular app as a native macOS and Linux app, with windows, menus and a sidebar.
---

# Build for desktop

An Angular Native app runs on macOS and Linux as a native app, with no web view. The
[desktop host](/packages/desktop) runs it on React Native's C++ core and Hermes, and draws its views
with AppKit on macOS, and with GTK 4 and libadwaita on Linux. Both run the same app and have most of
the same APIs: [What each OS has](/guide/desktop-support) compares them.

## Start

A new app that is only for desktop starts from the desktop template, whose README is its quick
start:

```sh
npx create-expo-app@latest my-app --template @ng-native/template-desktop
cd my-app
npm start          # the dev server, in one terminal
npm run macos      # on a Mac, in another: gets the desktop host the first time, then opens the app
npm run linux      # the same, on Linux
```

Run the macOS app on a Mac and the Linux app on Linux. [Build for Linux](/guide/desktop-linux) has
the versions and tools Linux needs, and how to test a Linux app from a Mac.

Expo is the build tool here, not the runtime: its CLI, config, autolinking and Metro build the
app, and the desktop host runs it. To add macOS or Linux to an app you have, see
[Desktop setup](/packages/desktop#setup), which also covers Nx and the Angular CLI.

## What a desktop app has

These work on both macOS and Linux, except where they say otherwise:

- **Windows.** The root component renders in the main window, and `AppWindows` opens more: a
  component in each, or a named outlet of the app's one Router. See
  [Windows](/packages/device/app-windows).
- **Menus.** Every app gets the standard menus: in the menu bar on macOS, in a bar under the header
  bar on KDE Plasma, and behind a menu button in the header bar on other Linux desktops.
  `<menu-bar>`, `<menu-group>` and `<menu-item>` add to them, `[contextMenu]` gives a view a menu on
  a secondary click, `[menu]` gives a `<pressable>` one on a click, and `[shortcut]` a key.
  See [Menus](/packages/components/menus).
- **A sidebar.** `<split-view>`, `<sidebar>`, `<sidebar-section>` and `<sidebar-item>` are the
  window's sidebar, and a tab app's tabs become one. `contentStyle="inset"` draws the content
  beside it as a rounded card on the sidebar's backdrop. See
  [Sidebar](/packages/components/sidebar).
- **The mouse and keyboard.** `:hover`, `:focus-visible`, `cursor`, `(mouseenter)`,
  `(dblclick)`, `(contextmenu)` and Tab order all work, `<native-button>` is an AppKit or GTK
  button, and `tooltip="Hide the sidebar"` on a view names an icon button for a resting pointer.
- **Drag and drop.** `(fileDrop)` takes files, text and urls dragged onto a view, and `[dragItem]`
  lets a view be dragged out. See [Drag and drop](/packages/components/drag-and-drop).
- **The system.** A [tray icon](/packages/device/dock), on Linux where the desktop shows them, and
  on macOS the Dock icon's menu. Declared programs, urls and files open through
  [Processes and Shell](/packages/device/processes), and the app's own actions go on Edit > Undo
  through [UndoStack](/packages/device/undo-stack).

The pages under this one cover [what differs](/guide/desktop-differences) from iOS and Android,
[how big things are](/guide/desktop-sizing) on a Mac and on GNOME, [where each desktop API is
imported from](/guide/desktop-imports), and how [Electron's APIs](/guide/desktop-electron) map to
these.

## Package and update it

`npm run package` packages the app for the OS it runs on. A Mac can also
[package for Linux](/guide/desktop-linux#package-the-app), with `npm run package -- --os linux`. EAS
Build and EAS Update do not build or update desktop apps.

- **On macOS** it makes an `.app` for testing, with no updater, or with `--format` a `dmg` or a Mac
  App Store package. A `dmg` packaged with `--feed-url` and a public key gets new versions through
  Sparkle: see [Package the app](/packages/desktop#package-the-app). To build, sign and notarise a
  `dmg` on every push, see [Package in GitHub Actions](/guide/desktop-github-actions).
- **On Linux** it makes a folder and its `.tar.gz`, or with `--format` a `deb`, an `rpm` or a
  Flatpak. New versions of a `deb` or an `rpm` come from your own package repository, and of a
  Flatpak from its own remote: see [Distribute](/guide/desktop-linux#distribute).

On both, the JavaScript can also update on its own, from a server you host: see
[OTA updates](/guide/ota-updates).

## Test it

`render(X, { os: 'macos' })` and `render(X, { os: 'linux' })` render a component as on that OS, in
its main window, with recording fakes of the desktop's parts, such as its windows, menus and tray.
See [Testing on another OS](/packages/testing/testing-other-os).

An app from the desktop template, or from the generators' desktop-only option, has a Vitest
project for each OS in Node and one for each inside the app. `node-macos` and `node-linux` run in
Node, and are what `npm test` (`vitest run --project node-macos --project node-linux`) and the
app's `test` target run. `macos` runs `src/**/*.device.ts`, such as `src/app/app.device.ts`,
inside the app on real AppKit views, and starts Metro and opens the app itself; `linux` does the
same in GTK (see [Test Linux from a Mac](/guide/desktop-linux#test-linux-from-a-mac)):

```sh
npx vitest --project macos   # or linux
```
