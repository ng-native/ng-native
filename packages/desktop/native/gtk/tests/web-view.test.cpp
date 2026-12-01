// The web view on Linux (web-view.cpp) on a WebKitWebView loading local HTML: the navigation lock,
// the load events, injected scripts and messages both ways, originWhitelist and the file boundary,
// first on a web view that is never shown, then mounted from Fabric mutations through the GTK
// backend. Built where WebKitGTK 6.0 is (the Fedora image; el9 has none).
#if NGN_WEBKIT
#include "../focus.h"
#include "../menus.h"
#include "../web-view.h"
#include "helpers.h"
#include "mounted-views.h"
#include "ngn/file-system.h"
#include "ngn/library-glue.h"

#include <doctest/doctest.h>
#include <folly/json.h>
#include <libsoup/soup.h>
#include <webkit/webkit.h>

#include <unistd.h>

#include <algorithm>
#include <filesystem>
#include <fstream>
#include <optional>
#include <string>
#include <vector>

using ngn::testing::MountedViews;

namespace {

template <typename Done>
bool waitUntil(Done done, double limit) {
  gint64 end = g_get_monotonic_time() + static_cast<gint64>(limit * G_USEC_PER_SEC);
  while (!done()) {
    if (g_get_monotonic_time() > end) {
      return false;
    }
    g_main_context_iteration(nullptr, FALSE);
    g_usleep(1000);
  }
  return true;
}

std::string title(WebKitWebView *web) {
  const char *text = webkit_web_view_get_title(web);
  return text ? text : "";
}

void spin(double seconds) {
  waitUntil([] { return false; }, seconds);
}

// GTK, and web processes that start in a container, which has no user namespaces for WebKit's
// sandbox: the tests load only their own pages.
bool webKitReady() {
  g_setenv("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS", "1", FALSE);
  return ngn::testing::gtkReady();
}

// The events a web view sends, in order, answering each navigation with `allow` when it is set, as
// the app's JavaScript would through RNCWebViewModule.
struct Events {
  std::shared_ptr<ngn::NavigationLocks> locks = std::make_shared<ngn::NavigationLocks>();
  std::shared_ptr<ngn::NativeModule> module = ngn::makeWebViewModule(locks);
  std::vector<std::pair<std::string, folly::dynamic>> events;
  std::vector<std::string> opened;
  std::optional<bool> allow{true};

  void sent(const std::string &name, folly::dynamic payload) {
    events.emplace_back(name, payload);
    if (name == "shouldStartLoadWithRequest" && allow) {
      module->call("shouldStartLoadWithLockIdentifier", folly::dynamic::array(*allow, payload["lockIdentifier"]));
    }
  }
  size_t count(const std::string &name) const {
    return std::count_if(events.begin(), events.end(), [&](const auto &e) { return e.first == name; });
  }
  std::vector<std::string> messages() const {
    std::vector<std::string> out;
    for (const auto &[name, payload] : events) {
      if (name == "message") {
        out.push_back(payload["data"].asString());
      }
    }
    return out;
  }
  // The last event named `name`.
  folly::dynamic last(const std::string &name) const {
    for (auto it = events.rbegin(); it != events.rend(); ++it) {
      if (it->first == name) {
        return it->second;
      }
    }
    return nullptr;
  }
  bool waitFor(const std::string &name, size_t times = 1, double limit = 15) {
    return waitUntil([&] { return count(name) >= times; }, limit);
  }
};

// A web view that is never shown.
struct Harness : Events {
  std::shared_ptr<ngn::gtk::WebSurface> surface = ngn::gtk::makeWebSurface(
      locks, [this](const std::string &name, folly::dynamic payload) { sent(name, std::move(payload)); },
      [this](const std::string &url) { opened.push_back(url); });

