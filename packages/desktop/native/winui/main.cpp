// ngn-windows: the WinUI 3 host. Starts the Windows App SDK this executable carries
// (self-contained: its runtime is beside it and its classes are in the manifest), opens the app's
// window, and runs the bundle in React Native's runtime with the core's modules, mounting into the
// window through the WinUI backend.
//
// The launch arguments and settings are the core's (launch-settings.h), as the GTK host reads them:
// a bundle path or url, --module, --title and the rest the CLI passes.
#include "app-windows.h"
#include "media.h"
#include "printing.h"
#include "menus.h"
#include "services.h"
#include "control-measurer.h"
#include "dwrite-text.h"
#include "notifications.h"
#include "surface-input.h"
#include "taskbar-badge.h"
#include "tray-icons.h"
#include "undo-manager.h"
#include "window-frames.h"
#include "system.h"
#include "winui-backend.h"

#include "ngn/app-info.h"
#include "ngn/app-windows.h"
#include "ngn/core-modules.h"
#include "ngn/crash-report.h"
#include "ngn/desktop-modules.h"
#include "ngn/dev-server.h"
#include "ngn/curl-network.h"
#include "ngn/photo-library.h"
#include "ngn/file-system.h"
#include "ngn/processes.h"
#include "ngn/spawn-rules.h"
#include "ngn/host-os.h"
#include "ngn/host-state.h"
#include "ngn/host-views.h"
#include "ngn/image-source.h"
#include "ngn/launch-settings.h"
#include "ngn/layout-animations.h"
#include "ngn/module-registry.h"
#include "ngn/runtime.h"

#include <folly/json.h>

#include <windows.h>
#undef GetCurrentTime
#include <shellapi.h>
#include <shlobj.h>

#include <winrt/Microsoft.UI.Dispatching.h>
#include <winrt/Microsoft.UI.Windowing.h>
#include <winrt/Microsoft.UI.Xaml.Controls.h>
#include <winrt/Microsoft.UI.Xaml.Input.h>
#include <winrt/Microsoft.UI.Xaml.Markup.h>
#include <winrt/Microsoft.UI.Xaml.Media.h>
#include <winrt/Windows.UI.h>
#include <winrt/Microsoft.UI.Xaml.XamlTypeInfo.h>
#include <winrt/Microsoft.UI.Xaml.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.h>
#include <winrt/Windows.UI.ViewManagement.h>
#include <winrt/Windows.UI.Xaml.Interop.h>

#include <atomic>
#include <cstdio>
#include <filesystem>
#include <map>
#include <mutex>

// The Windows App SDK runtime beside the executable, loaded before any of its classes is activated
// (UndockedRegFreeWinRT-AutoInitializer.cpp, which a self-contained MSBuild project compiles in).
STDAPI WindowsAppRuntime_EnsureIsLoaded();

namespace xaml = winrt::Microsoft::UI::Xaml;
namespace controls = winrt::Microsoft::UI::Xaml::Controls;
using facebook::react::SurfaceId;

