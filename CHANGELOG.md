## 0.33.0 (2026-12-03)

### 🚀 Features

- `<view>`, `<text>` and the other primitives cost less to create and hold, because their inputs, their press outputs and a touchable's `pressed` and `hovered` signals are made only when an element binds, listens to or reads them, and the inputs of `ViewBase`, `TouchableBase` and `Text` are no longer Angular signals. ([#2071](https://github.com/coralogix/ng-native/pull/2071))

  Creating 1,000 rows of a view and two texts takes about 40% less time on macOS and 30% less on the iOS simulator, and those rows take about half the memory.

  Reading one of these inputs is still a call on its element, `view.accessibilityLabel()`, and a `computed`, a template or an `effect` still follows it. What breaks:

  - The reader is no longer an `InputSignal`: `isSignal()` is false for it, and passing it where a `Signal` is typed, such as to `toObservable`, no longer type-checks. Wrap it instead: `toObservable(computed(() => view.accessibilityLabel()))`.
  - The reader must be called on its element. One taken off it (`const read = view.accessibilityLabel; read()`, or `computed(view.accessibilityLabel)`) throws a `TypeError`.
  - `press`, `pressIn`, `pressOut` and `longPress` are an `OutputRef`, no longer an `OutputEmitterRef`, so passing one where an `OutputEmitterRef` is typed, such as to `outputListened` from `@ng-native/device`, no longer type-checks. Subscribing, `outputToObservable` and template listeners work as before.
  - A class extending `ViewBase`, `TouchableBase` or `ControlBase` cannot redeclare one of these inputs with `input()`.


### 🩹 Fixes

