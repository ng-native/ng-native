// react-native-webview's RNCWebView on Linux (the core's web-view.h), over WebKitGTK 6.0: a
// WebKitWebView driven from a WebViewConfig, sending the library's iOS events through `send`, as
// the AppKit host's NGNWebViewController does over a WKWebView.
//
// Built only where pkg-config finds webkitgtk-6.0 (NGN_WEBKIT, gtk/CMakeLists.txt): AlmaLinux 9,
// which the prebuilt host is built on, has no package of it.
//
// Where WebKitGTK differs from WKWebView:
// - A request carries its url and headers only: a source's `method` and `body` are not sent.
// - A page from a file goes, in any frame, only to a file the app may read beside it (WebViewFile's
//   `readAccess`). Nothing here stops it naming another file as an image or a style sheet.
// - A navigation does not say which frame it is in. Each one is taken as the top frame's: the app
//   is asked with `isTopFrame` true, and `originWhitelist` applies to a frame's page too.
//   loadingStart is sent as the page's load starts, which only the top frame's does, rather than
//   as the navigation is let go ahead.
#pragma once

#include "ngn/web-view.h"

#include <gtk/gtk.h>

#include <functional>
#include <memory>
#include <string>

namespace ngn::gtk {

struct WebSurface;

// A web view not made yet. `send(name, payload)` gets each event, `name` as the library's iOS view emits it ("message"); `openExternally` each
// url outside `originWhitelist`. Main thread. Dropping it refuses the navigations still waiting
// for the app.
std::shared_ptr<WebSurface> makeWebSurface(std::shared_ptr<NavigationLocks> locks,
                                           std::function<void(const std::string &name, folly::dynamic payload)> send,
                                           std::function<void(const std::string &url)> openExternally);
// Applies a config: the scripts when they change, and the source when it does. The first makes the
// web view, reading `incognito`, as a child filling `view` (null for one that is never shown, as in
// a test).
void applyWebSurface(WebSurface &surface, GtkWidget *view, const WebViewConfig &config);
// One of the library's commands: goBack, goForward, reload, stopLoading, injectJavaScript,
// postMessage, loadUrl, requestFocus and clearCache. clearHistory and clearFormData do nothing.
void webSurfaceCommand(WebSurface &surface, const std::string &name, const folly::dynamic &args);
// The WebKitWebView, or null before the first apply.
GtkWidget *webSurfaceWidget(WebSurface &surface);

} // namespace ngn::gtk