  void apply(const ngn::WebViewConfig &config) { ngn::gtk::applyWebSurface(*surface, nullptr, config); }
  void command(const std::string &name, folly::dynamic args = folly::dynamic::array()) { ngn::gtk::webSurfaceCommand(*surface, name, args); }
  void run(const std::string &script) { command("injectJavaScript", folly::dynamic::array(script)); }
  WebKitWebView *web() { return WEBKIT_WEB_VIEW(ngn::gtk::webSurfaceWidget(*surface)); }
};

ngn::WebViewConfig page(std::string html) {
  ngn::WebViewConfig config;
  config.source.html = std::move(html);
  config.messagingEnabled = true;
  return config;
}

struct Folder {
  std::filesystem::path path = std::filesystem::temp_directory_path() / ("ngn-web-view-" + std::to_string(getpid()) + "-" + std::to_string(rand()));
  Folder() { std::filesystem::create_directories(path); }
  ~Folder() {
    std::error_code ignored;
    std::filesystem::remove_all(path, ignored);
  }
};

} // namespace

TEST_CASE("A web view on Linux loads HTML once the app allows the navigation, and sends the load events") {
  REQUIRE(webKitReady());
  Harness harness;
  harness.allow = std::nullopt;
  harness.apply(page("<title>Hello</title><p>Hi</p>"));
  REQUIRE(harness.waitFor("shouldStartLoadWithRequest"));
  auto asked = harness.events.back().second;
  CHECK(asked["url"] == "about:blank");
  CHECK(asked["isTopFrame"] == true);
  CHECK(asked["navigationType"] == "other");
  CHECK(harness.locks->pending() == 1);
  spin(0.3);
  CHECK(harness.count("loadingStart") == 0);

  harness.module->call("shouldStartLoadWithLockIdentifier", folly::dynamic::array(true, asked["lockIdentifier"]));
  REQUIRE(harness.waitFor("loadingFinish"));
  CHECK(harness.locks->pending() == 0);
  CHECK(harness.count("loadingStart") == 1);
  CHECK(harness.last("loadingStart")["navigationType"] == "other");
  auto finished = harness.last("loadingFinish");
  // The title is WebKit's to set after the load, as on iOS.
  CHECK(finished["url"] == "about:blank");
  CHECK(finished["loading"] == false);
  CHECK(finished["canGoBack"] == false);
  CHECK(harness.last("loadingProgress")["progress"] == 1.0);
}

TEST_CASE("A web view on Linux stops a navigation the app refuses, and refuses what it still holds when it goes") {
  REQUIRE(webKitReady());
  Harness harness;
  harness.allow = false;
  harness.apply(page("<p>Never</p>"));
  REQUIRE(harness.waitFor("shouldStartLoadWithRequest"));
  spin(0.5);
  CHECK(harness.count("loadingStart") == 0);
  CHECK(harness.count("loadingFinish") == 0);
  CHECK(harness.count("loadingError") == 0);

  Harness held;
  held.allow = std::nullopt;
  held.apply(page("<p>Held</p>"));
  REQUIRE(held.waitFor("shouldStartLoadWithRequest"));
  held.surface.reset();
  CHECK(held.locks->pending() == 0);
  // WebKit is answered on the main loop; nothing is left waiting for it.
  spin(0.2);
  CHECK(held.count("loadingStart") == 0);
}

TEST_CASE("A web view on Linux refuses an allowed navigation whose view went before the answer ran") {
  REQUIRE(webKitReady());
  Harness harness;
  harness.allow = std::nullopt;
  harness.apply(page("<p>Old</p>"));
  REQUIRE(harness.waitFor("shouldStartLoadWithRequest"));
  auto asked = harness.last("shouldStartLoadWithRequest");
  harness.module->call("shouldStartLoadWithLockIdentifier", folly::dynamic::array(true, asked["lockIdentifier"]));
  harness.surface.reset();
  spin(0.3);
  CHECK(harness.count("loadingStart") == 0);
}