namespace {

constexpr SurfaceId kAppSurface = 1;

struct Host {
  ngn::HostOs os;
  std::optional<ngn::LaunchSettings> settings;
  std::shared_ptr<ngn::winui::WinuiBackend> backend;
  std::shared_ptr<ngn::MountingManager> mounting;
  std::unique_ptr<ngn::InputDispatcher> input;
  std::shared_ptr<ngn::HostState> state;
  std::unique_ptr<ngn::Runtime> runtime;
  std::shared_ptr<ngn::winui::WinuiWindows> windows;
  std::shared_ptr<ngn::WindowHost> windowHost;
  std::shared_ptr<ngn::winui::WinuiMenus> winuiMenus;
  std::shared_ptr<ngn::MenuHost> menus;
  // Each surface's canvas and the pointer input read on it; a surface's container is its id.
  std::map<SurfaceId, controls::Canvas> surfaces;
  std::map<SurfaceId, std::unique_ptr<ngn::winui::SurfaceInput>> inputs;
  winrt::Microsoft::UI::Dispatching::DispatcherQueueTimer beat{nullptr};
  winrt::Microsoft::UI::Dispatching::DispatcherQueueTimer animation{nullptr};
  // Whether the app's own window was shown: once the app renders into its surface.
  bool appShown{false};
} gHost;

// Each window's header row (app-windows.h), which the backend fills from its front header.
std::map<SurfaceId, controls::Grid> gHeaderRows;
std::map<SurfaceId, controls::Grid> gWindowGrids;
// The tray's icons, which go as the app quits.
std::shared_ptr<ngn::winui::NotifyIconTray> gTrayIcons;
// The scheme the app draws its windows in (Appearance.setColorScheme), or none to follow Windows.
std::optional<std::string> gScheme;
// The app's undo stack, which Edit > Undo and Redo reach when no text box has the focus.
std::shared_ptr<ngn::UndoManager> gUndo;
// The badge count, drawn over the taskbar buttons; kept for a window not shown yet.
int gBadge = 0;

void applyTheme(const controls::Grid &grid) {
  // The scheme the window draws in, and its background in it: Windows' own window colours, under
  // the menu bar and the header row, which take their text colour from the theme.
  bool dark = gScheme.value_or(ngn::winui::systemColorScheme()) == "dark";
  grid.RequestedTheme(dark ? xaml::ElementTheme::Dark : xaml::ElementTheme::Light);
  grid.Background(xaml::Media::SolidColorBrush(dark ? winrt::Windows::UI::ColorHelper::FromArgb(255, 0x20, 0x20, 0x20)
                                                    : winrt::Windows::UI::ColorHelper::FromArgb(255, 0xf3, 0xf3, 0xf3)));
  ngn::winui::setFramesDark(dark);
}

std::mutex gBundleMutex;
std::string gBundle;

ngn::ProcessesSetup processesSetup(const ngn::LaunchSettings &settings);
void runMenuItem(const ngn::MenuItem &item, SurfaceId surface);

// What choosing an item of a view's menu does: back and forward go through the window's history,
// and the rest is the view's `contextMenuSelect`.
std::function<void(const ngn::MenuItem &)> viewMenuChosen(facebook::react::Tag tag) {
  return [tag](const ngn::MenuItem &item) {
    if (item.command == ngn::MenuCommand::Back || item.command == ngn::MenuCommand::Forward) {
      auto *view = gHost.backend->data(tag);
      gHost.menus->navigate(
          item.command == ngn::MenuCommand::Back ? ngn::NavigationDirection::Back : ngn::NavigationDirection::Forward,
          view ? view->surfaceId : kAppSurface);
    } else {
      gHost.input->contextMenuSelect(tag, item.id);
    }
  };
}
void logStartup(const std::string &line);

std::string exeFolder() {
  wchar_t path[MAX_PATH];
  DWORD n = GetModuleFileNameW(nullptr, path, MAX_PATH);
  return ngn::pathText(std::filesystem::path(std::wstring(path, n)).parent_path());
}

std::optional<std::string> env(const std::string &name) {
  if (const char *value = std::getenv(name.c_str())) {
    return std::string(value);
  }
  return std::nullopt;
}

std::string knownFolder(const KNOWNFOLDERID &id) {
  PWSTR wide = nullptr;
  std::string out;
  if (SUCCEEDED(SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, nullptr, &wide))) {
    out = ngn::pathText(std::filesystem::path(wide));
  }
  CoTaskMemFree(wide);
  return out;
}

// Windows' text size (Settings, Accessibility, Text size), which React Native reads as the font scale.
winrt::Windows::UI::ViewManagement::UISettings gUiSettings{nullptr};

float fontScale() {
  return gUiSettings ? static_cast<float>(gUiSettings.TextScaleFactor()) : 1.0f;
}

ngn::SurfaceMetrics surfaceMetrics(double width, double height, double scale) {
  return {.size = {static_cast<facebook::react::Float>(width), static_cast<facebook::react::Float>(height)},
          .pointScale = static_cast<float>(scale),
          .fontScale = fontScale()};
}

// What Dimensions reports: the front window's content size and scale, and the screen's size.
ngn::WindowMetrics windowMetrics(double width, double height, double scale) {
  double screenWidth = GetSystemMetrics(SM_CXSCREEN) / scale, screenHeight = GetSystemMetrics(SM_CYSCREEN) / scale;
  return {
      .window = {.width = width, .height = height, .scale = scale, .fontScale = fontScale()},
      .screen = {.width = screenWidth, .height = screenHeight, .scale = scale, .fontScale = fontScale()},
  };
}

// The text size changed: every surface lays out again at it.
void followFontScale() {
  for (const auto &[surface, canvas] : gHost.surfaces) {
    if (gHost.runtime && canvas.ActualWidth() > 0) {
      double scale = ngn::winui::scaleOf(canvas);
      gHost.runtime->updateSurface(surface, surfaceMetrics(canvas.ActualWidth(), canvas.ActualHeight(), scale));
      gHost.state->metrics.set(windowMetrics(canvas.ActualWidth(), canvas.ActualHeight(), scale));
    }
  }
}

// The app's own window shows once the app renders into its surface: an app that opens its windows
// through AppWindows leaves it empty and never shown.
void showAppWindowIfUsed() {
  const auto *root = gHost.mounting->tree().find(kAppSurface);
  if (gHost.appShown || !root || root->children.empty()) {
    return;
  }
  gHost.appShown = true;
  gHost.windows->show(kAppSurface);
  // A badge set before the window had a taskbar button.
  if (gBadge > 0) {
    ngn::winui::showTaskbarBadge(gBadge);
  }
}

