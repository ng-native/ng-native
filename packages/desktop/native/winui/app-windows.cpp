#include "app-windows.h"

#include "dwrite-text.h"

#include <windows.h>
#undef GetCurrentTime
#include <microsoft.ui.xaml.window.h>

#include <winrt/Microsoft.UI.Dispatching.h>
#include <winrt/Microsoft.UI.Windowing.h>
#include <winrt/Microsoft.UI.Xaml.Media.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.h>
#include <winrt/Windows.UI.h>

namespace xaml = winrt::Microsoft::UI::Xaml;
namespace controls = winrt::Microsoft::UI::Xaml::Controls;
namespace windowing = winrt::Microsoft::UI::Windowing;

namespace ngn::winui {

double scaleOf(const xaml::UIElement &element) {
  auto root = element ? element.XamlRoot() : nullptr;
  return root ? root.RasterizationScale() : GetDpiForSystem() / 96.0;
}

namespace {

HWND handleOf(const xaml::Window &window) {
  HWND hwnd = nullptr;
  if (auto native = window.try_as<::IWindowNative>()) {
    native->get_WindowHandle(&hwnd);
  }
  return hwnd;
}

// The app.ico a package puts beside the executable (bin/package-windows.mjs), for the title bar
// and the taskbar; empty in a dev run, which keeps the executable's own.
winrt::hstring packagedIcon() {
  static const winrt::hstring icon = [] {
    std::wstring path(MAX_PATH, L'\0');
    for (;;) {
      DWORD length = GetModuleFileNameW(nullptr, path.data(), static_cast<DWORD>(path.size()));
      if (length == 0) {
        return winrt::hstring();
      }
      if (length < path.size()) {
        path.resize(length);
        break;
      }
      path.resize(path.size() * 2);
    }
    path = path.substr(0, path.find_last_of(L'\\') + 1) + L"app.ico";
    return GetFileAttributesW(path.c_str()) == INVALID_FILE_ATTRIBUTES ? winrt::hstring() : winrt::hstring(path);
  }();
  return icon;
}

} // namespace

WinuiWindows::WinuiWindows(Hooks hooks) : hooks_(std::move(hooks)) {}

WinuiWindows::~WinuiWindows() = default;

xaml::Window WinuiWindows::window(SurfaceId surface) const {
  auto it = windows_.find(surface);
  return it == windows_.end() ? nullptr : it->second.window;
}

HWND WinuiWindows::frontWindow() const {
  if (auto it = windows_.find(front_); it != windows_.end()) {
    return handleOf(it->second.window);
  }
  for (const auto &[surface, entry] : windows_) {
    if (entry.window && entry.window.Visible()) {
      return handleOf(entry.window);
    }
  }
  return nullptr;
}

xaml::XamlRoot WinuiWindows::frontRoot() const {
  auto rootOf = [](const Entry &entry) -> xaml::XamlRoot {
    auto content = entry.window ? entry.window.Content() : nullptr;
    return content ? content.XamlRoot() : nullptr;
  };
  if (auto it = windows_.find(front_); it != windows_.end()) {
    return rootOf(it->second);
  }
  for (const auto &[surface, entry] : windows_) {
    if (entry.window && entry.window.Visible()) {
      return rootOf(entry);
    }
  }
  return nullptr;
}

void WinuiWindows::place(Entry &entry, const WindowRequest &request, const WindowPlacement *placement) {
  auto app = entry.window.AppWindow();
  double scale = GetDpiForSystem() / 96.0;
  double width = placement ? placement->frame.width : request.width.value_or(kDefaultWindowWidth);
  double height = placement ? placement->frame.height : request.height.value_or(kDefaultWindowHeight);
  // AppWindow sizes its outer frame in pixels: the content's size plus the title bar's.
  app.ResizeClient({static_cast<int32_t>(width * scale), static_cast<int32_t>(height * scale)});
  if (auto presenter = app.Presenter().try_as<windowing::OverlappedPresenter>()) {
    presenter.IsResizable(request.resizable);
    presenter.IsMaximizable(request.resizable);
    if (request.minWidth || request.minHeight) {
      presenter.PreferredMinimumWidth(static_cast<int32_t>(request.minWidth.value_or(0) * scale));
      presenter.PreferredMinimumHeight(static_cast<int32_t>(request.minHeight.value_or(0) * scale));
    }
    if (placement && placement->frame.maximized) {
      presenter.Maximize();
    }
  }
  if (request.fullScreen || (placement && placement->frame.fullScreen)) {
    app.SetPresenter(windowing::AppWindowPresenterKind::FullScreen);
  }
  if (request.titleBar != TitleBar::Default) {
    // The content runs under the title bar, whose buttons stay: Windows draws them over it.
    entry.window.ExtendsContentIntoTitleBar(true);
  }
}

controls::Canvas WinuiWindows::makeWindow(SurfaceId surface, const WindowRequest &request, bool app) {
  Entry entry;
  entry.app = app;
  entry.window = xaml::Window();
  entry.window.Title(winrt::to_hstring(request.title.empty() ? appName : request.title));
  if (auto icon = packagedIcon(); !icon.empty()) {
    entry.window.AppWindow().SetIcon(icon);
  }
  entry.canvas = controls::Canvas();
  // Transparent rather than none, so the pointer over an empty part of the window reaches it.
  entry.canvas.Background(xaml::Media::SolidColorBrush(winrt::Windows::UI::Colors::Transparent()));
  // The menu bar above the surface, in a row of its own.
  controls::Grid root;
  controls::RowDefinition barRow;
  barRow.Height(xaml::GridLengthHelper::Auto());
  root.RowDefinitions().Append(barRow);
  controls::RowDefinition headerRow;
  headerRow.Height(xaml::GridLengthHelper::Auto());
  root.RowDefinitions().Append(headerRow);
  root.RowDefinitions().Append(controls::RowDefinition());
  if (auto bar = hooks_.menuBar ? hooks_.menuBar(surface) : nullptr) {
    controls::Grid::SetRow(bar.as<xaml::FrameworkElement>(), 0);
    root.Children().Append(bar);
  }
  // The front screen's header, as GTK's header bar holds it: a back button and items either side
  // of the title, hidden while there is none.
  controls::Grid header;
  header.MinHeight(40);
  header.Padding(xaml::ThicknessHelper::FromLengths(4, 0, 8, 0));
  header.Visibility(xaml::Visibility::Collapsed);
  controls::ColumnDefinition leading, middle, trailing;
  leading.Width(xaml::GridLengthHelper::Auto());
  trailing.Width(xaml::GridLengthHelper::Auto());
  header.ColumnDefinitions().Append(leading);
  header.ColumnDefinitions().Append(middle);
  header.ColumnDefinitions().Append(trailing);
  controls::Grid::SetRow(header, 1);
  root.Children().Append(header);
  if (hooks_.headerRow) {
    hooks_.headerRow(surface, header);
  }
  controls::Grid::SetRow(entry.canvas, 2);
  root.Children().Append(entry.canvas);
  entry.window.Content(root);
  auto canvas = entry.canvas;
  canvas.SizeChanged([this, surface](auto &&, auto &&) { report(surface); });
  canvas.Loaded([this, surface, canvas](auto &&, auto &&) {
    canvas.XamlRoot().Changed([this, surface](auto &&, auto &&) { report(surface); });
    report(surface);
  });
  entry.window.Activated([this, surface](auto &&, const xaml::WindowActivatedEventArgs &args) {
    bool active = args.WindowActivationState() != xaml::WindowActivationState::Deactivated;
    if (active) {
      front_ = surface;
    }
    if (auto h = host.lock()) {
      h->focused(active ? std::optional<SurfaceId>(surface) : std::nullopt);
    }
  });
  entry.window.AppWindow().Closing([this, surface](auto &&, const windowing::AppWindowClosingEventArgs &args) {
    auto it = windows_.find(surface);
    if (it == windows_.end() || it->second.closing || quitting_) {
      return;
    }
    auto h = host.lock();
    // The app decides: it closes the window itself (closeWindow) once it agrees.
    if (h && !it->second.app && !h->closeRequested(surface)) {
      args.Cancel(true);
    }
  });
  entry.window.Closed([this, surface](auto &&, auto &&) { closed(surface); });
  place(entry, request, nullptr);
  windows_[surface] = entry;
  if (hooks_.windowGrid) {
    hooks_.windowGrid(surface, root);
  }
  if (hooks_.addSurface) {
    hooks_.addSurface(surface, canvas);
  }
  return canvas;
}

void WinuiWindows::show(SurfaceId surface) {
  if (auto it = windows_.find(surface); it != windows_.end()) {
    it->second.window.Activate();
  }
}

void WinuiWindows::raise() {
  auto shown = [](const Entry &entry) { return entry.window && entry.window.Visible() && !entry.closing; };
  if (auto it = windows_.find(front_); it != windows_.end() && shown(it->second)) {
    it->second.window.Activate();
    return;
  }
  for (auto &[surface, entry] : windows_) {
    if (shown(entry)) {
      entry.window.Activate();
      return;
    }
  }
}

void WinuiWindows::report(SurfaceId surface) {
  auto it = windows_.find(surface);
  if (it == windows_.end() || !it->second.canvas) {
    return;
  }
  auto &entry = it->second;
  double width = entry.canvas.ActualWidth(), height = entry.canvas.ActualHeight();
  if (width <= 0 || height <= 0) {
    return;
  }
  double scale = scaleOf(entry.canvas);
  if (!entry.started) {
    entry.started = true;
    if (hooks_.startSurface) {
      hooks_.startSurface(surface, width, height, scale);
    }
  } else if (hooks_.resizeSurface) {
    hooks_.resizeSurface(surface, width, height, scale);
  }
  if (auto h = host.lock(); h && !entry.app) {
    auto app = entry.window.AppWindow();
    auto position = app.Position();
    WindowFrame frame{.x = position.X / scale, .y = position.Y / scale, .width = width, .height = height};
    if (auto presenter = app.Presenter().try_as<windowing::OverlappedPresenter>()) {
      frame.maximized = presenter.State() == windowing::OverlappedPresenterState::Maximized;
    }
    frame.fullScreen = app.Presenter().Kind() == windowing::AppWindowPresenterKind::FullScreen;
    h->resized(surface, frame, scale);
  }
}

void WinuiWindows::closed(SurfaceId surface) {
  auto it = windows_.find(surface);
  if (it == windows_.end()) {
    return;
  }
  bool app = it->second.app;
  windows_.erase(it);
  if (hooks_.stopSurface) {
    hooks_.stopSurface(surface);
  }
  if (hooks_.removeSurface) {
    hooks_.removeSurface(surface);
  }
  bool anyShown = false;
  for (const auto &[other, entry] : windows_) {
    anyShown = anyShown || (entry.window && entry.window.Visible());
  }
  if (anyShown || quitting_) {
    return;
  }
  auto h = host.lock();
  if (app || !h || h->lastWindowClosed()) {
    if (hooks_.quit) {
      hooks_.quit();
    }
  }
}

void WinuiWindows::openWindow(SurfaceId surface, const WindowRequest &request, const WindowPlacement &placement, std::function<void()> opened) {
  hooks_.runOnUiThread([this, surface, request, placement, opened = std::move(opened)] {
    makeWindow(surface, request);
    auto &entry = windows_[surface];
    place(entry, request, &placement);
    // Shown at once: the surface starts as the window lays out, and its first frame follows.
    entry.window.Activate();
    if (opened) {
      opened();
    }
  });
}

void WinuiWindows::closeWindow(SurfaceId surface) {
  hooks_.runOnUiThread([this, surface] {
    if (auto it = windows_.find(surface); it != windows_.end()) {
      it->second.closing = true;
      it->second.window.Close();
    }
  });
}

void WinuiWindows::focusWindow(SurfaceId surface) {
  hooks_.runOnUiThread([this, surface] {
    if (auto it = windows_.find(surface); it != windows_.end()) {
      it->second.window.Activate();
    }
  });
}

void WinuiWindows::setWindowTitle(SurfaceId surface, const std::string &title) {
  hooks_.runOnUiThread([this, surface, title] {
    if (auto it = windows_.find(surface); it != windows_.end()) {
      it->second.window.Title(winrt::to_hstring(title.empty() ? appName : title));
    }
  });
}

void WinuiWindows::beginQuit() {
  hooks_.runOnUiThread([this] {
    auto h = host.lock();
    auto reply = h ? h->quitRequested() : QuitReply::Now;
    if (reply == QuitReply::Now) {
      replyToQuit(true);
    }
  });
}

void WinuiWindows::replyToQuit(bool proceed) {
  hooks_.runOnUiThread([this, proceed] {
    if (proceed && hooks_.quit) {
      quitting_ = true;
      hooks_.quit();
    }
  });
}

void WinuiWindows::after(double seconds, std::function<void()> task) {
  hooks_.runOnUiThread([seconds, task = std::move(task)] {
    auto timer = winrt::Microsoft::UI::Dispatching::DispatcherQueue::GetForCurrentThread().CreateTimer();
    timer.Interval(std::chrono::microseconds(static_cast<int64_t>(seconds * 1e6)));
    timer.IsRepeating(false);
    // The timer keeps itself alive through its handler until it fires.
    auto keep = std::make_shared<winrt::Microsoft::UI::Dispatching::DispatcherQueueTimer>(timer);
    timer.Tick([task, keep](auto &&, auto &&) mutable {
      keep->Stop();
      task();
      keep.reset();
    });
    timer.Start();
  });
}

} // namespace ngn::winui