TEST_CASE("A web view on Linux tells a page's navigation with its type, and goes back and forward") {
  REQUIRE(webKitReady());
  Folder folder;
  std::ofstream(folder.path / "one.html") << "<title>One</title><a href='two.html'>two</a>";
  std::ofstream(folder.path / "two.html") << "<title>Two</title>";
  ngn::testing::ViewFileAccess files(ngn::testing::readsEverywhere());
  Harness harness;
  ngn::WebViewConfig config;
  config.source.uri = ngn::fileUri((folder.path / "one.html").string());
  auto two = ngn::fileUri((folder.path / "two.html").string());
  harness.apply(config);
  REQUIRE(harness.waitFor("loadingFinish"));

  harness.run("document.querySelector('a').click()");
  REQUIRE(harness.waitFor("loadingFinish", 2));
  CHECK(harness.last("shouldStartLoadWithRequest")["url"] == two);
  CHECK(harness.last("shouldStartLoadWithRequest")["navigationType"] == "click");
  CHECK(harness.last("loadingStart")["url"] == two);
  CHECK(harness.last("loadingStart")["navigationType"] == "click");
  CHECK(harness.last("loadingFinish")["url"] == two);
  CHECK(harness.last("loadingFinish")["canGoBack"] == true);
  CHECK(harness.last("loadingFinish")["canGoForward"] == false);

  harness.command("goBack");
  REQUIRE(harness.waitFor("loadingFinish", 3));
  CHECK(harness.last("loadingStart")["navigationType"] == "backforward");
  CHECK(harness.last("loadingFinish")["url"] == config.source.uri);
  CHECK(harness.last("loadingFinish")["canGoBack"] == false);
  CHECK(harness.last("loadingFinish")["canGoForward"] == true);

  harness.command("goForward");
  REQUIRE(harness.waitFor("loadingFinish", 4));
  CHECK(harness.last("loadingFinish")["url"] == two);

  harness.command("reload");
  REQUIRE(harness.waitFor("loadingFinish", 5));
  CHECK(harness.last("loadingStart")["navigationType"] == "reload");
  CHECK(harness.last("loadingFinish")["url"] == two);

  // A navigation the app refuses leaves the page where it is.
  harness.allow = false;
  harness.command("goBack");
  REQUIRE(harness.waitFor("shouldStartLoadWithRequest", 6));
  spin(0.5);
  CHECK(harness.count("loadingFinish") == 5);
  CHECK(std::string(webkit_web_view_get_uri(harness.web())) == two);
}

TEST_CASE("A web view on Linux finishes a page it goes back to that had left with a request of its own unanswered") {
  REQUIRE(webKitReady());
  // Two pages on a server in this process. WebKit tells the load of such a page gone back to as
  // committed, then cancelled, then finished.
  struct Server {
    SoupServer *soup = soup_server_new(nullptr, nullptr);
    ~Server() {
      soup_server_disconnect(soup);
      g_object_unref(soup);
    }
  } owned;
  SoupServer *server = owned.soup;
  soup_server_add_handler(
      server, nullptr,
      +[](SoupServer *, SoupServerMessage *message, const char *path, GHashTable *, gpointer) {
        // The page leaves with a request of its own still unanswered, as a page that reports a click does.
        if (std::string(path) == "/slow") {
          soup_server_message_pause(message);
          return;
        }
        std::string body =
            std::string(path) == "/one" ? "<title>One</title><a href='/two' onclick=\"fetch('/slow')\">two</a>" : "<title>Two</title>";
        soup_server_message_set_status(message, 200, nullptr);
        soup_server_message_set_response(message, "text/html", SOUP_MEMORY_COPY, body.data(), body.size());
      },
      nullptr, nullptr);
  REQUIRE(soup_server_listen_local(server, 0, static_cast<SoupServerListenOptions>(0), nullptr));
  GSList *uris = soup_server_get_uris(server);
  char *base = g_uri_to_string(static_cast<GUri *>(uris->data));
  std::string origin(base, strlen(base) - 1);
  g_free(base);
  g_slist_free_full(uris, reinterpret_cast<GDestroyNotify>(g_uri_unref));
  {
    Harness harness;
    ngn::WebViewConfig config;
    config.source.uri = origin + "/one";
    harness.apply(config);
    REQUIRE(harness.waitFor("loadingFinish"));
    harness.run("document.querySelector('a').click()");
    REQUIRE(harness.waitFor("loadingFinish", 2));
    CHECK(harness.last("loadingFinish")["url"] == origin + "/two");

    harness.command("goBack");
    REQUIRE(harness.waitFor("loadingFinish", 3));
    CHECK(harness.last("loadingStart")["navigationType"] == "backforward");
    CHECK(harness.last("loadingFinish")["url"] == origin + "/one");
    CHECK(harness.last("loadingFinish")["loading"] == false);
    CHECK(harness.last("loadingFinish")["canGoBack"] == false);
    CHECK(harness.last("loadingFinish")["canGoForward"] == true);
    CHECK(harness.count("loadingError") == 0);

    // A load stopped before its page is shown still finishes nothing.
    harness.allow = std::nullopt;
    harness.command("loadUrl", folly::dynamic::array(origin + "/two"));
    REQUIRE(harness.waitFor("shouldStartLoadWithRequest", 4));
    harness.command("stopLoading");
    harness.module->call("shouldStartLoadWithLockIdentifier",
                         folly::dynamic::array(false, harness.last("shouldStartLoadWithRequest")["lockIdentifier"]));
    spin(0.5);
    CHECK(harness.count("loadingFinish") == 3);
    CHECK(harness.count("loadingError") == 0);
  }
}