// Calls `fn` once after `ms` on the UI thread, from any thread; the answer cancels it.
std::function<void()> uiTimer(double ms, std::function<void()> fn) {
  auto cancelled = std::make_shared<std::atomic<bool>>(false);
  gHost.backend->runOnUiThread([ms, fn = std::move(fn), cancelled]() mutable {
    auto timer = winrt::Microsoft::UI::Dispatching::DispatcherQueue::GetForCurrentThread().CreateTimer();
    timer.Interval(std::chrono::microseconds(static_cast<int64_t>(std::max(0.0, ms) * 1000)));
    timer.IsRepeating(false);
    // The timer keeps itself until it fires.
    auto held = std::make_shared<winrt::Microsoft::UI::Dispatching::DispatcherQueueTimer>(timer);
    timer.Tick([fn = std::move(fn), cancelled, held](auto &&, auto &&) mutable {
      held->Stop();
      if (!*cancelled) {
        fn();
      }
      held.reset();
    });
    timer.Start();
  });
  return [cancelled] { *cancelled = true; };
}

void startRuntime() {
  const auto &settings = *gHost.settings;
  std::string appId = settings.appId.empty() ? settings.title : settings.appId;
  {
    std::lock_guard lock(gBundleMutex);
    gBundle = settings.bundle;
  }

  gHost.backend = std::make_shared<ngn::winui::WinuiBackend>();
  auto views = ngn::makeHostViews(gHost.backend, gHost.backend, [](double ms, std::function<void()> fn) -> std::function<void()> {
    auto cancelled = std::make_shared<bool>(false);
    auto queue = winrt::Microsoft::UI::Dispatching::DispatcherQueue::GetForCurrentThread();
    auto timer = queue.CreateTimer();
    timer.Interval(std::chrono::microseconds(static_cast<int64_t>(ms * 1000)));
    timer.IsRepeating(false);
    timer.Tick([cancelled, fn = std::move(fn)](auto &&, auto &&) {
      if (!*cancelled) {
        fn();
      }
    });
    timer.Start();
    return [cancelled, timer] {
      *cancelled = true;
      timer.Stop();
    };
  });
  gHost.mounting = views.mounting;
  gHost.input = std::move(views.input);
  gHost.backend->onScrollOffset = [](facebook::react::Tag tag, facebook::react::Point offset) {
    gHost.mounting->tree().setScrollOffset(tag, offset);
  };
  if (settings.logCommits) {
    gHost.mounting->onCommit = [](SurfaceId surface, double ms) {
      std::fprintf(stderr, "[ngn] commit %d %.1f ms\n", surface, ms);
      std::fflush(stderr);
    };
  }
  // A header item's slot: its own input container, rooted at the item, its id the item's tag (which
  // no surface id reaches).
  gHost.backend->attachInput = [](controls::Canvas canvas, SurfaceId surface, facebook::react::Tag tag) {
    gHost.input->addContainer(tag, surface, tag);
    gHost.inputs[-tag] = std::make_unique<ngn::winui::SurfaceInput>(canvas, tag, surface, gHost.input.get());
  };
  gHost.backend->detachInput = [](facebook::react::Tag tag) {
    gHost.inputs.erase(-tag);
    gHost.input->removeContainer(tag);
  };
  gHost.backend->headerSlot = [](SurfaceId surface) -> controls::Grid {
    auto it = gHeaderRows.find(surface);
    return it == gHeaderRows.end() ? nullptr : it->second;
  };
  gHost.backend->modals().windowGrid = [](SurfaceId surface) -> controls::Grid {
    auto it = gWindowGrids.find(surface);
    return it == gWindowGrids.end() ? nullptr : it->second;
  };
  gHost.backend->modals().sheetNodes = [](SurfaceId surface, facebook::react::Tag tag) -> std::optional<ngn::SheetNode> {
    return gHost.runtime ? gHost.runtime->sheetNode(surface, tag) : std::nullopt;
  };
  gHost.backend->onBack = [](SurfaceId surface) { gHost.menus->navigate(ngn::NavigationDirection::Back, surface); };
  gHost.backend->onMount = [](SurfaceId surface) {
    gHost.input->didMount(surface);
    if (surface == kAppSurface) {
      showAppWindowIfUsed();
    }
  };
  gHost.winuiMenus = std::make_shared<ngn::winui::WinuiMenus>(
      [](std::function<void()> task) { gHost.backend->runOnUiThread(std::move(task)); }, runMenuItem);
  gHost.menus = std::make_shared<ngn::MenuHost>(
      gHost.winuiMenus,
      ngn::DefaultMenuOptions{.appName = settings.title, .developer = ngn::DevServer::fromBundleUrl(settings.bundle).has_value(), .os = gHost.os});
  // The cursor the views under the pointer ask for, on each surface: only the one under the
  // pointer shows it.
  gHost.input->onCursor = [](facebook::react::Cursor cursor) {
    for (auto &[container, input] : gHost.inputs) {
      input->showCursor(cursor);
    }
  };
  // A view's context menu (its `contextMenu` prop), drawn where the secondary click was.
  ngn::winui::setContextMenuShower([](const controls::Canvas &surface, const ngn::PointerInput &input) {
    auto target = gHost.input->contextMenuAt(input);
    if (!target) {
      return false;
    }
    ngn::winui::showMenu(surface, std::pair{double(input.point.x), double(input.point.y)}, target->items, viewMenuChosen(target->tag));
    return true;
  });
  // A press's menu (`<pressable [menu]>`), under the view pressed.
  gHost.menus->popUpMenu = [](facebook::react::Tag tag, std::vector<ngn::MenuItem> items) {
    gHost.backend->runOnUiThread([tag, items = std::move(items)] {
      auto *view = gHost.backend->data(tag);
      if (view != nullptr && view->element) {
        ngn::winui::showMenu(view->element, std::nullopt, items, viewMenuChosen(tag));
      }
    });
  };
  gHost.windows = std::make_shared<ngn::winui::WinuiWindows>(ngn::winui::WinuiWindows::Hooks{
      .runOnUiThread = [](std::function<void()> task) { gHost.backend->runOnUiThread(std::move(task)); },
      .addSurface =
          [](SurfaceId surface, controls::Canvas canvas) {
            gHost.surfaces[surface] = canvas;
            gHost.backend->addSurface(surface, canvas);
            gHost.input->addContainer(surface, surface, surface);
            gHost.inputs[surface] = std::make_unique<ngn::winui::SurfaceInput>(canvas, surface, surface, gHost.input.get());
          },
      .removeSurface =
          [](SurfaceId surface) {
            gHost.inputs.erase(surface);
            gHost.input->removeContainer(surface);
            gHost.backend->removeSurface(surface);
            gHost.surfaces.erase(surface);
            gHost.winuiMenus->forget(surface);
            gHeaderRows.erase(surface);
            gWindowGrids.erase(surface);
          },
      .startSurface =
          [](SurfaceId surface, double width, double height, double scale) {
            gHost.backend->setScale(scale);
            gHost.state->metrics.set(windowMetrics(width, height, scale));
            // The app's surface runs the app; a window's runs nothing until the app renders into it.
            gHost.runtime->startSurface(surface, surface == kAppSurface ? gHost.settings->module : "",
                                        surfaceMetrics(width, height, scale));
          },
      .resizeSurface =
          [](SurfaceId surface, double width, double height, double scale) {
            gHost.backend->setScale(scale);
            gHost.state->metrics.set(windowMetrics(width, height, scale));
            gHost.runtime->updateSurface(surface, surfaceMetrics(width, height, scale));
            // A sheet stays within the window, and a cover fills it.
            gHost.backend->modals().settle();
          },
      .stopSurface = [](SurfaceId surface) { gHost.runtime->stopSurface(surface); },
      .headerRow = [](SurfaceId surface, controls::Grid row) { gHeaderRows[surface] = row; },
      .windowGrid =
          [](SurfaceId surface, controls::Grid grid) {
            gWindowGrids[surface] = grid;
            // A window opened after the app chose a scheme draws in it too.
            applyTheme(grid);
          },
      .menuBar = [](SurfaceId surface) -> xaml::UIElement { return gHost.winuiMenus->barFor(surface); },
      .quit =
          [] {
            if (gHost.runtime) {
              gHost.beat.Stop();
              gHost.runtime->shutdown();
            }
            if (gTrayIcons) {
              gTrayIcons->removeAll();
            }
            // Out at once, as the GTK host leaves: the runtime's threads would outlive the statics.
            std::fflush(stderr);
            _exit(0);
          },
  });

  std::string appData = ngn::winui::localAppData(appId);
  std::string caches = appData + "/Caches";
  std::error_code ignored;
  std::filesystem::create_directories(caches, ignored);
  auto system = ngn::winui::makeSystem(
      appId,
      {
          .runOnUiThread = [](std::function<void()> task) { gHost.backend->runOnUiThread(std::move(task)); },
          .schemeChanged =
              [](const std::string &scheme) {
                gHost.state->colorScheme.set(scheme);
                // Windows' own scheme changed while the app follows it: its windows follow too.
                gHost.backend->runOnUiThread([] {
                  for (auto &[surface, grid] : gWindowGrids) {
                    applyTheme(grid);
                  }
                });
              },
          .applyScheme =
              [](const std::optional<std::string> &scheme) {
                gScheme = scheme;
                for (auto &[surface, grid] : gWindowGrids) {
                  applyTheme(grid);
                }
              },
          .frontRoot = []() -> xaml::XamlRoot { return gHost.windows ? gHost.windows->frontRoot() : nullptr; },
      });
  // Where a sidebar with an autosaveName keeps whether it is collapsed.
  gHost.backend->splitViews().readPreference = [system](const std::string &key) { return system->preference(key); };
  gHost.backend->splitViews().writePreference = [system](const std::string &key, const folly::dynamic &value) {
    system->setPreference(key, value);
  };
  gHost.state = std::make_shared<ngn::HostState>();
  gHost.state->metrics.set(windowMetrics(ngn::kDefaultWindowWidth, ngn::kDefaultWindowHeight, GetDpiForSystem() / 96.0));
  gHost.state->colorScheme.set(system->colorScheme());
  if (!settings.initialUrl.empty()) {
    gHost.state->setInitialUrl(settings.initialUrl);
  }

  auto curl = ngn::makeCurlNetwork({.cookieFile = appData + "/cookies.txt", .appName = settings.title});
  ngn::NetworkClients network{curl.http, curl.webSockets};

  ngn::FileAccess::Folders folders{
      .cache = caches,
      .document = appData + "/Documents",
      .appData = appData,
      .temp = ngn::pathText(std::filesystem::temp_directory_path(ignored)),
      .home = knownFolder(FOLDERID_Profile),
      .desktop = knownFolder(FOLDERID_Desktop),
      .downloads = knownFolder(FOLDERID_Downloads),
  };
  std::filesystem::create_directories(folders.document, ignored);
  if (auto path = ngn::pathOfUri(settings.bundle)) {
    // An exported bundle on disk: its assets are beside it.
    folders.bundle = ngn::pathText(std::filesystem::path(*path).parent_path());
  }
  static auto fileAccess = std::make_shared<ngn::FileAccess>(folders, folly::dynamic::array());
  ngn::useViewFileAccess(fileAccess);
  gHost.backend->imageLoading = {
      .http = network.http, .cache = std::make_shared<ngn::ImageCache>("", 64 << 20), .files = fileAccess.get()};

  // Kept for the process: ReactHost asks it for modules on every reload.
  static auto modules = std::make_shared<ngn::ModuleRegistry>();
  ngn::addCoreModules(
      *modules,
      {.system = system,
       .state = gHost.state,
       .http = network.http,
       .webSockets = network.webSockets,
       .files = fileAccess,
       .reactNativeVersion = NGN_REACT_NATIVE_VERSION,
       .bundle = [] {
         std::lock_guard lock(gBundleMutex);
         return gBundle;
       },
       .gestures = views.gestures,
       .runOnUiThread = [](std::function<void()> task) { gHost.backend->runOnUiThread(std::move(task)); }});

  // The app's windows (AppWindows), and the desktop modules over what Windows has so far: the rest
  // are absent, which their JavaScript answers as such.
  gHost.windows->appName = settings.title;
  gHost.windowHost = std::make_shared<ngn::WindowHost>(gHost.windows, system);
  auto fileDialogs = ngn::winui::makeFileDialogs(
      [](std::function<void()> task) { gHost.backend->runOnUiThread(std::move(task)); },
      [] { return gHost.windows->frontWindow(); });
  gHost.windows->host = gHost.windowHost;
  // The tray: each <tray-icon> in the taskbar's notification area. Windows has no Dock.
  auto trayHost = std::make_shared<std::weak_ptr<ngn::TrayHost>>();
  gTrayIcons = ngn::winui::makeNotifyIconTray({
      .runOnUiThread = [](std::function<void()> task) { gHost.backend->runOnUiThread(std::move(task)); },
      .press =
          [trayHost](const std::string &icon) {
            if (auto tray = trayHost->lock()) {
              tray->press(icon);
            }
          },
      .menuSelect =
          [trayHost](const std::string &icon, const std::string &id) {
            if (auto tray = trayHost->lock()) {
              tray->menuSelect(icon, id);
            }
          },
      .command = [](ngn::MenuCommand command) { runMenuItem({.command = command}, 0); },
  });
  auto tray = std::make_shared<ngn::TrayHost>(gTrayIcons);
  *trayHost = tray;
  gUndo = ngn::winui::makeUndoManager([] { return gHost.backend->onUiThread(); },
                                      [](std::function<void()> task) { gHost.backend->runOnUiThread(std::move(task)); });
  ngn::addDesktopModules(
      *modules,
      {.os = gHost.os,
       .system = system,
       .state = gHost.state,
       .http = network.http,
       .files = fileAccess,
       .appId = appId,
       .appName = settings.title,
       .caches = caches,
       .noPrompts = settings.noPrompts,
       .windows = gHost.windowHost,
       .menus = gHost.menus,
       .tray = tray,
       .processes = processesSetup(settings),
       .shell = ngn::winui::makeShellOpener(),
       .secrets = ngn::winui::makeSecretStore(appId),
       .sleep = ngn::winui::makeSleepPreventer(),
       .notifications =
           [appData](std::shared_ptr<ngn::NotificationEvents> events) {
             return ngn::winui::makeNotificationCenter(
                 appData, std::move(events),
                 {
                     .clock = {.now = [] { return static_cast<double>(std::chrono::duration_cast<std::chrono::milliseconds>(
                                                                         std::chrono::system_clock::now().time_since_epoch())
                                                                         .count()); },
                               .after = uiTimer},
                     .runOnUiThread = [](std::function<void()> task) { gHost.backend->runOnUiThread(std::move(task)); },
                     .raise = [] { gHost.windows->raise(); },
                     .badge =
                         [](int count) {
                           gBadge = count;
                           ngn::winui::showTaskbarBadge(count);
                         },
                 });
           },
       .undo = gUndo,
       .fileDialogs = fileDialogs,
       .fileWatcher = ngn::winui::makeFileWatcher(),
       // A dev run has no packaged metadata to look in.
       .bundle = ngn::bundleFactsOf([](const std::string &key) -> std::optional<std::string> {
         return gHost.settings->plist ? gHost.settings->plist(key) : std::nullopt;
       }),
       .machine = ngn::winui::machineFacts(),
       .power = ngn::winui::makePowerSource(),
       .fontRegistrar = ngn::winui::makeFontRegistrar(),
       // Players over Windows.Media.Playback; no recording yet.
       .audioOutput = ngn::winui::makeAudioOutput(),
       .videoOutput = ngn::winui::makeVideoOutput(),
       // ImagePicker: the open dialog over the user's files, copied into the caches.
       .photoPicker = ngn::makeFilePhotoPicker(fileDialogs, caches + "/ImagePicker", ngn::winui::imagePixelSize),
       .imageCodec = ngn::winui::makeImageCodec(),
       // expo-print over WebView2, in the front window.
       .printSystem = ngn::winui::makePrintSystem({
           .runOnUiThread = [](std::function<void()> task) { gHost.backend->runOnUiThread(std::move(task)); },
           .hostPanel = []() -> controls::Panel {
             auto root = gHost.windows ? gHost.windows->frontRoot() : nullptr;
             return root && root.Content() ? root.Content().try_as<controls::Panel>() : nullptr;
           },
           .windowContent = [](SurfaceId surface) -> xaml::UIElement {
             auto it = gWindowGrids.find(surface);
             return it == gWindowGrids.end() ? nullptr : xaml::UIElement(it->second);
           },
           .scratch = caches + "/Print/pages",
       }),
       .crypto = ngn::winui::makeCryptoSource(),
       .locales = ngn::winui::makeLocaleSource(),
       .regionCode = ngn::winui::systemRegionCode});

  wchar_t computer[MAX_COMPUTERNAME_LENGTH + 1] = L"windows";
  DWORD computerLength = MAX_COMPUTERNAME_LENGTH + 1;
  GetComputerNameW(computer, &computerLength);
  gHost.runtime = std::make_unique<ngn::Runtime>(
      gHost.mounting, std::make_shared<ngn::winui::DWriteTextMeasurer>(), ngn::winui::makeControlMeasurer(), modules,
      network, settings.bundle,
      ngn::DebuggerIdentity{.appId = appId, .deviceName = ngn::winui::narrow(computer), .os = gHost.os.id});
  gHost.runtime->rightToLeft = [system] { return ngn::appRightToLeft(*system); };
  // The red box is still to come on Windows: each JavaScript error goes to the host's log meanwhile.
  gHost.runtime->onJsError = [](const folly::dynamic &error) { logStartup("js error: " + folly::toJson(error)); };

  auto queue = winrt::Microsoft::UI::Dispatching::DispatcherQueue::GetForCurrentThread();
  ngn::onLayoutAnimationsRunning([](bool running) {
    gHost.backend->runOnUiThread([running] {
      if (running) {
        gHost.animation.Start();
      } else {
        gHost.animation.Stop();
      }
    });
  });
  gHost.animation = queue.CreateTimer();
  gHost.animation.Interval(std::chrono::milliseconds(8));
  gHost.animation.Tick([](auto &&, auto &&) {
    if (gHost.runtime) {
      gHost.runtime->animationTick();
    }
  });
  // The event beat: the XAML thread's loop has no hook for "about to wait", so a timer at the
  // display's pace stands in for one, as react-native-windows beats.
  gHost.beat = queue.CreateTimer();
  gHost.beat.Interval(std::chrono::milliseconds(8));
  gHost.beat.Tick([](auto &&, auto &&) {
    if (gHost.runtime) {
      gHost.runtime->beat();
    }
  });
  gHost.beat.Start();

  if (!gHost.runtime->loadBundle()) {
    std::fprintf(stderr, "ngn-windows: could not load %s\n", settings.bundle.c_str());
    std::fflush(stderr);
    _exit(1);
  }
  // The app's own surface, in a window shown once the app renders into it.
  gHost.windows->makeWindow(kAppSurface, {.title = settings.title}, true);
}

