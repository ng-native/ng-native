## 0.31.0 (2026-12-01)

### 🩹 Fixes

- On Android, a shortcut on a key a scroll view scrolls with, such as Alt with an arrow key, fires while the focus is in the scroll view, unless text is being edited. ([#2034](https://github.com/coralogix/ng-native/pull/2034))

  The scroll view took the key first, so `shortcut="alt+ArrowDown"` scrolled it to its end instead. With a modifier, a shortcut on an arrow key, `Space`, `Home`, `End`, `PageUp` or `PageDown` now goes before the focused view and the scroll views around it, and holding the keys down fires it once. Any other shortcut still goes after the focused view.

- On iOS with React Native's older animated module, a transform changed again and again and then taken away is drawn taken away, where the view could stay where it had been moved until something else in the app was animated. ([#2033](https://github.com/coralogix/ng-native/pull/2033))

  React Native uses that module unless `cxxNativeAnimatedEnabled` is on, and Expo Go for SDK 58 has it off. A view whose transform, opacity or background is changed again within a second of the last change is handed to a native animated graph, which paints the changes after that. One that needs another graph, such as a transform with other entries or none, is now drawn with nothing else to animate, and so is a transform of nothing set on a view an animation has let go. The module draws when a value is set, when an animation starts, stops or runs, or when an event feeds a value, and making one of these graphs did none of those. Graphs driven by a scroll view are as they were.

- On macOS and Linux, a `<text>` whose words are a fraction of a point wider than its box no longer draws on one line in a box two lines high. ([#2037](https://github.com/coralogix/ng-native/pull/2037), [#2036](https://github.com/coralogix/ng-native/issues/2036))

  Measuring broke the line, since the text did not fit, but drawing laid it out with half a point of slack (which keeps a line that fitted from wrapping in a box Yoga rounded down) and so fitted it on one line, leaving an empty line under it. The desktop host now draws a paragraph with the lines its box was measured for: when the layout with the slack is not the box's height, it takes the layout at the box's own width, or half a point under it, if that one's height is closer. `onTextLayout`'s lines are still read with the slack alone.

- On Linux, `<web-view>` now shows a page, in a desktop host built from source where WebKitGTK 6.0 and its headers are installed. ([#2038](https://github.com/coralogix/ng-native/pull/2038), [#2035](https://github.com/coralogix/ng-native/issues/2035))

  Before, the Linux host mounted `react-native-webview`'s view as an empty box. It is now a WebKitGTK web view with the library's iOS events (`loadingStart`, `loadingFinish`, `loadingError`, `loadingProgress`, `httpError`, `message`, `shouldStartLoadWithRequest`, `openWindow`, `contentProcessDidTerminate`), its injected scripts and its commands, as the macOS host's is over WKWebView, and `incognito` keeps a view's cookies and storage out of every other view's. The prebuilt Linux host has no web view, since it is built on AlmaLinux 9, which has no WebKitGTK 6.0: an app with `react-native-webview` builds its host from source, and `npm run linux` warns when that build finds no WebKitGTK. A `.deb` of a host that links WebKitGTK depends on `libwebkitgtk-6.0-4`.

  Where WebKitGTK differs from WKWebView: a `source`'s `method` and `body` are not sent, `loadingStart` comes as the page's load starts, and the app is asked about a frame's navigation as about the page's own, with `isTopFrame` true, since WebKitGTK does not say which frame a navigation is in. `originWhitelist` applies to a frame's page too.

- Children that change places while their number stays the same are laid out where they are now, where rows with the same layout styles stayed where they had been. ([#2032](https://github.com/coralogix/ng-native/pull/2032))

  This is a list sorted or put in another order by `@for`, or children put in another order by the CSS `order` of a flex container. The new order was committed, but React Native keeps the layout of a view given all its children in one call when their number and the layout style in each place are as they were. A view whose child list changes with its length the same, or whose `order` puts its children in another order, is now given them one at a time, as React's renderer gives them, which lays it out again. Any other change to a view's children still gives them in one call, so a child that is only drawn another way costs no layout.

### ❤️ Thank You

- Ashley Hunter