TEST_CASE("A web view on Linux runs the injected scripts and sends the page's messages, and posts the app's into the page") {
  REQUIRE(webKitReady());
  Harness harness;
  auto config = page(
      "<script>window.addEventListener('message', function (e) {"
      "  window.ReactNativeWebView.postMessage('echo:' + e.data); });"
      "window.ReactNativeWebView.postMessage('inline:' + window.beforeRan);</script>");
  config.injectedJavaScriptBeforeContentLoaded = "window.beforeRan = 'yes';";
  config.injectedJavaScript = "window.ReactNativeWebView.postMessage('after:' + document.readyState); true;";
  config.injectedJavaScriptObject = R"({"user":"Ada"})";
  harness.apply(config);
  REQUIRE(harness.waitFor("message", 2));
  CHECK(harness.messages()[0] == "inline:yes");
  CHECK(harness.messages()[1].rfind("after:", 0) == 0);

  harness.command("postMessage", folly::dynamic::array("hi \"there\"\n"));
  REQUIRE(harness.waitFor("message", 3));
  CHECK(harness.messages()[2] == "echo:hi \"there\"\n");

  harness.run("window.ReactNativeWebView.postMessage(window.ReactNativeWebView.injectedObjectJson())");
  REQUIRE(harness.waitFor("message", 4));
  CHECK(harness.messages()[3] == R"({"user":"Ada"})");

  // Scripts that change are the next page's: the old ones are gone, and so is the bridge.
  config.source.html = "<p>next</p>";
  config.injectedJavaScriptBeforeContentLoaded.clear();
  config.injectedJavaScriptObject.clear();
  config.injectedJavaScript = "document.title = typeof window.ReactNativeWebView + ':' + typeof window.beforeRan; true;";
  config.messagingEnabled = false;
  harness.apply(config);
  REQUIRE(waitUntil([&] { return title(harness.web()) == "undefined:undefined"; }, 10));
  CHECK(harness.messages().size() == 4);
}

TEST_CASE("A web view on Linux keeps the page's own scripts from running without javaScriptEnabled, and still runs the injected ones") {
  REQUIRE(webKitReady());
  Harness harness;
  auto config = page("<title>plain</title><script>window.ReactNativeWebView.postMessage('page');</script>");
  config.javaScriptEnabled = false;
  config.injectedJavaScript = "window.ReactNativeWebView.postMessage('injected'); true;";
  harness.apply(config);
  REQUIRE(harness.waitFor("message"));
  spin(0.3);
  CHECK(harness.messages() == std::vector<std::string>{"injected"});
}