std::string hex(int32_t code) {
  char out[16];
  std::snprintf(out, sizeof out, "%08X", static_cast<uint32_t>(code));
  return out;
}

void logStartup(const std::string &line) {
  std::fprintf(stderr, "ngn-windows: %s\n", line.c_str());
  std::fflush(stderr);
  const auto &settings = *gHost.settings;
  std::string appId = settings.appId.empty() ? settings.title : settings.appId;
  if (FILE *file = std::fopen((ngn::winui::localAppData(appId) + "/host.log").c_str(), "a")) {
    std::fprintf(file, "%s\n", line.c_str());
    std::fclose(file);
  }
}

// Edit's command for the text box that has the focus in `window`, if one has. Whether it took it.
bool editText(ngn::MenuCommand command, const xaml::Window &window) {
  auto content = window.Content();
  auto root = content ? content.XamlRoot() : nullptr;
  auto box = root ? xaml::Input::FocusManager::GetFocusedElement(root).try_as<controls::TextBox>() : nullptr;
  if (!box) {
    return false;
  }
  switch (command) {
    case ngn::MenuCommand::Undo: box.Undo(); return true;
    case ngn::MenuCommand::Redo: box.Redo(); return true;
    case ngn::MenuCommand::Cut: box.CutSelectionToClipboard(); return true;
    case ngn::MenuCommand::Copy: box.CopySelectionToClipboard(); return true;
    case ngn::MenuCommand::Paste: box.PasteFromClipboard(); return true;
    case ngn::MenuCommand::SelectAll: box.SelectAll(); return true;
    case ngn::MenuCommand::Delete: box.SelectedText(L""); return true;
    default: return false;
  }
}

