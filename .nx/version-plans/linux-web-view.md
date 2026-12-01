---
__default__: patch
---

On Linux, `<web-view>` now shows a page, in a desktop host built from source where WebKitGTK 6.0 and its headers are installed.

Before, the Linux host mounted `react-native-webview`'s view as an empty box. It is now a WebKitGTK web view with the library's iOS events (`loadingStart`, `loadingFinish`, `loadingError`, `loadingProgress`, `httpError`, `message`, `shouldStartLoadWithRequest`, `openWindow`, `contentProcessDidTerminate`), its injected scripts and its commands, as the macOS host's is over WKWebView, and `incognito` keeps a view's cookies and storage out of every other view's. The prebuilt Linux host has no web view, since it is built on AlmaLinux 9, which has no WebKitGTK 6.0: an app with `react-native-webview` builds its host from source, and `npm run linux` warns when that build finds no WebKitGTK. A `.deb` of a host that links WebKitGTK depends on `libwebkitgtk-6.0-4`.

Where WebKitGTK differs from WKWebView: a `source`'s `method` and `body` are not sent, `loadingStart` comes as the page's load starts, and the app is asked about a frame's navigation as about the page's own, with `isTopFrame` true, since WebKitGTK does not say which frame a navigation is in. `originWhitelist` applies to a frame's page too.
