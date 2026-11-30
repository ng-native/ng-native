## 0.30.0 (2026-11-30)

### 🚀 Features

- Prebuilt desktop hosts are now built for React Native 0.88.1 in place of 0.88.0, and `@ng-native/template-desktop` and desktop-only apps from the generators get 0.88.1, so a desktop app still on `react-native` 0.88.0 builds its host from source until it moves to 0.88.1. ([#1922](https://github.com/coralogix/ng-native/pull/1922))

  The CLI takes a prebuilt host only for the exact React Native version an app has, and 0.88.1 changes JSI and the Hermes version, so a 0.88.0 host cannot run an app on it. To keep using a prebuilt host, run `npx expo install expo@~58.0.24`, then `npx expo install --fix`, which moves `react-native` to 0.88.1; an app that also runs on iOS then regenerates `ios/` with `npx expo prebuild -p ios --clean`. Until then, `ng-native-desktop` builds the macOS host from source, and a Linux host only on Linux of the architecture it is for. `make-prebuilt.mjs` takes `--react-native <version>` to build a host against a version the app does not have.

- `corner-shape: squircle` now gives a rounded corner Apple's continuous curve, on iOS and macOS, and `border-curve: continuous` now works on macOS as it did on iOS. ([#2017](https://github.com/coralogix/ng-native/pull/2017), [#2016](https://github.com/coralogix/ng-native/issues/2016))

  Before, `corner-shape` was dropped, and the desktop host never read `borderCurve`, so a view beside the system's own windows and controls had circular corners where theirs are continuous. `round` is the circular corner. Android and Linux have no continuous curve and keep round corners, and any other shape is refused with a warning.

- `scrollbar-color: transparent transparent` now hides a desktop scroll view's scroll bars and keeps their place, and `scrollbar-color: auto` draws them again. ([#2014](https://github.com/coralogix/ng-native/pull/2014), [#2013](https://github.com/coralogix/ng-native/issues/2013))

  A scroll bar shown only on hover used to move the content on a Mac set to always show scroll bars, or on a Linux desktop with classic ones: `scrollbar-width: none` gives the bar's strip to the content, so each hover laid the content out again. Hiding the bar with `scrollbar-color` keeps the strip, so nothing moves. The system colours a scroll bar, so any other colour is refused with a warning.


### 🩹 Fixes

- On macOS, a presented `<modal>` no longer commits its size again and again while it stays open, which kept one CPU core busy. ([#1939](https://github.com/coralogix/ng-native/pull/1939), [#1930](https://github.com/coralogix/ng-native/issues/1930))

  The modal's state update with the size it had just sent sent that size once more, so each commit started the next. A modal still sends its size when it opens, when its window resizes, and when its state holds a different one.

- Scrolling a `<virtual-list>` or `<section-list>` from an effect no longer makes the effect depend on the list's own state, which could run it again without end. ([#1999](https://github.com/coralogix/ng-native/pull/1999), [#1995](https://github.com/coralogix/ng-native/issues/1995))

  `scrollToOffset()`, `scrollToIndex()` and `scrollToEnd()` on a virtual list, and `scrollToLocation()` on a section list, read the list's signals. An effect that called one ran again when the list changed, such as when the user scrolled to other rows. `scrollToOffset()` and `scrollToEnd()` to rows that were not rendered failed with NG0103, "Infinite change detection".

  A scroll made from an after-render effect also replaces one the list queued in that render, which could come after it: back to the end of items that got shorter, or to hold its position with `maintainVisibleContentPosition`.

  An effect now runs again only for the signals it reads itself. One that should scroll when the items change has to read them, such as `this.messages(); this.list().scrollToEnd();`.

- A `<virtual-list>` no longer undoes a `scrollToOffset()` or `scrollToEnd()` made in the handler that makes its items shorter. ([#2002](https://github.com/coralogix/ng-native/pull/2002), [#1998](https://github.com/coralogix/ng-native/issues/1998))

  The list gets its new items at the next render, and could then scroll back to their end, after the app's scroll. On Android this undid a jump (`animated: false`) to an offset, and on iOS an animated scroll to one. The list now makes the app's scroll again after that render when its own would undo it, or when the app's was to past the new end. An animated scroll starts from the new end when the list was past it.

  The same goes for a list with `maintainVisibleContentPosition` when the handler adds or removes rows above the ones on screen: a jump to an offset goes to that offset in the new items, and an animated scroll starts from the held position.

- In the dark scheme, a later rule with a `light-dark()` in it now beats an earlier one of the same specificity, as in a browser. ([#2021](https://github.com/coralogix/ng-native/pull/2021))

  Before, when two rules both used `light-dark()`, the earlier rule's dark colour beat a plain colour the later rule set for the same property in the dark scheme. A `.danger { color: red; background-color: light-dark(…) }` after a `.card { color: light-dark(black, white) }`, for example, left the text white in dark mode. This applied to global, component and host sheets alike.

- On an iPad with a hardware keyboard, a `<pressable>`, a `<touchable-opacity>` and any view with `[focusable]="true"` take the keyboard's focus with UIKit's focus halo, and Space or Return presses the focused one as a tap would, opening a `[menu]` from iOS 17.4, where React Native's iOS views take no keyboard focus. ([#1948](https://github.com/coralogix/ng-native/pull/1948), [#1900](https://github.com/coralogix/ng-native/issues/1900))

  Needs `@ng-native/components`' pod: the views report themselves to its `NgNativeKeyboardFocus` module, which Expo Go does not have. Tab moves the focus between focus groups and the arrow keys within one, as in other iPad apps. A disabled view is not focused. A press sends the touch a tap at the view's middle would, so `(pressIn)` and `(press)` fire as for a tap, and a press that opens a `[menu]` fires no `(press)`, as a tap's does not. Full Keyboard Access, which moves the focus by its own rules, is not covered.

- On iOS 17.4 and later, `PressMenu.open()` opens a `<pressable [menu]>`'s menu from code, and a tap made on the element before its menu is ready opens the menu instead of doing nothing. ([#1901](https://github.com/coralogix/ng-native/pull/1901), [#1830](https://github.com/coralogix/ng-native/issues/1830))

  A touch still opens the menu as it goes down, as SwiftUI's `Menu` does. From iOS 17.4 the `NgNativeMenus` module has `openPressMenu(nativeID)`, and its constants say so with `opensPressMenus`; it does nothing while the menu is already showing. A tap that the element takes before the clear button that opens the menu is laid over it now makes the module look for the element's view at once and open the menu. Before, that tap did nothing, and for an element shown after it was mounted the button could take up to 2 s to be laid. Before iOS 17.4, `open()` still returns false, with one warning in development.

- On macOS, an inset content card (`contentStyle="inset"`) runs up to 8 points from the window's top in a window made with `titleBar: 'hidden'` that has no toolbar, and a window whose sidebar has `[toggleButton]="false"` has no toolbar unless a header or history fills one. ([#1944](https://github.com/coralogix/ng-native/pull/1944), [#1908](https://github.com/coralogix/ng-native/issues/1908))

  Before, a window with a split view always had a toolbar for the sidebar button, so the card started below it, about 52 points down. The toolbar now shows only while it holds the sidebar button, a `<native-header>`, or the back and forward chevrons. With a title bar that shows its title, or with a toolbar, the card still starts below them. Each window's toolbar also has an identifier of its own, so AppKit no longer carries one window's toolbar items into another's.

- `@ng-native/web-compat` now sets a library's inline boxes among the words around them, as a browser does: `If you use none, links would <button tuiLink>inherit text color</button> in tandem` is one paragraph that wraps past the link, where each run of words was a line of its own and the link a line of its own between them. The box sits on the paragraph's baseline, a link's icon and its words stay on one line, and a `<code>` or `<b>` beside it is a span of the paragraph. That holds in a `<p>` and for words written straight into a block beside a box. A component with no selector in a directory given as `sources`, as Taiga UI's examples are, is hosted by an inline `ng-browser-component`, laid out as a browser lays out `ng-component`, where it was a native view. A component with no selector anywhere else keeps its native `ng-component` host. ([#1961](https://github.com/coralogix/ng-native/pull/1961))

  A `::before` or `::after` box is inline until a rule gives it a display, as a browser's is, and a span that is an inline-block clipping what it holds, a line cut short with an ellipsis, is a box among the words.

- `@ng-native/web-compat` now draws white space inside a run of text in HTML's text elements as one space: a value written over several lines, JSON in a `<code>` say, is one line of words, where its line breaks were drawn. Where one run ends with a space and the next starts with one, both are still drawn. A `<text>` keeps its line breaks, as React Native's does, and so does a `<pre>` and a text element in one, `<pre><code>`, as a browser keeps them. An empty inline box at the start of a line, a `::before` with no content, puts nothing there, so the space after it goes as at any line's start. ([#1961](https://github.com/coralogix/ng-native/pull/1961))
- A desktop app no longer crashes in `PointerEventsProcessor` when a hovered view is freed while its pointer event is being dispatched. ([#2027](https://github.com/coralogix/ng-native/pull/2027), [#2020](https://github.com/coralogix/ng-native/issues/2020))

  React Native's `PointerHoverTracker` hands out a raw pointer to the newest clone of a hovered node and lets go of the `shared_ptr` it came from, so a commit from another thread could free the node before its leave event read its props. The desktop host now compiles a copy of that file which keeps the clones until the tracker's next event.

- A desktop app's spawn capability can declare a program in the user's home folder, such as `{ "program": "~/.local/bin/claude" }`. It is pinned against the account's home folder once, at startup, for tools that install there rather than system-wide. ([#1937](https://github.com/coralogix/ng-native/pull/1937), [#1936](https://github.com/coralogix/ng-native/issues/1936))
- `@ng-native/web-compat` now gives `Intl.NumberFormat` a `formatToParts` where the runtime has none, as Hermes on iOS has none, so Taiga UI's number input with a locale's digit groups no longer fails on a device with `undefined is not a function`. ([#1964](https://github.com/coralogix/ng-native/pull/1964))

  It names a number's digits, its group and decimal signs, its plus and minus signs, NaN and infinity as a browser does, and gives a currency, unit, percent or exponent part as a `literal`.

  HTML's elements the engine has no view of, `<aside>`, `<output>`, `<pre>` and the rest, no longer log "is not a known element" in development in an app with the package.

  `Intl.NumberFormat`'s own `formatToParts` on Android, which takes no `BigInt`, is given one as the number it is.

- `flattenSections` is exported from `@ng-native/components`, so sections can be built on `<virtual-list>` itself: its rows bound to `items`, and `[virtualListStickyLevel]` pinning the headers. Such sections do what `<section-list>` does not: a grid with `[virtualListFullLine]` giving each header and footer a line of its own, a horizontal or inverted list, rows that size themselves, `keyExtractor`, `maintainVisibleContentPosition` and viewability events. ([#2018](https://github.com/coralogix/ng-native/pull/2018))

  `<section-list>` is unchanged.

- In-app tests from `@ng-native/testing/device` now honour Vitest's `-t` test name filter, so a test it does not match is skipped rather than run. ([#1898](https://github.com/coralogix/ng-native/pull/1898), [#1897](https://github.com/coralogix/ng-native/issues/1897))

  The pattern reached the app as an empty object, which matched nearly every test name. A file with no test matching the pattern is now reported as skipped too, rather than failing the run with "The snapshot state ... is not found". This applies on iOS, Android, macOS and Linux.

- `startDeviceTests()` takes a `beforeMount` function that the device test host waits for before it mounts, such as `() => loadFonts(styles)`, so tests and their screenshots render in the app's own faces rather than in the fallback one. ([#1955](https://github.com/coralogix/ng-native/pull/1955), [#1952](https://github.com/coralogix/ng-native/issues/1952))

  The host calls it each time it mounts, as it does a `mount` function. When it rejects, the host still connects to Vitest, shows the error on screen, and fails each test file it is sent with that error; an app that would rather run in the fallback face catches the rejection itself, `() => loadFonts(styles).catch(() => undefined)`.

- `deviceTests()` and `devicePool()` take `screenshots.resolveScreenshotPath`, as in Vitest's browser mode, to choose where each `toMatchScreenshot()` reference is kept, such as a name per machine so CI's references and a laptop's stay apart. ([#1954](https://github.com/coralogix/ng-native/pull/1954), [#1951](https://github.com/coralogix/ng-native/issues/1951))

  It is given the screenshot's `name`, `ext`, `platform` (the OS the app runs on), `host` (`process.platform`, which Vitest names `platform`), the project's `root`, `testFileDirectory`, `testFileName` and `screenshotDirectory`, and returns a path, absolute or from the project's root. The capture and difference of a failure are written beside it. Without it, references stay at `__screenshots__/<test file>/<name>-<platform>.png` beside the test file.

- Device tests in a library outside the app read and write their snapshot files, which the pool now allows anywhere in the workspace Metro serves (`serverRoot`) rather than only in the app's project. ([#1953](https://github.com/coralogix/ng-native/pull/1953), [#1950](https://github.com/coralogix/ng-native/issues/1950))

  A `.snap` file is still refused inside `node_modules`, or where a symlink on its path leads outside that directory.

- In a test that runs inside the app, `render()` from `@ng-native/testing/device` now starts the first navigation of a router given in its `providers`, so a component whose template holds Angular's `<router-outlet>` shows its first route. ([#1977](https://github.com/coralogix/ng-native/pull/1977), [#1971](https://github.com/coralogix/ng-native/issues/1971))

  Before, the outlet stayed empty and `router.navigated` stayed `false` unless the component called `router.initialNavigation()` itself, though the same component mounted by the app navigated.

- On the desktop, fetching an update that takes many assets in a row from the update already kept, such as a JavaScript-only update to an app with several hundred images on macOS, no longer crashes the app. ([#2026](https://github.com/coralogix/ng-native/pull/2026))

  Each asset taken from the kept update called the next step from inside the last one, so the stack grew by one call per asset, and around 600 of them overflowed the network thread's stack on macOS (on Linux, several thousand). The assets are now taken in a loop, in the same order and with the same checks.

- On macOS and Linux, a desktop app running from the dev server no longer crashes when a reload reaches it while it is already reloading, such as the dev server's reload command sent twice in quick succession. ([#1934](https://github.com/coralogix/ng-native/pull/1934), [#1910](https://github.com/coralogix/ng-native/issues/1910))

  React Native's own reload ran for a host the runtime was still making or already tearing down, on a thread of its own that outlived the host, and crashed the app. Those reloads are now dropped: the reload already under way loads the latest bundle.

- On macOS and Linux the desktop host draws `@react-native-masked-view/masked-view`'s view itself, so `<gradient-text>` shows its background through its letters instead of as a solid box. ([#1946](https://github.com/coralogix/ng-native/pull/1946), [#1906](https://github.com/coralogix/ng-native/issues/1906))

  The view's children draw through its first child, which is not drawn itself, as on iOS: a layer mask on macOS and a snapshot mask on Linux. `<masked-view>` is no longer reported absent on macOS, and `ng-native-desktop run` and `package` no longer list `@react-native-masked-view/masked-view` as having no desktop code.

- On macOS and Linux, a bundle is compiled for Hermes, the engine the desktop host runs, as an iOS or Android bundle already is. Before, nothing named the engine for a desktop bundle, so Expo's Babel preset compiled it for an engine without named capture groups and numbered each regular expression's groups one literal at a time. A pattern a library puts together from several literals at run time then had a back-reference pointing at the wrong group: `marked` stopped reading bold, italic and strikethrough after inline code in a paragraph, so `<markdown>` drew `**bold**` with its asterisks. ([#2006](https://github.com/coralogix/ng-native/pull/2006), [#2004](https://github.com/coralogix/ng-native/issues/2004))

  Class fields, private methods and the other syntax Hermes runs as written are no longer compiled down in a desktop bundle either. A request that names an engine keeps it.

- On macOS, an `expo-image` whose URL once answered with something other than an image, such as a captive portal's sign-in page or an empty body, loads the image again on the next try instead of failing from the cache. ([#2025](https://github.com/coralogix/ng-native/pull/2025))

  The response was kept in the cache before it was decoded, so the image failed on every later load with no request made: until the cache was cleared under the default `disk` policy and `memory-disk`, which outlast a relaunch, and until the app quit under `memory`. Only a response that decodes as an image is kept now, and a cached entry that does not decode, such as one an earlier version kept, is dropped when it is read.

- On macOS and Linux, a library in the app's own workspace has its Fabric codegen run again when its component spec changes. Before, the desktop host kept a linked library's codegen by its name, version and folder, so a prop added to a local library's spec was not picked up until its version changed or the cache was deleted: the view failed to compile against the old `Props.h`, or the prop was dropped. An installed package is cached as before. ([#2003](https://github.com/coralogix/ng-native/pull/2003), [#2000](https://github.com/coralogix/ng-native/issues/2000))
- `ng-native-desktop run` and `package` no longer warn that `@react-native-async-storage/async-storage` and `react-native-gesture-handler` have no desktop code, since the host's core answers their native modules on macOS and Linux. ([#1942](https://github.com/coralogix/ng-native/pull/1942), [#1925](https://github.com/coralogix/ng-native/issues/1925))

  The warning said their native modules were absent and suggested adding them to `deny`, though async-storage's store and the gesture handler's recognisers work on both desktop OSes. A dependency the host does not answer is still listed.

- On macOS and Linux, AsyncStorage no longer loses stored values when its storage file cannot be read, or when `mergeItem` meets JSON it cannot parse. ([#2024](https://github.com/coralogix/ng-native/pull/2024))

  A storage file that was cut short, held something other than a database, or could not be opened was read as an empty database, and the next `setItem`, `mergeItem` or `removeItem` replaced it with only the keys it set, and reported success. Those calls now fail with nothing written, and the file is read again on the next call. An empty file is still an empty database.

  `mergeItem` replaced the whole stored object with the merged one when either held a string with a lone surrogate, as `JSON.stringify` writes for a string cut in the middle of an emoji, or an integer of 2^63 or more. An integer that large now merges, as a number, as `JSON.parse` reads it. A value that cannot be parsed as JSON, stored or merged in, now fails the merge with nothing changed, as AsyncStorage does on iOS and Android, where before it was replaced.

- An app that links native desktop code builds its host again after `@ng-native/desktop` is upgraded. Its build folder was named for the app alone, so after an upgrade moved the package's native sources, CMake refused the folder configured from the old ones ("does not match the source ... used to generate cache") until it was deleted by hand. The folder is now named for the app and the install of the native sources, and one whose sources an upgrade has removed is cleared before the next build. ([#2011](https://github.com/coralogix/ng-native/pull/2011), [#2010](https://github.com/coralogix/ng-native/issues/2010))
- With `@ng-native/web-compat`, a library's stylesheet now matches `:checked` and `:indeterminate` by a checkbox's or a radio's state as it changes: a tap, a script setting `checked` or `indeterminate`, a form binding, another radio of the group being checked, and a form reset. ([#1957](https://github.com/coralogix/ng-native/pull/1957))

  Before, a library's `:checked` rule matched only the `checked` attribute the control started with, so Taiga UI's checkbox filled in when tapped but never drew its tick.

  A library's `:placeholder-shown` now matches a field with a placeholder and no text, following what is typed, a script setting its value, the placeholder coming or going, and a form reset: Taiga UI rests a field's label inside it until something is typed.

  `Engine.setControlState` is new: it says a control's state for `:checked`, `:indeterminate` and `:placeholder-shown`, apart from the attribute of the same name, for a package that keeps one.

- A `calc()` of tokens in which a token holds a length in `em` or a viewport unit now works, where it was dropped: `calc((var(--height) - var(--line)) / 2)` with `--line: 1.4em` is worked out against the font size where the sum is used, as a browser does, whether it is a declaration or a custom property that holds the sum. An `em` or a viewport unit written beside a token is worked out the same way. One such unit can be in a sum: a sum of an `em` and a `vw` is dropped, with a warning at build time where both are written in it. ([#1958](https://github.com/coralogix/ng-native/pull/1958))

  A custom property that holds a `clamp()` of tokens, such as Taiga UI's `--t-zoom: clamp(0, (var(--tui-font-scale-factor, 1) - 1.4999) * 10000, 1)`, is no longer dropped at build time. It is worked out on device as `min()` and `max()` of tokens already were, and so is a `clamp()` of tokens written in a declaration.

  Reading a custom property that holds a length in `em` from script, with `getPropertyValue` or `Engine.token`, now gives its text, such as `1.4em`, where it gave `[object Object]`.

- `@ng-native/web-compat` now gives a library's paragraphs, headings, lists, `<blockquote>`, `<figure>`, `<pre>`, `<hr>` and `<fieldset>` the margins, heading sizes and weights a browser's own stylesheet gives them, a list's indent on the side its text starts and a `<pre>` the platform's monospace font, under every rule an app or a library writes. Taiga UI's examples space their text by them, and were drawn with no space between paragraphs. `@ng-native/fabric` exports these rules as `BROWSER_STYLES` and applies them to an element with `Engine.giveBrowserStyles`. ([#1960](https://github.com/coralogix/ng-native/pull/1960))
- `@ng-native/platform` now sets a bound `font: var(--token)`, `[style.font]="'var(--tui-font-heading-1)'"`, from the token's whole font as the same declaration in a stylesheet is set: size, family, style, weight and line height. It was dropped with a warning, and Taiga UI's typography examples were drawn in one size. ([#1958](https://github.com/coralogix/ng-native/pull/1958))
- `@ng-native/fabric` now works out a length bound as a style that is a `calc()`, `min()` or `max()` of tokens, `el.style.fontSize = 'calc(1.25rem + var(--tui-font-offset))'` as Taiga UI's fluid typography sets one, where the tokens are known, as the same sum in a stylesheet is. It was sent to native as text, which Android's text field crashed the app on. The same holds for one a script sets on an element's `style` in an app with `@ng-native/web-compat`. One that compares an `em`, a viewport unit or a percentage in `min()` or `max()`, or holds a percentage of a property with no box for it, such as `font-size`, is refused with a warning in development, as a stylesheet refuses it, and the value set before stays. ([#1967](https://github.com/coralogix/ng-native/pull/1967))
- `@ng-native/web-compat` now draws a background of one image in a library's stylesheet, `background: url('/wallpaper.jpg') center / cover`, as the platform's image under what the box holds, which was dropped with a warning before. ([#1962](https://github.com/coralogix/ng-native/pull/1962))

  It fills the box as `cover`, `contain` or `100% 100%` says, or repeats the image, and its address is resolved against the page's as an `<img>`'s is. A size in points is drawn at the image's own size, a position other than the middle (the top left corner for a repeated image) is not read, a repeat on one axis alone repeats on neither, an image repeated with `round` or `space` is repeated as `repeat` repeats it, and a `contain`ed image that repeats is drawn once, each with a warning in development. A background image under a mask is not drawn, which is said once. An app's own stylesheet still refuses a `url()` background, which nothing draws there.

  Android's image view is given the background image as a list of sources, which it reads, where one source crashed the app.

- On iOS, Android and the desktop, a plural, select or other ICU message in a template renders again on Angular 22.3, where each one threw `Action failed because the element is clobbered`, and a page presented over the tab bar keeps the `errorComponent` Angular 22.3 added to a route. ([#1928](https://github.com/coralogix/ng-native/pull/1928))

  Angular 22.3 checks that each node it walks while reading an ICU case links back to its parent and previous sibling. The stand-in document `@ng-native/platform` parses those cases in now has both links. A presented page's copy of its route keeps `errorComponent`, as it keeps `component`. A route above the page drops it, as it drops `component`. The repository's own Angular pins move to 22.3.0, which new apps already install.

- On Android, a `<virtual-list>` scrolled just after its rows grow no longer stops at the end of the old rows. ([#2007](https://github.com/coralogix/ng-native/pull/2007), [#2001](https://github.com/coralogix/ng-native/issues/2001))

  Android can run a scroll sent after a render before it mounts that render's rows. This stopped three kinds of scroll short: a jump (`animated: false`) past the old end with `scrollToEnd()`, `scrollToIndex()` or `scrollToOffset()`, an animated `scrollToEnd()` when the rows grew by more than the viewport, and the list's own scroll to hold its position near the end with `maintainVisibleContentPosition`. The list now makes such a scroll again two frames later, once the rows are mounted, unless the app or the list has scrolled it again, or the user has started dragging it.

- `toMatchScreenshot()` and `screenshot()` from `@ng-native/testing/device` now wait for the platform to mount the view of a node the test just rendered, within their `timeout`, instead of failing at once with `No view with tag <n>`. ([#1932](https://github.com/coralogix/ng-native/pull/1932))

  On Android, the views of a commit mount on the UI thread, which can be after the frame `render` waits for, so a screenshot taken straight after `render` sometimes found no view. A node whose view never mounts still fails at the `timeout`, with the platform's error. Any other capture error still fails at once.

- The repository has moved to [coralogix/ng-native](https://github.com/coralogix/ng-native). Each package's `repository` field, the iOS podspecs' source and the documentation's links now point there. Security reports go to security@coralogix.com, as SECURITY.md describes. ([#1907](https://github.com/coralogix/ng-native/pull/1907))
- `@ng-native/web-compat` now fills a `<progress>` to its value, as a library styles one with `::-webkit-progress-value` or `::-moz-progress-bar`: the bar is a box in the element, as wide a share of it as `value` is of `max`, and follows the value however it is set. With no value the element is `:indeterminate`. `value`, `max` and `position` are read and written as a browser's are. ([#1963](https://github.com/coralogix/ng-native/pull/1963))

  A component in a directory given as `sources` now has its styles read as a library's are, `::before`, `::after`, masks and background images included, where they were refused.

- When a page of another tab is presented over the tab in front, a route above the page that has a param of the same name as the page's, such as `:id` with `track/:id` under it, now gives its guards and resolvers its own value, as in the tab. Before, they were given the page's value. ([#2022](https://github.com/coralogix/ng-native/pull/2022))
- A page of another tab presented over the tab in front after `router.resetConfig()` now runs the routes the router was given in the reset. Before, a page presented once before the reset kept the copy of its old routes: with the routes read back from `router.config`, the sheet came up empty, or a page such as `library/new` was matched by `library/:id`, and with the tab's routes replaced, the old guards and page ran. A url naming a page whose route the reset took away now fails as Angular does for any url with no such route. ([#2023](https://github.com/coralogix/ng-native/pull/2023))
- `nx typecheck` for a library from `nx g @ng-native/nx:library` in the TypeScript preset no longer fails with `TS2354: This syntax requires an imported helper but module 'tslib' cannot be found` at each of its components. ([#1976](https://github.com/coralogix/ng-native/pull/1976), [#1973](https://github.com/coralogix/ng-native/issues/1973))

  The library's `tsconfig.typecheck.json` now sets `importHelpers` to `false`. A library generated before this takes the same line by hand.

- `nx add @ng-native/nx` in a pnpm workspace that lists Nx as `catalog:` now adds `@nx/expo` at the version of the Nx that is running. ([#1975](https://github.com/coralogix/ng-native/pull/1975), [#1970](https://github.com/coralogix/ng-native/issues/1970))

  Before, it copied `catalog:` to `@nx/expo`, which has no entry in the workspace's catalog, and the install stopped with `ERR_PNPM_CATALOG_ENTRY_NOT_FOUND_FOR_SPEC`. The same holds for any other way of listing Nx that is not a version or a range, such as `workspace:*`. Move the version into the catalog afterwards if the workspace keeps every version there.

- `@ng-native/web-compat` now tells a listener a script added with `addEventListener` for an event native sends, such as `focusin`, the DOM event a browser gives, with `target`, `currentTarget` and `composedPath()`, the path it went up from where it was sent. Taiga UI's dropdown reads `composedPath()[0]` of the `focusin` its text field hears to tell where the focus went. ([#1959](https://github.com/coralogix/ng-native/pull/1959))
- A `<modal [visible]="false">` made with a routed page no longer presents for a moment as the page opens. ([#2029](https://github.com/coralogix/ng-native/pull/2029), [#2028](https://github.com/coralogix/ng-native/issues/2028))

  A router outlet makes a page with `createComponent`, so the page's views are in the tree before its bindings have run. A commit landing in between read the modal's unset `visible` as showing, and the host presented it, empty, for that one commit: on macOS an empty window flashed up. A modal now starts hidden, and its `visible` binding's first value says whether it shows.

- Metro's transform cache is now kept per project, so a second checkout or copy of an app no longer reuses the first one's transforms and bundles a DOM component from the other copy's path. ([#1941](https://github.com/coralogix/ng-native/pull/1941), [#1940](https://github.com/coralogix/ng-native/issues/1940))

  Metro keys a cached transform by the file's path relative to the project and its content, in a temp directory every project shares. A DOM component's reference is an absolute file URL, so the second copy pointed at the first copy's file. `expo export:embed` then failed, or packaged the other copy's version of the component. The first bundle of each copy after upgrading starts with a cold cache.

- `@ng-native/web-compat` now sends a field's `maxLength` to native as a number however it is written: `[attr.maxLength]`, as Taiga UI's number input binds it, wrote its text over the number, and Android's text field crashed the app on it. ([#1966](https://github.com/coralogix/ng-native/pull/1966))
- `@ng-native/web-compat` now draws a box's `mask-image` of one SVG, as Taiga UI and Iconify write their icons: the SVG is drawn in the colour the box would paint, sized and placed as the mask's first layer is, under what the box holds. Taiga UI's icons, a checkbox's tick, an accordion's chevron and a notification's symbol among them, were drawn as nothing before. ([#1956](https://github.com/coralogix/ng-native/pull/1956))

  A `data:` URL is read where it is, and any other is fetched against the page's address once for all the boxes that name it, and again for a box named later where that fetch failed. A box whose mask image cannot be fetched paints no background of its own, and nothing is drawn for its mask.

  A drawing's `stroke-linecap` and `stroke-linejoin`, set on the `<svg>` as Lucide's icons set them, are now handed down to its shapes, as SVG hands them down.

- A library's stylesheet, read as a browser reads it, now keeps a mask of one SVG image: `mask-image` of one `url()` or a token holding one, the first layer of `mask-size` and `mask-position`, and the `mask` shorthand. Taiga UI's `mask-size: calc(min(1em, 100%) + 10 * var(--tui-stroke-width)) min(1em, 100%)` is read too. No native view is sent them: `Engine.setMaskDrawer` is told each box's mask, settled against the box, and `@ng-native/web-compat` draws it. A gradient or a second layer is dropped with a warning, as before. ([#1956](https://github.com/coralogix/ng-native/pull/1956))

  A custom property that holds a `url()`, `--icon: url(icon.svg)`, is now kept as its text rather than dropped at build time.

  In an app's own stylesheet a mask is still dropped, and the warning now says to draw an icon with `<svg>` or `@ng-native/icons`.

- A `<markdown>` document no longer gives two of its blocks the same key, so a streaming one no longer logs Angular's `NG0955` duplicate-key warning in a development build when a chunk ends a paragraph and starts the next. ([#2019](https://github.com/coralogix/ng-native/pull/2019))

  Before, a block that changed could take the key of a block drawn already while another block took it too. A later edit that removed a block could then draw an image again in the view of another image and destroy the image's own view.

- A streaming `markdown` no longer splits a numbered list with blank lines between its items in two where a chunk ends just after an item's number, before its `.` or `)`, and keeps a paragraph whole when its next line starts with three or more `*` or `_`, as in `***Note:***`. ([#1895](https://github.com/coralogix/ng-native/pull/1895))

  Before, the stream kept such a block drawn as two until `streaming` was cleared, or until a chunk defined or changed a link reference. Now, as it already held a last line of only a number of up to nine digits and its `.` or `)`, it also holds one whose `.` or `)` has not arrived, and one of only three or more `*` or `_` with any spaces, until the line holds anything else or ends.

- A `font-size` or `line-height` set on a `<markdown>` element, by a class of the app's, now sizes the document's paragraphs, list markers, list items and table cells, as its `color` already did. ([#1980](https://github.com/coralogix/ng-native/pull/1980), [#1979](https://github.com/coralogix/ng-native/issues/1979))

  Before, those elements set 16px on a 23px line themselves, so the element's size never reached them. The default is unchanged, and a heading keeps the size of its level. An element whose default class `classes` replaces now takes the document's size where its own class sets none; before it had no size.

- On macOS, a window the app opens, its main window included, waits up to 0.3 seconds for its content to have the title bar's safe areas and its native controls' sizes before it first shows, so content padded by `--safe-area-inset-titlebar-leading` starts clear of the window controls. ([#1945](https://github.com/coralogix/ng-native/pull/1945), [#1904](https://github.com/coralogix/ng-native/issues/1904))

  A window whose content has not settled by then is shown anyway, and its content can still move as the values arrive. The host's own fallback window already waited the same way, and a splash screen the app holds still keeps the window hidden. On the reporter's probe with `titleBar: 'hidden'`, the inset reached the app before the first frame instead of after it, with the first frame at the same time.

- `watchSurface()` in `@ng-native/platform` says whether the surface an app was started on has stopped, for an app that waits for something, such as `loadFonts()`, before it calls `mount()`. ([#1997](https://github.com/coralogix/ng-native/pull/1997), [#1993](https://github.com/coralogix/ng-native/issues/1993))

  An app mounted on a surface that has already stopped, as when Android recreates the activity during the wait, keeps running with nothing on screen. Call `watchSurface(Number(rootTag))` before the wait, and do not call `mount()` when its `stopped` is true afterwards. An app that mounts at once does not need it. When React Native's renderer is first loaded during the wait, a stop after that is not seen until something calls `watchSurface()` or `mount()` again.

  The device test host in `@ng-native/testing/device/host` no longer mounts when its surface stopped during `beforeMount` and no other surface replaced it.

- `@ng-native/testing`'s Vitest plugin now keys Vitest's cache of compiled modules by the compiler in `@ng-native/metro` and by the libraries and directories `@ng-native/web-compat` reads as a browser's. A test run after either changed compiled each module again only where its own text had changed, and the rest ran what the old compiler made of them. ([#1965](https://github.com/coralogix/ng-native/pull/1965))
- On macOS, `<visual-effect>` from `@ng-native/components` draws one of the system's translucent materials behind its children, as an `NSVisualEffectView`: with the default `behind-window` blending, the desktop shows through it, blurred, as it does through a sidebar, without a `<split-view>`. ([#1927](https://github.com/coralogix/ng-native/pull/1927), [#1926](https://github.com/coralogix/ng-native/issues/1926))

  It takes `material` (`sidebar` by default, or another `NSVisualEffectMaterial` by name, such as `under-window-background` or `hud-window`), `blendingMode` (`behind-window` or `within-window`), `state` (`follows-window`, `active` or `inactive`) and `emphasized`, and its `border-radius` rounds the material. On Linux, iOS and Android it is a plain view.

- `virtual-list[virtualListNumColumns]` takes `[virtualListFullLine]`, a function of each item and its index that gives a row a line to itself across the grid, as a sticky row already has: a header that scrolls with its items rather than pinning, or a footer under them. The row after it starts a new line, and `scrollToIndex`, separators and the content's size count it as its own line. ([#2008](https://github.com/coralogix/ng-native/pull/2008))

  Before, only a sticky row spanned the grid, so a header that did not pin was laid out as one more item in a column.

- `<virtual-list>` counts its footer in the size of its content. It read that size from a `contentSizeChange` event that native never sends a scroll view, so the list only ever knew its header and rows: `endReached` fired a footer's height early, and a list holding its place with `maintainVisibleContentPosition`, a sticky row or a jump made by the app stopped short of the end by the footer's height. The size now comes from the layout of the list's content view, as `<scroll-view>` reads its own. ([#2009](https://github.com/coralogix/ng-native/pull/2009), [#2005](https://github.com/coralogix/ng-native/issues/2005))

  `(contentSizeChange)` on a `<virtual-list>` is now an output that fires with the content's width and height, where before it never fired.

- A view takes a `tooltip`: the words shown beside the pointer once it rests on the view, so an icon button can say what it is. `<view tooltip="Hide the sidebar">`, and the same on a `<pressable>` or any other element with the view's inputs. ([#1981](https://github.com/coralogix/ng-native/pull/1981), [#1978](https://github.com/coralogix/ng-native/issues/1978))

  On macOS it is the view's AppKit `toolTip` and on Linux GTK's tooltip text. The web host sets the element's `title`. iOS and Android have no tooltip and ignore it. A view with a tooltip is mounted as a view of its own on the desktop, as one with a cursor or a context menu is.

- On macOS, `trafficLightPosition` in a window's options places the window controls, as Electron's option of the same name does: `provideMainWindow({ titleBar: 'hidden', trafficLightPosition: { x: 18, y: 28 } })` puts the close button's top-left 18 points in and 28 down, with the minimise and zoom buttons beside it. ([#1931](https://github.com/coralogix/ng-native/pull/1931), [#1929](https://github.com/coralogix/ng-native/issues/1929))

  The title bar grows to hold them, they stay there as the window resizes, becomes key and leaves full screen, and `--safe-area-inset-titlebar-leading` follows them. Linux and iPadOS ignore it.

- `TextRecognition` in `@ng-native/expo/text-recognition` gains `scanDocument()`, which opens VisionKit's document camera on iOS and answers each scanned page's image and the text read in it. ([#1902](https://github.com/coralogix/ng-native/pull/1902))

  The pages are JPEGs in the app's caches directory, read with the same `languages` and `level` as `recognize`, and cancelling answers no pages. The new `scannerAvailable` signal is false where there is no document camera (the iOS simulator, macOS, Android and the web), and there `scanDocument` answers no pages without opening anything. The app needs `NSCameraUsageDescription` in its iOS `infoPlist`.

- `@ng-native/testing` adds `fakeLanguageModel()`, a scripted on-device model to provide as `LanguageModel.SOURCE`, so a test can cover a chat or a service built on `@ng-native/expo/language-model` in Node. ([#1899](https://github.com/coralogix/ng-native/pull/1899))

  Each turn takes the next reply the test gives with `reply()`: a string, the tool calls the model makes and then its text, or a failure with a native `code`. A turn with no reply given yet waits for one, so the streaming state can be checked first. `requests` lists every turn asked, with its session's configuration, and `setAvailability()` changes what the platform reports.

- New apps from `@ng-native/template`, `ng add @ng-native/schematics` and `@ng-native/nx`'s `application` generator now get `react-native` 0.88.1, which the newest Expo SDK 58 patches expect, so they no longer crash at launch on iOS with `Symbol not found: _OBJC_CLASS_$_RCTStatusBarAppearance`. ([#1917](https://github.com/coralogix/ng-native/pull/1917), [#1905](https://github.com/coralogix/ng-native/issues/1905))

  `expo@58.0.24` and later bring `expo-modules-core@58.1.0`, which links a class React Native 0.88.0 does not have. An existing app on `react-native` 0.88.0 that installs one of those Expo patches crashes the same way on iOS: run `npx expo install --fix`, then regenerate `ios/` with `npx expo prebuild -p ios --clean`. The generators keep a workspace's own `react-native` 0.88.x without a warning.

- `@ng-native/web-compat` now gives an SVG shape with no attributes of its own, such as `<circle class="spinner" />` sized by a stylesheet, the geometry a shape has by default. Before, Android's native shape views crashed drawing one. ([#1968](https://github.com/coralogix/ng-native/pull/1968))
- `<sidebar>` takes `[toggleButton]="false"`, which leaves the sidebar button out of the window's toolbar on macOS and its header bar on Linux, for an app that draws its own. ([#1938](https://github.com/coralogix/ng-native/pull/1938), [#1918](https://github.com/coralogix/ng-native/issues/1918))

  View > Show Sidebar, its shortcut and `[(collapsed)]` still work. On macOS the toolbar keeps its sidebar tracking separator. iOS, Android and the web host ignore it.

- `<sidebar-section>` takes `[(collapsed)]`, which starts a collapsible section folded, folds or opens it from code, and follows the user folding or opening it, on macOS, Linux and where the sidebar is drawn. ([#1943](https://github.com/coralogix/ng-native/pull/1943), [#1909](https://github.com/coralogix/ng-native/issues/1909))

  It is `false` by default. The section takes the app's value when it is first shown and whenever the value changes, and otherwise stays as the user left it. A section that is not collapsible, or has no title, always shows its items. On macOS and Linux the user folding or opening a section sends `topSidebarSectionCollapse` with `{ collapsed }`.

### ❤️ Thank You

- Ashley Hunter
- Dor Peled
- Frank Kuhn @phr4nky