// A menu item chosen in a window: the OS's own commands here, the rest the app's (MenuHost::choose),
// as the GTK host's runMenuItem does.
void runMenuItem(const ngn::MenuItem &item, SurfaceId surface) {
  auto window = gHost.windows ? gHost.windows->window(surface) : nullptr;
  switch (item.command) {
    case ngn::MenuCommand::Reload: gHost.runtime->reload(); return;
    case ngn::MenuCommand::OpenDevTools: gHost.runtime->openDebugger(); return;
    case ngn::MenuCommand::Quit: gHost.windows->beginQuit(); return;
    case ngn::MenuCommand::CloseWindow:
      // As the close button does: the app decides (closeRequested).
      if (window && gHost.windowHost->closeRequested(surface)) {
        window.Close();
      }
      return;
    case ngn::MenuCommand::ToggleSidebar:
      // The window's split view (split-views.h); a window without one leaves it to the app.
      if (gHost.backend->splitViews().toggle(surface)) {
        return;
      }
      break;
    case ngn::MenuCommand::ToggleFullScreen:
      if (window) {
        auto app = window.AppWindow();
        bool full = app.Presenter().Kind() == winrt::Microsoft::UI::Windowing::AppWindowPresenterKind::FullScreen;
        app.SetPresenter(full ? winrt::Microsoft::UI::Windowing::AppWindowPresenterKind::Overlapped
                              : winrt::Microsoft::UI::Windowing::AppWindowPresenterKind::FullScreen);
      }
      return;
    default: break;
  }
  if (window && editText(item.command, window)) {
    return;
  }
  // Undo and Redo are a focused text box's own, else the app's, as on macOS.
  if (item.command == ngn::MenuCommand::Undo || item.command == ngn::MenuCommand::Redo) {
    item.command == ngn::MenuCommand::Undo ? gUndo->undo() : gUndo->redo();
    return;
  }
  gHost.menus->choose(item, surface);
}

