#include "web-view.h"

#include "ngn/file-system.h"

#include <libsoup/soup.h>
#include <webkit/webkit.h>

#include <optional>
#include <set>
#include <utility>

namespace ngn::gtk {

struct WebSurface : std::enable_shared_from_this<WebSurface> {
  std::shared_ptr<NavigationLocks> locks;
  std::function<void(const std::string &, folly::dynamic)> send;
  std::function<void(const std::string &)> openExternally;
  std::optional<WebViewConfig> config;
  // The navigations waiting for the app.
  std::set<int> held;
  WebKitWebView *web{nullptr};
  WebKitUserContentManager *content{nullptr};
  bool messaging{false};
  // The pick holding the page's file, open while the page is shown, and what a page from a file
  // may navigate to: empty for no file at all.
  std::shared_ptr<FileAccess::Use> fileUse;
  std::string fileRead;
  // The navigation last let go ahead, whose type its loadingStart carries.
  std::string allowedUrl;
  std::string allowedType;
  // Whether the load under way has shown its page, and whether it failed or was cancelled before
  // it did: that one sends no loadingFinish.
  bool committed{false};
  bool failed{false};

  ~WebSurface();
};

namespace {

const char *const kHandler = "ReactNativeWebView";

std::string str(const char *text) {
  return text ? std::string(text) : std::string();
}

std::string navigationTypeName(WebKitNavigationType type) {
  switch (type) {
    case WEBKIT_NAVIGATION_TYPE_LINK_CLICKED:
      return "click";
    case WEBKIT_NAVIGATION_TYPE_FORM_SUBMITTED:
      return "formsubmit";
    case WEBKIT_NAVIGATION_TYPE_BACK_FORWARD:
      return "backforward";
    case WEBKIT_NAVIGATION_TYPE_RELOAD:
      return "reload";
    case WEBKIT_NAVIGATION_TYPE_FORM_RESUBMITTED:
      return "formresubmit";
    default:
      return "other";
  }
}

bool sameScripts(const WebViewConfig &a, const WebViewConfig &b) {
  return a.injectedJavaScript == b.injectedJavaScript &&
      a.injectedJavaScriptBeforeContentLoaded == b.injectedJavaScriptBeforeContentLoaded &&
      a.injectedJavaScriptForMainFrameOnly == b.injectedJavaScriptForMainFrameOnly &&
      a.injectedJavaScriptBeforeContentLoadedForMainFrameOnly == b.injectedJavaScriptBeforeContentLoadedForMainFrameOnly &&
      a.injectedJavaScriptObject == b.injectedJavaScriptObject && a.messagingEnabled == b.messagingEnabled;
}

void sendEvent(WebSurface &s, const std::string &name, folly::dynamic extra = nullptr) {
  auto event = webViewEvent({
      .url = str(webkit_web_view_get_uri(s.web)),
      .title = str(webkit_web_view_get_title(s.web)),
      .loading = static_cast<bool>(webkit_web_view_is_loading(s.web)),
      .canGoBack = static_cast<bool>(webkit_web_view_can_go_back(s.web)),
      .canGoForward = static_cast<bool>(webkit_web_view_can_go_forward(s.web)),
  });
  if (extra.isObject()) {
    event.update(extra);
  }
  if (s.send) {
    s.send(name, std::move(event));
  }
}

void sendError(WebSurface &s, const std::string &domain, int code, const std::string &description) {
  sendEvent(s, "loadingError", folly::dynamic::object("domain", domain)("code", code)("description", description));
}

void allow(WebSurface &s, WebKitPolicyDecision *decision, const std::string &url, const std::string &type) {
  s.allowedUrl = url;
  s.allowedType = type;
  webkit_policy_decision_use(decision);
}

// The app's answer to a held navigation, on the main loop.
struct Answer {
  std::weak_ptr<WebSurface> surface;
  WebKitPolicyDecision *decision;
  std::shared_ptr<int> lock;
  std::string url;
  std::string type;
  bool shouldStart;
};

gboolean answer(gpointer data) {
  auto *a = static_cast<Answer *>(data);
  auto s = a->surface.lock();
  if (s) {
    s->held.erase(*a->lock);
  }
  // An answer that comes once its view is gone is a refusal, and says nothing.
  if (s && s->web && a->shouldStart) {
    allow(*s, a->decision, a->url, a->type);
  } else {
    webkit_policy_decision_ignore(a->decision);
  }
  g_object_unref(a->decision);
  delete a;
  return G_SOURCE_REMOVE;
}

// A file navigation only to what the page's own file lets it read: a file in its folder, or, where
// the app may read the file alone, that file.
bool fileAllowed(const WebSurface &s, const std::string &url) {
  if (!url.starts_with("file:")) {
    return true;
  }
  if (s.fileRead.ends_with('/')) {
    return url.starts_with(s.fileRead);
  }
  return !s.fileRead.empty() && url.substr(0, url.find_first_of("?#")) == s.fileRead;
}

gboolean decidePolicy(WebKitWebView *, WebKitPolicyDecision *decision, WebKitPolicyDecisionType kind, gpointer data) {
  auto &s = *static_cast<WebSurface *>(data);
  if (kind == WEBKIT_POLICY_DECISION_TYPE_RESPONSE) {
    auto *response = WEBKIT_RESPONSE_POLICY_DECISION(decision);
    guint status = webkit_uri_response_get_status_code(webkit_response_policy_decision_get_response(response));
    if (webkit_response_policy_decision_is_main_frame_main_resource(response) && status >= 400) {
      sendEvent(s, "httpError", folly::dynamic::object("statusCode", status)("description", str(soup_status_get_phrase(status))));
    }
    return FALSE;
  }
  WebKitNavigationAction *action = webkit_navigation_policy_decision_get_navigation_action(WEBKIT_NAVIGATION_POLICY_DECISION(decision));
  WebKitURIRequest *request = webkit_navigation_action_get_request(action);
  std::string url = str(webkit_uri_request_get_uri(request));
  std::string type = navigationTypeName(webkit_navigation_action_get_navigation_type(action));
  if (!s.config || !fileAllowed(s, url)) {
    webkit_policy_decision_ignore(decision);
    return TRUE;
  }
  // WebKitGTK does not say which frame asked: each is taken as the top frame's.
  auto step = navigationStep(*s.config, url, true, type);
  if (kind == WEBKIT_POLICY_DECISION_TYPE_NEW_WINDOW_ACTION) {
    // A link to a new window opens in this one, as the library's iOS view does, where the app
    // then answers for it.
    webkit_policy_decision_ignore(decision);
    if (s.config->hasOnOpenWindowEvent) {
      sendEvent(s, "openWindow", folly::dynamic::object("targetUrl", url));
    } else if (step == NavigationStep::OpenExternally) {
      if (s.openExternally) {
        s.openExternally(url);
      }
    } else if (step != NavigationStep::Cancel) {
      webkit_web_view_load_request(s.web, request);
    }
    return TRUE;
  }
  if (step == NavigationStep::Allow) {
    allow(s, decision, url, type);
    return TRUE;
  }
  if (step != NavigationStep::AskApp) {
    webkit_policy_decision_ignore(decision);
    if (step == NavigationStep::OpenExternally && s.openExternally) {
      s.openExternally(url);
    }
    return TRUE;
  }
  // The answer comes on any thread, and at once from a view going away: it runs on the main loop,
  // after this handler has returned.
  auto lockBox = std::make_shared<int>(0);
  auto *held = WEBKIT_POLICY_DECISION(g_object_ref(decision));
  int lock = s.locks->hold([weak = s.weak_from_this(), held, lockBox, url, type](bool shouldStart) {
    g_idle_add_full(G_PRIORITY_DEFAULT, answer, new Answer{weak, held, lockBox, url, type, shouldStart}, nullptr);
  });
  *lockBox = lock;
  s.held.insert(lock);
  sendEvent(s, "shouldStartLoadWithRequest",
            folly::dynamic::object("url", url)("navigationType", type)("isTopFrame", true)("hasTargetFrame", true)("lockIdentifier", lock));
  return TRUE;
}

void loadChanged(WebKitWebView *web, WebKitLoadEvent event, gpointer data) {
  auto &s = *static_cast<WebSurface *>(data);
  if (event == WEBKIT_LOAD_STARTED) {
    // Only the main frame's loads come here, so this, not the policy decision, is where a load
    // is known to be the page's.
    // The view's own url is still the page being left, for a navigation the page asked for: the
    // one last let go ahead is the load starting.
    s.failed = false;
    s.committed = false;
    std::string url = s.allowedUrl.empty() ? str(webkit_web_view_get_uri(web)) : std::exchange(s.allowedUrl, {});
    sendEvent(s, "loadingStart", folly::dynamic::object("url", url)("navigationType", s.allowedType.empty() ? "other" : std::exchange(s.allowedType, {})));
  } else if (event == WEBKIT_LOAD_COMMITTED) {
    s.committed = true;
  } else if (event == WEBKIT_LOAD_FINISHED && !s.failed) {
    sendEvent(s, "loadingFinish");
  }
}

gboolean loadFailed(WebKitWebView *, WebKitLoadEvent, const char *, GError *error, gpointer data) {
  auto &s = *static_cast<WebSurface *>(data);
  // A navigation the app or a new load cancelled is not a failure, as on iOS.
  bool cancelled = g_error_matches(error, WEBKIT_NETWORK_ERROR, WEBKIT_NETWORK_ERROR_CANCELLED) ||
      g_error_matches(error, WEBKIT_POLICY_ERROR, WEBKIT_POLICY_ERROR_FRAME_LOAD_INTERRUPTED_BY_POLICY_CHANGE);
  // Nor is it one that never finished, once its page is shown: WebKit says "cancelled" of a page it
  // goes back to that had left with a request of its own unanswered, then that it finished.
  s.failed = s.failed || !(cancelled && s.committed);
  if (!cancelled) {
    sendError(s, str(g_quark_to_string(error->domain)), error->code, str(error->message));
  }
  // No error page of WebKit's own, as on iOS.
  return TRUE;
}

void progressed(WebKitWebView *web, GParamSpec *, gpointer data) {
  sendEvent(*static_cast<WebSurface *>(data), "loadingProgress", folly::dynamic::object("progress", webkit_web_view_get_estimated_load_progress(web)));
}

void processTerminated(WebKitWebView *, WebKitWebProcessTerminationReason, gpointer data) {
  sendEvent(*static_cast<WebSurface *>(data), "contentProcessDidTerminate");
}

void messageReceived(WebKitUserContentManager *, JSCValue *value, gpointer data) {
  char *text = jsc_value_to_string(value);
  sendEvent(*static_cast<WebSurface *>(data), "message", folly::dynamic::object("data", str(text)));
  g_free(text);
}

void makeWebView(WebSurface &s, GtkWidget *view, const WebViewConfig &config) {
  s.content = webkit_user_content_manager_new();
  // Chosen when the view is made: WebKit takes no other session afterwards.
  WebKitNetworkSession *session = config.incognito ? webkit_network_session_new_ephemeral() : webkit_network_session_get_default();
  s.web = WEBKIT_WEB_VIEW(g_object_ref_sink(
      g_object_new(WEBKIT_TYPE_WEB_VIEW, "network-session", session, "user-content-manager", s.content, nullptr)));
  if (config.incognito) {
    g_object_unref(session);
  }
  // A page's own fields keep their editing keys, Tab and the arrows (menus.cpp, focus.cpp).
  g_object_set_data(G_OBJECT(s.web), "ngn-keeps-keys", GINT_TO_POINTER(1));
  g_signal_connect(s.web, "decide-policy", G_CALLBACK(decidePolicy), &s);
  g_signal_connect(s.web, "load-changed", G_CALLBACK(loadChanged), &s);
  g_signal_connect(s.web, "load-failed", G_CALLBACK(loadFailed), &s);
  g_signal_connect(s.web, "notify::estimated-load-progress", G_CALLBACK(progressed), &s);
  g_signal_connect(s.web, "web-process-terminated", G_CALLBACK(processTerminated), &s);
  g_signal_connect(s.content, "script-message-received::ReactNativeWebView", G_CALLBACK(messageReceived), &s);
  if (view) {
    gtk_widget_set_parent(GTK_WIDGET(s.web), view);
  }
}

void addScript(WebSurface &s, const std::string &source, bool mainFrameOnly, WebKitUserScriptInjectionTime time) {
  WebKitUserScript *script = webkit_user_script_new(
      source.c_str(), mainFrameOnly ? WEBKIT_USER_CONTENT_INJECT_TOP_FRAME : WEBKIT_USER_CONTENT_INJECT_ALL_FRAMES, time, nullptr, nullptr);
  webkit_user_content_manager_add_script(s.content, script);
  webkit_user_script_unref(script);
}

void installScripts(WebSurface &s, const WebViewConfig &config) {
  webkit_user_content_manager_remove_all_scripts(s.content);
  if (std::exchange(s.messaging, false)) {
    webkit_user_content_manager_unregister_script_message_handler(s.content, kHandler, nullptr);
  }
  if (config.messagingEnabled) {
    s.messaging = webkit_user_content_manager_register_script_message_handler(s.content, kHandler, nullptr);
    addScript(s, webViewMessagingScript(), true, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START);
  }
  if (!config.injectedJavaScriptObject.empty()) {
    addScript(s, webViewInjectedObjectScript(config.injectedJavaScriptObject), true, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START);
  }
  if (!config.injectedJavaScriptBeforeContentLoaded.empty()) {
    addScript(s, config.injectedJavaScriptBeforeContentLoaded, config.injectedJavaScriptBeforeContentLoadedForMainFrameOnly,
              WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START);
  }
  if (!config.injectedJavaScript.empty()) {
    addScript(s, config.injectedJavaScript, config.injectedJavaScriptForMainFrameOnly, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_END);
  }
}

void applySettings(WebSurface &s, const WebViewConfig &config) {
  WebKitSettings *settings = webkit_web_view_get_settings(s.web);
  // The page's own scripts, as WKWebView's allowsContentJavaScript: the injected ones still run.
  webkit_settings_set_enable_javascript_markup(settings, config.javaScriptEnabled);
  webkit_settings_set_javascript_can_open_windows_automatically(settings, config.javaScriptCanOpenWindowsAutomatically);
  webkit_settings_set_enable_back_forward_navigation_gestures(settings, config.allowsBackForwardNavigationGestures);
  webkit_settings_set_enable_developer_extras(settings, config.webviewDebuggingEnabled);
  if (!config.userAgent.empty()) {
    webkit_settings_set_user_agent(settings, config.userAgent.c_str());
  } else if (!config.applicationNameForUserAgent.empty()) {
    webkit_settings_set_user_agent_with_application_details(settings, config.applicationNameForUserAgent.c_str(), nullptr);
  } else {
    webkit_settings_set_user_agent(settings, nullptr);
  }
}

void loadBlank(WebSurface &s) {
  webkit_web_view_load_html(s.web, "", "about:blank");
}

void load(WebSurface &s, const WebViewSource &source) {
  s.fileUse.reset();
  s.fileRead.clear();
  if (!source.html.empty()) {
    std::string base = source.baseUrl.empty() ? "about:blank" : source.baseUrl;
    // A file base url only inside the file boundary: the page may navigate beside it.
    try {
      if (auto file = webViewFile(viewFileAccess().get(), source.baseUrl)) {
        base = file->uri;
        s.fileUse = file->use;
        s.fileRead = file->readAccess;
      }
    } catch (const FileRefused &) {
      base = "about:blank";
    }
    webkit_web_view_load_html(s.web, source.html.c_str(), base.c_str());
    return;
  }
  // A file page only inside the file boundary, going no further than the app may read.
  try {
    if (auto file = webViewFile(viewFileAccess().get(), source.uri)) {
      s.fileUse = file->use;
      s.fileRead = file->readAccess;
      webkit_web_view_load_uri(s.web, file->uri.c_str());
      return;
    }
  } catch (const FileRefused &refused) {
    loadBlank(s);
    sendError(s, str(g_quark_to_string(G_IO_ERROR)), G_IO_ERROR_PERMISSION_DENIED, refused.what());
    return;
  }
  // No url, or a file url webViewFile did not take (no path): nothing to load.
  if (source.uri.empty() || source.uri.starts_with("file:")) {
    loadBlank(s);
    return;
  }
  // WebKitGTK's request has a url and headers: a method or a body is not sent.
  WebKitURIRequest *request = webkit_uri_request_new(source.uri.c_str());
  if (SoupMessageHeaders *headers = webkit_uri_request_get_http_headers(request)) {
    for (const auto &[name, value] : source.headers) {
      soup_message_headers_replace(headers, name.c_str(), value.c_str());
    }
  }
  webkit_web_view_load_request(s.web, request);
  g_object_unref(request);
}

} // namespace

WebSurface::~WebSurface() {
  for (int lock : std::set<int>(held)) {
    locks->settle(lock, false);
  }
  if (web) {
    g_signal_handlers_disconnect_by_data(web, this);
    g_signal_handlers_disconnect_by_data(content, this);
    webkit_web_view_stop_loading(web);
    if (gtk_widget_get_parent(GTK_WIDGET(web))) {
      gtk_widget_unparent(GTK_WIDGET(web));
    }
    g_object_unref(web);
    g_object_unref(content);
  }
}

std::shared_ptr<WebSurface> makeWebSurface(std::shared_ptr<NavigationLocks> locks,
                                           std::function<void(const std::string &, folly::dynamic)> send,
                                           std::function<void(const std::string &)> openExternally) {
  auto s = std::make_shared<WebSurface>();
  s->locks = std::move(locks);
  s->send = std::move(send);
  s->openExternally = std::move(openExternally);
  return s;
}

void applyWebSurface(WebSurface &s, GtkWidget *view, const WebViewConfig &config) {
  bool fresh = s.web == nullptr;
  if (fresh) {
    makeWebView(s, view, config);
  }
  if (fresh || !sameScripts(*s.config, config)) {
    installScripts(s, config);
  }
  applySettings(s, config);
  bool reload = fresh || s.config->source != config.source;
  s.config = config;
  if (reload) {
    load(s, config.source);
  }
}

void webSurfaceCommand(WebSurface &s, const std::string &name, const folly::dynamic &args) {
  if (!s.web) {
    return;
  }
  auto text = [&]() -> std::string { return args.isArray() && !args.empty() && args[0].isString() ? args[0].asString() : ""; };
  auto run = [&](const std::string &script) {
    webkit_web_view_evaluate_javascript(s.web, script.c_str(), static_cast<gssize>(script.size()), nullptr, nullptr, nullptr, nullptr, nullptr);
  };
  if (name == "goBack") {
    webkit_web_view_go_back(s.web);
  } else if (name == "goForward") {
    webkit_web_view_go_forward(s.web);
  } else if (name == "reload") {
    webkit_web_view_reload(s.web);
  } else if (name == "stopLoading") {
    webkit_web_view_stop_loading(s.web);
  } else if (name == "injectJavaScript") {
    run(text());
  } else if (name == "postMessage") {
    run(webViewPostMessageScript(text()));
  } else if (name == "loadUrl") {
    if (auto url = text(); !url.empty()) {
      webkit_web_view_load_uri(s.web, url.c_str());
    }
  } else if (name == "requestFocus") {
    gtk_widget_grab_focus(GTK_WIDGET(s.web));
  } else if (name == "clearCache") {
    // Caches only, as react-native-webview clears them on iOS: never cookies or the page's storage.
    bool disk = args.isArray() && !args.empty() && args[0].isBool() && args[0].asBool();
    int types = WEBKIT_WEBSITE_DATA_MEMORY_CACHE | WEBKIT_WEBSITE_DATA_OFFLINE_APPLICATION_CACHE;
    if (disk) {
      types |= WEBKIT_WEBSITE_DATA_DISK_CACHE | WEBKIT_WEBSITE_DATA_DOM_CACHE;
    }
    webkit_website_data_manager_clear(webkit_network_session_get_website_data_manager(webkit_web_view_get_network_session(s.web)),
                                      static_cast<WebKitWebsiteDataTypes>(types), 0, nullptr, nullptr, nullptr);
  }
  // clearHistory and clearFormData: WebKitGTK has no way to.
}

GtkWidget *webSurfaceWidget(WebSurface &s) {
  return s.web ? GTK_WIDGET(s.web) : nullptr;
}

} // namespace ngn::gtk