- On Android 16 and later, closing a `native-search-bar` open in a `native-header` with Back now takes two presses while the keyboard is up, one to hide the keyboard and one to close the field, instead of three. ([#2085](https://github.com/coralogix/ng-native/pull/2085), [#2080](https://github.com/coralogix/ng-native/issues/2080))

  The press after the keyboard hid only took the field's focus, because the field handles that press natively and React Native never hears of it. A blur the page did not ask for with `blur()`, arriving while the field is open in the screen in front and the keyboard is down, now closes the field as Back does. With no keyboard showing, one press closes it.

- A list whose rows have the same classes is styled faster when it first renders or is restyled as a whole. In the Node benchmark, a list of 300 rows commits its first frame in about 36 ms instead of 47 ms when styled with common Tailwind utilities, and in about 54 ms instead of 67 ms with composed ones, and is restyled for dark mode in about 28 ms instead of 32 ms. Elements that a selector such as `:nth-child()`, `:first-child`, `+`, `~`, `:has()` or `:empty` can match are styled as before, and the rest of the app still gets the speed-up: a Tailwind `space-y-*` or `divide-*` rule slows only the children of the element that has the class. A rule of that kind that does not require a particular class, id, element name or attribute of the element it styles or of an element over it, such as `:nth-child(odd)`, `* + *` or `.a ~ *`, turns the speed-up off for every element its stylesheet applies to. ([#2072](https://github.com/coralogix/ng-native/pull/2072))
- Where the JavaScript engine offers a garbage collection to call, as Hermes does, the engine asks for one once 500 or more views have been destroyed since the last, a second after the last commit that changed something. A removed view's native memory is freed only when its JavaScript handle is collected, which Hermes otherwise leaves for as long as it likes: on the iOS simulator, an app that built and cleared 10,000 rows held about 470 MB afterwards, and now holds about 270 MB. The collection waits while the app keeps committing, as it does during a JavaScript animation, for up to 10 seconds, so an endless animation or a clock that ticks more than once a second does not put it off for good. ([#2072](https://github.com/coralogix/ng-native/pull/2072))
- On iOS and Android, `loadFonts()` and `Fonts.load()` now register a face whose file `expo-font`'s config plugin built into the app from that copy, under the same names as before, and fetch only the faces with no copy. A dev build otherwise fetches every face from Metro into the app's cache on each fresh install. ([#2079](https://github.com/coralogix/ng-native/pull/2079), [#2076](https://github.com/coralogix/ng-native/issues/2076), [#2077](https://github.com/coralogix/ng-native/issues/2077))

  To build a stylesheet's faces into the app, list their files in `expo-font`'s plugin: `["expo-font", { "fonts": ["./assets/fonts/Inter-Regular.ttf"] }]`. On Android the copy is matched by file name in the APK's `assets/fonts`, for files listed as plain paths whose names do not end `_bold`, `_italic` or `_bold_italic`; on iOS by file name in the app bundle, and a face with no copy there is fetched as before.

- A device test run with a launcher now launches the app once more when it exits before it connects, and fails only when the second launch exits too. The first exit, with its crash report where the launcher has one, is printed before the second launch. ([#2079](https://github.com/coralogix/ng-native/pull/2079), [#2076](https://github.com/coralogix/ng-native/issues/2076), [#2077](https://github.com/coralogix/ng-native/issues/2077))

  Before, the first such exit failed the run. A dev build's first launch on a fresh emulator can die in its own startup while the next one comes up.

- The desktop host mounts long lists faster. On macOS, putting a view among many siblings no longer looks through all of them, and on macOS and Linux nothing else on each insert or remove scans every child of the parent or checks a view that is not an SVG's as if it were. On macOS, building and clearing 10,000 rows no longer leaves the main thread busy for tens of seconds after the app has moved on, holding those rows' memory meanwhile. ([#2073](https://github.com/coralogix/ng-native/pull/2073))

  On macOS, children that a change moves within their parent stay where they are and are put in their new order in one step. React Native's differ moves a row by taking out and putting back every row between its old place and its new one, so swapping the second and the second-to-last rows of a list of 1,000 took about 170 ms and now takes about 20.

  `AppState.getCurrentAppState` now answers from the main thread on macOS and Linux, as it does on iOS, so its answer comes after the views of earlier changes are mounted.

- A packaged macOS app holds less memory after it shows and then drops a long list: about 155 MB instead of 335 MB after building and clearing 10,000 rows. React Native's differ builds a large change in one block of tens of megabytes, which macOS's allocator kept after it was freed. The app's `Info.plist` now turns that off (`MallocLargeCache` in `LSEnvironment`), which applies when macOS opens the app, not when its executable is run directly. ([#2073](https://github.com/coralogix/ng-native/pull/2073))
- `Array.prototype.toSorted` now works in an app on Hermes, where it threw `undefined is not a function` before. ([#2075](https://github.com/coralogix/ng-native/pull/2075))

  The Metro preset adds it with a polyfill that runs before `@angular/core`, along with `toReversed`, `toSpliced`, `with`, `findLast` and `findLastIndex`, each only when the runtime lacks it. Hermes already ships those five, so on iOS and Android they keep their built-in versions.

- On Android, `ui-menu` is now a button that opens a Material dropdown menu of its `ui-button`s, so one template opens a menu on iOS and Android. ([#2069](https://github.com/coralogix/ng-native/pull/2069), [#2067](https://github.com/coralogix/ng-native/issues/2067))

  The trigger is a Compose button with the menu's `label`, or its label slot, inside it, and `accessibilityLabel` becomes its content description. Each `ui-button` is a dropdown menu item that presses the button and closes the menu, greyed when SwiftUI's `disabled` modifier is set, and a press on one is reported to interaction observers as a click on that `ui-button`, as on iOS, while opening the menu is not reported. A `ui-divider` is a divider, and a `ui-section` is set apart by dividers under its `title`. Before, the menu drew its buttons in place of a trigger and never opened. `systemImage`, a button's `role`, a nested `ui-menu` and any other view among the items are still not drawn on Android.

- On Android, changing the system font size no longer restarts an app whose `app.json` lists `@ng-native/metro`'s config plugin, which now adds `fontScale` to the main activity's `android:configChanges`. ([#2084](https://github.com/coralogix/ng-native/pull/2084), [#2083](https://github.com/coralogix/ng-native/issues/2083))

  Before, Android recreated the activity, so the app started again on its first screen and lost what was typed. Now it keeps running and lays its text out again at the new size. The change applies from the next `expo prebuild`. A change of display size still restarts the app.

- On Android, `Dialogs.choose()` with more choices than fit as three buttons, counting the cancel, now shows a dialog of rows with the cancel as its button, and `provideNativeDialogs()` from `@ng-native/expo/dialogs` gives `Dialogs.ask()` a text prompt. ([#2087](https://github.com/coralogix/ng-native/pull/2087), [#2082](https://github.com/coralogix/ng-native/issues/2082))

  Before, `choose()` logged a console error and the platform dropped every button past the third, the added Cancel among them. The dialog of rows can be dismissed with Back or a tap outside, shows a `message` as a second line of its title, and does not paint a `destructive` choice red. `ask()` on Android still resolves to `null` without the provider, in Expo Go and in a build made before this module; with it, in a development or release build, it shows the platform's alert dialog with one line of text and OK and Cancel buttons. `dialogSource()` is exported from `@ng-native/device`.

- An iOS, Android, macOS or Linux bundle has one build of RxJS: `rxjs` and each of its entry points, such as `rxjs/operators`, now resolve to the same build wherever they are imported from. ([#2074](https://github.com/coralogix/ng-native/pull/2074))

  Angular's imports of `rxjs/operators` brought in RxJS's CommonJS build, about 190 modules, beside the ES5 build `rxjs` resolves to, and so did an import of `rxjs` from the app's own code. A release bundle is about 165 KB smaller on iOS, Android and macOS, and about 110 KB smaller on Linux, and an app that imports `rxjs` itself saves more. A web bundle already had one build.

- `DeepLinks.openSettings('notifications')` opens the app's notification settings, on Android through the `APP_NOTIFICATION_SETTINGS` screen and on iOS through the `app-settings:notifications` url. ([#2086](https://github.com/coralogix/ng-native/pull/2086), [#2081](https://github.com/coralogix/ng-native/issues/2081))

  On Android the screen has to be told the app's package name, which comes from `expo-application`'s native module; without it, or when the screen will not open, the app's own page in the system settings opens, as `openSettings()` with no argument does. On iOS the app's own page opens if the url will not. `DeepLinkSource.openSettings` takes the page as an optional argument, and the `AppSettingsPage` type is exported from `@ng-native/device`.

- In `@ng-native/web-compat`, `setHTML` and the other safe HTML methods now remove a `javascript:` URL with control characters before it. ([#2068](https://github.com/coralogix/ng-native/pull/2068))

  A browser's URL parser drops those characters, so such a URL still runs a script. Only whitespace was looked past before, and the link was kept.

  Text and `<markdown>` no longer block the app for seconds over a very long run of spaces, or of line breaks in `<markdown>`'s raw HTML. Nor does a URL `@ng-native/web-compat` reads over a long run of control characters, where the runtime's `URL` is not the URL Standard's.

  The CSS compiler no longer slows down exponentially over a run of comments in a rule, nor the ESLint plugin over one at the start of a file. A negative written out on a property that takes none, such as `width: -4px`, is now refused between comments as it is without them, where it could compile to 0. A file with code between a comment and its `'use dom'` is now linted as any other file, where it could be taken for a DOM component.

### ❤️ Thank You

- Ashley Hunter
- Gili Yaniv @gili-yaniv