// What Processes may run: the programs the app declared, looked for on Windows' own folders, with
// the environment the app was started with.
ngn::ProcessesSetup processesSetup(const ngn::LaunchSettings &settings) {
  ngn::ProcessesSetup setup;
  if (!settings.capabilitiesJson.empty()) {
    try {
      setup.capabilities = ngn::parseCapabilities(folly::parseJson(settings.capabilitiesJson));
    } catch (const std::exception &) {
      // Malformed capabilities are none: a capability not understood is not had.
    }
  }
  if (wchar_t *block = GetEnvironmentStringsW()) {
    for (const wchar_t *entry = block; *entry; entry += std::wcslen(entry) + 1) {
      std::string text = ngn::winui::narrow(entry);
      // Windows keeps a few entries for its drives' working folders, named "=C:".
      if (auto equals = text.find('=', 1); equals != std::string::npos) {
        setup.environment[text.substr(0, equals)] = text.substr(equals + 1);
      }
    }
    FreeEnvironmentStringsW(block);
  }
  setup.lookup = {
      .isExecutable =
          [](const std::string &path) {
            std::error_code error;
            return std::filesystem::is_regular_file(std::filesystem::path(path), error);
          },
      .searchPath = gHost.os.searchPath,
      .home = ngn::accountHome(),
  };
  return setup;
}