TEST_CASE("A web view on Linux hands a page navigation outside originWhitelist to the OS without asking the app") {
  REQUIRE(webKitReady());
  Harness harness;
  auto config = page("<a href='mailto:me@example.com'>mail</a><a id='web' href='https://example.invalid/'>web</a>");
  config.originWhitelist = std::vector<std::string>{"https://*"};
  harness.apply(config);
  REQUIRE(harness.waitFor("loadingFinish"));
  auto asked = harness.count("shouldStartLoadWithRequest");
  harness.allow = false;
  harness.run("document.querySelector('a').click()");
  REQUIRE(waitUntil([&] { return !harness.opened.empty(); }, 10));
  CHECK(harness.opened[0] == "mailto:me@example.com");
  CHECK(harness.count("shouldStartLoadWithRequest") == asked);

  // Not one the user made: a script's own navigation outside it is cancelled, and opens nothing.
  harness.run("location.href = 'tel:123'");
  spin(0.5);
  CHECK(harness.opened.size() == 1);
  CHECK(harness.count("shouldStartLoadWithRequest") == asked);

  harness.run("document.getElementById('web').click()");
  REQUIRE(harness.waitFor("shouldStartLoadWithRequest", asked + 1));
  CHECK(harness.last("shouldStartLoadWithRequest")["url"] == "https://example.invalid/");
  CHECK(harness.last("shouldStartLoadWithRequest")["navigationType"] == "click");
  CHECK(harness.opened.size() == 1);
}

TEST_CASE("A web view on Linux opens a link to a new window in itself, or tells the app that asked to hear of it") {
  REQUIRE(webKitReady());
  Harness harness;
  auto config = page("<a target='_blank' href='about:blank#new'>new</a>");
  harness.apply(config);
  REQUIRE(harness.waitFor("loadingFinish"));
  harness.run("document.querySelector('a').click()");
  REQUIRE(waitUntil([&] { return harness.last("shouldStartLoadWithRequest")["url"] == "about:blank#new"; }, 10));
  CHECK(harness.count("openWindow") == 0);

  Harness hears;
  config.hasOnOpenWindowEvent = true;
  hears.apply(config);
  REQUIRE(hears.waitFor("loadingFinish"));
  auto asked = hears.count("shouldStartLoadWithRequest");
  hears.run("document.querySelector('a').click()");
  REQUIRE(hears.waitFor("openWindow"));
  CHECK(hears.last("openWindow")["targetUrl"] == "about:blank#new");
  spin(0.3);
  CHECK(hears.count("shouldStartLoadWithRequest") == asked);
}

TEST_CASE("A web view on Linux loads a local file, and reports one that is not there as a loading error") {
  REQUIRE(webKitReady());
  Folder folder;
  std::ofstream(folder.path / "page.html") << "<title>File</title>";
  ngn::testing::ViewFileAccess files(ngn::testing::readsEverywhere());
  Harness harness;
  ngn::WebViewConfig config;
  config.source.uri = "file://" + (folder.path / "page.html").string();
  harness.apply(config);
  REQUIRE(harness.waitFor("loadingFinish"));
  CHECK(harness.last("loadingFinish")["url"] == config.source.uri);

  // A source that did not change does not load again; a new one does.
  auto asked = harness.count("shouldStartLoadWithRequest");
  harness.apply(config);
  spin(0.3);
  CHECK(harness.count("shouldStartLoadWithRequest") == asked);
  config.source.uri = "file://" + (folder.path / "missing.html").string();
  harness.apply(config);
  REQUIRE(harness.waitFor("loadingError"));
  spin(0.3);
  CHECK(harness.count("loadingFinish") == 1);
  auto error = harness.last("loadingError");
  CHECK(error["code"].asInt() != 0);
  CHECK_FALSE(error["domain"].asString().empty());
  CHECK_FALSE(error["description"].asString().empty());
}

