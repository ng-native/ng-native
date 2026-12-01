## 0.32.0 (2026-12-01)

### 🩹 Fixes

- On Android, a text's `maxFontSizeMultiplier` now caps its line height as it caps its font size, so capped text at a large system text size is no longer drawn in a line box too tall for it. ([#2050](https://github.com/coralogix/ng-native/pull/2050), [#2044](https://github.com/coralogix/ng-native/issues/2044))

  React Native's Android text scales `lineHeight` by the whole system text size while it caps `fontSize`, so at a text size of 3.2 an 11 point text capped at 1.25 with a 15 point line height got a 48 point line box and drew its letters below a short box. The engine now commits a line height that Android scales to the capped size, for a line height set inline or by a class (in points or unitless), for one a nested text inherits, with the cap taken from the text or the nearest text around it, and following the cap or the system text size changing. iOS already capped the line height natively and is unchanged. A `text-input`'s line height is not changed.

- On Android, hardware Back (or the Back gesture) now closes a `native-search-bar` open in a `native-header` before it leaves the screen, as a native search toolbar does. ([#2048](https://github.com/coralogix/ng-native/pull/2048), [#2042](https://github.com/coralogix/ng-native/issues/2042))

  Before, the stack popped the screen with the search still open. Once the field has closed, by Back or by its own close button, the next Back leaves the screen. A screen pushed over the one whose search is open still gets the press.

- `ui-bottom-sheet` takes a `scrimColor` input, the colour of the scrim that dims the screen behind the sheet on Android, such as a stronger one in dark mode or behind a sheet opened from another. ([#2049](https://github.com/coralogix/ng-native/pull/2049), [#2043](https://github.com/coralogix/ng-native/issues/2043))

  It is Compose's `scrimColor`, converted as any colour is, and unset it leaves Material's default scrim. iOS takes no notice of it: SwiftUI has no scrim colour for a sheet. The sheet's own colour on Android is still `backgroundColor`, which `ui-bottom-sheet` already passes as Compose's `containerColor`.

- A new app from `@ng-native/schematics` or `@ng-native/nx` ignores its own `node_modules/`, where Vite and Vitest keep their caches. ([#2063](https://github.com/coralogix/ng-native/pull/2063), [#2056](https://github.com/coralogix/ng-native/issues/2056))

  In an Angular CLI workspace the root `.gitignore` covers only the root's `node_modules`, so running an app's tests left `projects/native/node_modules` untracked. An app generated earlier can add `node_modules/` to its own `.gitignore`.

- In an Android development build, a full reload no longer aborts the app with "Scheduler was destroyed with outstanding Surfaces" when LogBox is showing, as it is when an edit fixes a compile error. ([#2052](https://github.com/coralogix/ng-native/pull/2052), [#2045](https://github.com/coralogix/ng-native/issues/2045))

  A full reload that `@ng-native/platform` asks for (the hot reload's fallback for an edit it cannot patch, Metro's own full reload, and `DevMenu.reload()`) now first asks LogBox to hide and waits until React Native has stopped LogBox's surface, for a second at the most. React Native on Android dropped the stop of a surface that hid after a reload had begun, and its debug build aborted on the surface left behind. With no LogBox showing a reload does not wait. It applies in development on Android only: iOS, and release bundles, are unchanged.

- On Android with React Native before 0.88, a view that was disabled, such as a `<pressable>` whose `[disabled]` goes back to false, is enabled natively again, so it takes presses on its background and is no longer announced as disabled. ([#2046](https://github.com/coralogix/ng-native/pull/2046), [#2040](https://github.com/coralogix/ng-native/issues/2040))

  React Native before 0.88 enables an Android view only when its `accessibilityState` says `disabled: false`. On Android, when a view's last committed state said `disabled: true` and its next one is gone or leaves `disabled` out, the engine now sends `disabled: false` with whatever else the state says. This covers a component's `disabled`, `aria-disabled` and `accessibilityState`, on components and on plain elements. It does so on every React Native version, so a test that renders as Android reads `{ disabled: false }` there instead of `null`. A view whose `editable` or `enabled` prop is false, or whose `disabled` prop is true, such as a read-only text field, is not sent it.

- New apps get Expo 58.1, and `@ng-native/expo` no longer asks npm for an `expo-modules-core` of its own, which could put a second copy in an app. ([#2060](https://github.com/coralogix/ng-native/pull/2060), [#2053](https://github.com/coralogix/ng-native/issues/2053))

  `@ng-native/expo` listed `expo-modules-core` as a required peer, so an install with no lockfile could add a newer copy beside the one `expo` pins, and an iOS or Android bundle held both. It now uses what `expo`, already a required peer, exports on SDK 57 and 58. An app that lists `expo-modules-core` only for `@ng-native/expo` can remove it; an app that imports it itself keeps it.

  The templates, `ng add @ng-native/schematics` and `@ng-native/nx` write `expo` `~58.1.0`, which Expo's version checks now expect. The generators keep a workspace's own Expo from 58.0.16 up to, but not including, 59 without a warning, and an Nx app generated beside a root that lists one takes the root's range.

- `OS_SUPPORT` now has rows for more native controls and services, and marks the cells that describe a fallback. ([#2039](https://github.com/coralogix/ng-native/pull/2039))

  `fallbackOnly` on a row lists the OSes where the feature itself does not work and the cell says what happens instead. New rows include the date picker, segmented control and search field, which Linux draws too, and widgets, Live Activities and ongoing notifications, with the OS versions they need. A `<modal>`'s `anchor` is now marked ignored on iPadOS, and the community `masked-view` has a row of its own, as macOS and Linux draw it and do not draw `slider` or `picker`.

- The desktop template's README and `AGENTS.md` give Linux packaging commands with the options they need, and say what `app.json` needs first. ([#2064](https://github.com/coralogix/ng-native/pull/2064), [#2057](https://github.com/coralogix/ng-native/issues/2057))

  `--format deb` stopped for want of `--maintainer`. Every Linux package needs `expo.description`, and a `deb`, an `rpm` or a Flatpak needs `expo.ios.bundleIdentifier`.

- A macOS or Linux desktop app can ship files inside its package with the `@ng-native/desktop` plugin's `resources` option, and run a program among them. ([#2047](https://github.com/coralogix/ng-native/pull/2047), [#2041](https://github.com/coralogix/ng-native/issues/2041))

  Each resource is copied into the `.app` or the Linux package, and a dev run links to it. `{os}` and `{arch}` in its `from` take a build per target. In `capabilities.spawn`, a program or a literal argument that starts with `{resources}/` is a file among them, wherever the app is installed, and `Processes.resources` is their folder. On macOS `package` signs each Mach-O file among them before the app, keeping the entitlements it is signed with but `get-task-allow`. A Mac App Store build still spawns nothing.

  An rpm no longer installs build id links, which two packages that ship the same program would both own.

- A macOS or Linux bundle no longer prints Metro warnings that Expo's `package.json` is invalid. ([#2062](https://github.com/coralogix/ng-native/pull/2062), [#2055](https://github.com/coralogix/ng-native/issues/2055))

  `@ng-native/metro`'s desktop runtime named three of Expo's files with a `.js` that Expo SDK 58's `exports` adds too. Metro warned about each, then found the file another way, so the bundle itself worked.

- The `@ng-native/nx:sync-native-modules` sync generator no longer adds a native module to an app when only a library's Node tests, their setup or its tools' root config files import it. ([#2061](https://github.com/coralogix/ng-native/pull/2061), [#2054](https://github.com/coralogix/ng-native/issues/2054))

  A library made by `nx g @ng-native/nx:library` imports `@ng-native/testing` in its test and its Vitest config, and that package has native code. In an integrated workspace, an app that used such a library was out of sync: `start`, `export` and `prebuild` could stop in CI, and `nx sync` added `@ng-native/testing` to the app's `dependencies`, which links its native module into the app.

  A module counts as before when any other file of the library names it, or no file does. The files that do not count are `.test` and `.spec` files, `test-setup` files, and a tool's `.config` file at the library's root, with any JavaScript or TypeScript extension. The generator only adds, so if `nx sync` added `@ng-native/testing` to an app's `dependencies`, remove it there by hand.

### ❤️ Thank You

- Ashley Hunter