struct App : xaml::ApplicationT<App, xaml::Markup::IXamlMetadataProvider> {
  xaml::XamlTypeInfo::XamlControlsXamlMetaDataProvider provider;

  void OnLaunched(const xaml::LaunchActivatedEventArgs &) {
    // A WinRT error that reaches XAML ends the process with no word of what it was: it goes to
    // stderr and the crash report's folder first.
    UnhandledException([](auto &&, const xaml::UnhandledExceptionEventArgs &args) {
      logStartup("unhandled: " + winrt::to_string(args.Message()) + " (0x" + hex(args.Exception()) + ")");
    });
    try {
      launch();
    } catch (const winrt::hresult_error &error) {
      logStartup("launch failed: " + winrt::to_string(error.message()) + " (0x" + hex(error.code()) + ")");
      throw;
    } catch (const std::exception &error) {
      logStartup(std::string("launch failed: ") + error.what());
      throw;
    }
  }

  void launch() {
    Resources().MergedDictionaries().Append(controls::XamlControlsResources());
    gUiSettings = winrt::Windows::UI::ViewManagement::UISettings();
    // A change of the text size comes on a thread of its own: the surface lays out again on the UI
    // thread at the new scale.
    gUiSettings.TextScaleFactorChanged([](auto &&, auto &&) {
      if (gHost.backend) {
        gHost.backend->runOnUiThread(followFontScale);
      }
    });
    // The apps mode in Settings, light or dark: Appearance's scheme follows it as it changes.
    gUiSettings.ColorValuesChanged([](auto &&, auto &&) {
      if (gHost.backend) {
        gHost.backend->runOnUiThread([] { gHost.state->colorScheme.set(ngn::winui::systemColorScheme()); });
      }
    });
    startRuntime();
  }