TEST_CASE("A web view on Linux loads no file outside the file boundary, and lets its page go to none") {
  REQUIRE(webKitReady());
  Folder folder;
  std::filesystem::create_directories(folder.path / "app");
  std::filesystem::create_directories(folder.path / "outside");
  std::ofstream(folder.path / "outside/secret.html") << "<title>Secret</title>";
  std::ofstream(folder.path / "app/page.html") << "<title>Mine</title>";
  std::ofstream(folder.path / "app/beside.html") << "<title>Beside</title>";
  ngn::testing::ViewFileAccess files(
      std::make_shared<ngn::FileAccess>(ngn::FileAccess::Folders{.cache = (folder.path / "app").string()}, folly::dynamic::array()));
  auto secret = ngn::fileUri((folder.path / "outside/secret.html").string());
  auto mine = ngn::fileUri((folder.path / "app/page.html").string());
  auto beside = ngn::fileUri((folder.path / "app/beside.html").string());
  Harness harness;
  ngn::WebViewConfig config;
  config.source.uri = secret;
  harness.apply(config);
  REQUIRE(harness.waitFor("loadingError"));
  CHECK(harness.last("loadingError")["code"].asInt() == G_IO_ERROR_PERMISSION_DENIED);
  CHECK(harness.last("loadingError")["description"].asString().find("outside the files this app may read") != std::string::npos);

  // The app's own page loads.
  config.source.uri = mine;
  harness.apply(config);
  REQUIRE(waitUntil([&] { return harness.count("loadingFinish") > 0 && harness.last("loadingFinish")["url"] == mine; }, 10));

  // Its page goes nowhere outside, and the app is not asked; beside itself it goes.
  auto asked = harness.count("shouldStartLoadWithRequest");
  harness.run("location.href = " + folly::toJson(secret));
  spin(0.5);
  CHECK(harness.count("shouldStartLoadWithRequest") == asked);
  CHECK(std::string(webkit_web_view_get_uri(harness.web())) == mine);
  harness.run("location.href = " + folly::toJson(beside));
  REQUIRE(waitUntil([&] { return harness.last("loadingFinish")["url"] == beside; }, 10));
}

TEST_CASE("A web view on Linux lets a page from a file the app may read alone go to no file beside it") {
  REQUIRE(webKitReady());
  Folder folder;
  std::ofstream(folder.path / "page.html") << "<title>Mine</title>";
  std::ofstream(folder.path / "page.html.bak") << "<title>Beside</title>";
  // The app may read the file and not its folder: the page reads the file and nothing else.
  ngn::testing::ViewFileAccess files(std::make_shared<ngn::FileAccess>(
      ngn::FileAccess::Folders{}, folly::dynamic::array(folly::dynamic::object("path", (folder.path / "page.html").string())("access", "read"))));
  auto mine = ngn::fileUri((folder.path / "page.html").string());
  Harness harness;
  ngn::WebViewConfig config;
  config.source.uri = mine;
  harness.apply(config);
  REQUIRE(harness.waitFor("loadingFinish"));
  auto asked = harness.count("shouldStartLoadWithRequest");
  harness.run("location.href = " + folly::toJson(mine + ".bak"));
  spin(0.5);
  CHECK(harness.count("shouldStartLoadWithRequest") == asked);
  // To itself it goes, at another fragment or query.
  harness.run("location.href = " + folly::toJson(mine + "?again"));
  REQUIRE(waitUntil([&] { return harness.last("loadingFinish")["url"] == mine + "?again"; }, 10));
}

TEST_CASE("A web view on Linux keeps an incognito view's cookies from another's, and clearCache leaves cookies") {
  REQUIRE(webKitReady());
  Harness harness;
  auto config = page("<p>Hi</p>");
  config.incognito = true;
  harness.apply(config);
  WebKitNetworkSession *session = webkit_web_view_get_network_session(harness.web());
  CHECK(webkit_network_session_is_ephemeral(session));

  Harness other;
  other.apply(config);
  CHECK(webkit_web_view_get_network_session(other.web()) != session);
  Harness kept;
  config.incognito = false;
  kept.apply(config);
  CHECK_FALSE(webkit_network_session_is_ephemeral(webkit_web_view_get_network_session(kept.web())));

  WebKitCookieManager *cookies = webkit_network_session_get_cookie_manager(session);
  SoupCookie *cookie = soup_cookie_new("session", "kept", "example.com", "/", -1);
  bool set = false;
  webkit_cookie_manager_add_cookie(cookies, cookie, nullptr, +[](GObject *, GAsyncResult *, gpointer done) { *static_cast<bool *>(done) = true; }, &set);
  soup_cookie_free(cookie);
  REQUIRE(waitUntil([&] { return set; }, 5));
  harness.command("clearCache", folly::dynamic::array(true));
  spin(0.5);
  int count = -1;
  webkit_cookie_manager_get_all_cookies(cookies, nullptr, +[](GObject *source, GAsyncResult *result, gpointer out) {
    GList *all = webkit_cookie_manager_get_all_cookies_finish(WEBKIT_COOKIE_MANAGER(source), result, nullptr);
    *static_cast<int *>(out) = static_cast<int>(g_list_length(all));
    g_list_free_full(all, reinterpret_cast<GDestroyNotify>(soup_cookie_free));
  }, &count);
  REQUIRE(waitUntil([&] { return count >= 0; }, 5));
  CHECK(count == 1);
}