  xaml::Markup::IXamlType GetXamlType(const winrt::Windows::UI::Xaml::Interop::TypeName &type) {
    return provider.GetXamlType(type);
  }
  xaml::Markup::IXamlType GetXamlType(const winrt::hstring &name) {
    return provider.GetXamlType(name);
  }
  winrt::com_array<xaml::Markup::XmlnsDefinition> GetXmlnsDefinitions() {
    return provider.GetXmlnsDefinitions();
  }
};

} // namespace

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
  // The arguments as UTF-8, which the process's code page is (the manifest's activeCodePage).
  int argc = 0;
  LPWSTR *wide = CommandLineToArgvW(GetCommandLineW(), &argc);
  std::vector<std::string> args;
  for (int i = 1; i < argc; i++) {
    args.push_back(ngn::winui::narrow(wide[i]));
  }
  LocalFree(wide);
  // A GUI executable has no console: a dev run's output goes to the terminal that started it.
  if (const char *file = std::getenv("NGN_LOG_FILE")) {
    // NGN_LOG_FILE takes what the host and the runtime print, wherever the host was started from.
    std::freopen(file, "a", stdout);
    std::freopen(file, "a", stderr);
  } else if (AttachConsole(ATTACH_PARENT_PROCESS)) {
    std::freopen("CONOUT$", "w", stdout);
    std::freopen("CONOUT$", "w", stderr);
  }

  gHost.os = ngn::windowsOs();
  // A package (bin/package-windows.mjs) puts metadata.json beside the executable, as a Linux
  // package does beside its host.
  std::string folder = exeFolder();
  auto metadata = ngn::packagedMetadata(folder);
  if (auto *problem = std::get_if<std::string>(&metadata)) {
    std::fprintf(stderr, "ngn-windows: %s\n", problem->c_str());
    return 2;
  }
  auto launch = ngn::launchSettings(
      {.args = args, .env = env, .plist = std::get<ngn::LaunchSources::Lookup>(metadata), .resourcePath = folder}, gHost.os);
  if (auto *usage = std::get_if<std::string>(&launch)) {
    std::fprintf(stderr, "%s\n", usage->c_str());
    return 2;
  }
  gHost.settings = std::get<ngn::LaunchSettings>(launch);
  std::string appId = gHost.settings->appId.empty() ? gHost.settings->title : gHost.settings->appId;
  ngn::installCrashReport(ngn::winui::localAppData(appId) + "/crash.txt", gHost.os.program);

  if (FAILED(WindowsAppRuntime_EnsureIsLoaded())) {
    std::fprintf(stderr, "ngn-windows: the Windows App SDK beside the executable did not load\n");
    return 1;
  }
  winrt::init_apartment(winrt::apartment_type::single_threaded);
  xaml::Application::Start([](auto &&) { winrt::make<App>(); });
  return 0;
}