TEST_CASE("An RNCWebView on Linux mounts a web view that fills it, takes its commands, and refuses what it holds as it unmounts") {
  REQUIRE(webKitReady());
  // The library's glue, which reads its props, is compiled in only with the library: this one
  // reads the view's test id as the page.
  auto &glue = ngn::libraryGlue();
  auto before = glue.webViewConfig;
  struct Restore {
    decltype(before) saved;
    ~Restore() { ngn::libraryGlue().webViewConfig = saved; }
  } restore{before};
  glue.webViewConfig = [](const facebook::react::Props &props) -> std::optional<ngn::WebViewConfig> {
    auto *view = dynamic_cast<const facebook::react::ViewProps *>(&props);
    return view ? std::optional(page(view->testId)) : std::nullopt;
  };
  auto locks = ngn::sharedNavigationLocks();
  auto module = ngn::makeWebViewModule(locks);
  {
    MountedViews views;
    ngn::testing::SentEvents<facebook::react::ViewEventEmitter> sent;
    auto web = MountedViews::shadow(2, "RNCWebView", ngn::testing::desktopViewProps(folly::dynamic::object("testID", "<title>One</title>")), {{10, 20}, {120, 80}});
    web.eventEmitter = sent.emitter;
    views.add(web);
    GtkWidget *child = gtk_widget_get_first_child(views.view(2));
    REQUIRE(WEBKIT_IS_WEB_VIEW(child));
    CHECK(gtk_widget_get_width(child) == 120);
    CHECK(gtk_widget_get_height(child) == 80);
    REQUIRE(waitUntil([&] { return sent.count("topShouldStartLoadWithRequest") == 1; }, 15));
    CHECK(locks->pending() == 1);

    // New props are a new page, asked for in its turn; a command reaches the web view.
    views.update(web, ngn::testing::desktopViewProps(folly::dynamic::object("testID", "<title>Two</title>")));
    REQUIRE(waitUntil([&] { return sent.count("topShouldStartLoadWithRequest") == 2; }, 15));
    CHECK(gtk_widget_get_first_child(views.view(2)) == child);
    views.backend->dispatchCommand(2, "injectJavaScript", folly::dynamic::array("document.title = 'Ran'"));
    REQUIRE(waitUntil([&] { return title(WEBKIT_WEB_VIEW(child)) == "Ran"; }, 10));

    // The page has fields and links of its own: with the focus in it, Tab is the page's and not
    // the app's Tab order's, and the editing keys are its fields'.
    views.add(MountedViews::shadow(3, "View", ngn::testing::desktopViewProps(folly::dynamic::object("focusable", true)), {{10, 120}, {50, 20}}));
    CHECK_FALSE(ngn::gtk::textInputFocused(GTK_WINDOW(views.window)));
    gtk_widget_grab_focus(child);
    REQUIRE(gtk_root_get_focus(GTK_ROOT(views.window)) == child);
    CHECK(ngn::gtk::textInputFocused(GTK_WINDOW(views.window)));
    CHECK_FALSE(ngn::gtk::moveFocusByKey(GTK_WINDOW(views.window), GDK_KEY_Tab, GdkModifierType(0), *views.backend, views.mounting->tree()));
    CHECK(gtk_root_get_focus(GTK_ROOT(views.window)) == child);

    views.mount({facebook::react::ShadowViewMutation::RemoveMutation(MountedViews::kSurface, views.mounting->tree().find(2)->view, 0),
                 facebook::react::ShadowViewMutation::DeleteMutation(views.mounting->tree().find(2)->view)});
    CHECK(locks->pending() == 0);
  }
  spin(0.2);
}
#endif
