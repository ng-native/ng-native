// The app's windows on WinUI 3, the core's WindowBackend (app-windows.h): each a XAML Window whose
// content is the Canvas its surface mounts into, sized as WindowHost places it (the saved size,
// maximised or full screen; Windows places it). The window reports its size, state and focus to
// the WindowHost, and its close button asks it (closeRequested) before it closes; closing the last
// window quits when WindowHost says so, as on Linux.
#pragma once

#include "ngn/app-windows.h"

#include <windows.h>
#undef GetCurrentTime
#include <winrt/Microsoft.UI.Xaml.Controls.h>
#include <winrt/Microsoft.UI.Xaml.h>

#include <functional>
#include <map>
#include <memory>

namespace ngn::winui {

class WinuiWindows final : public WindowBackend {
 public:
  struct Hooks {
    std::function<void(std::function<void()>)> runOnUiThread;
    // A surface's canvas came to be: the backend mounts into it and the input reads it.
    std::function<void(SurfaceId, winrt::Microsoft::UI::Xaml::Controls::Canvas)> addSurface;
    std::function<void(SurfaceId)> removeSurface;
    // The surface starts, or lays out again, at its canvas's size and the window's scale.
    std::function<void(SurfaceId, double width, double height, double scale)> startSurface;
    std::function<void(SurfaceId, double width, double height, double scale)> resizeSurface;
    std::function<void(SurfaceId)> stopSurface;
    // The row a window's front screen's header goes into, made with the window.
    std::function<void(SurfaceId, winrt::Microsoft::UI::Xaml::Controls::Grid)> headerRow;
    // The grid the window is laid out in: the menu bar, the header row and the content, in rows 0 to
    // 2, which a presentation goes over.
    std::function<void(SurfaceId, winrt::Microsoft::UI::Xaml::Controls::Grid)> windowGrid;
    // The menu bar a window shows above its surface, or null for none.
    std::function<winrt::Microsoft::UI::Xaml::UIElement(SurfaceId)> menuBar;
    std::function<void()> quit;
  };

  explicit WinuiWindows(Hooks hooks);
  ~WinuiWindows() override;

  // The name a window with no title of its own takes, as GTK titles it.
  std::string appName;
  // The WindowHost the windows report to, set once both exist.
  std::weak_ptr<WindowHost> host;
  // The window `surface` draws into, or null.
  winrt::Microsoft::UI::Xaml::Window window(SurfaceId surface) const;
  // Makes a window for `surface` that is no app window: the app's own surface, which shows once the
  // app renders into it (show).
  winrt::Microsoft::UI::Xaml::Controls::Canvas makeWindow(SurfaceId surface, const WindowRequest &request, bool app = false);
  void show(SurfaceId surface);
  // Brings the app to the front: the window last in front, or another the app shows. An app that
  // opens its windows through AppWindows never shows its own surface's, which this leaves hidden.
  void raise();
  // The front window's handle, for a dialog's owner.
  HWND frontWindow() const;
  // The same window's XAML root, or null for none.
  winrt::Microsoft::UI::Xaml::XamlRoot frontRoot() const;

  void openWindow(SurfaceId surface, const WindowRequest &request, const WindowPlacement &placement, std::function<void()> opened) override;
  void closeWindow(SurfaceId surface) override;
  void focusWindow(SurfaceId surface) override;
  void setWindowTitle(SurfaceId surface, const std::string &title) override;
  void beginQuit() override;
  void replyToQuit(bool proceed) override;
  void after(double seconds, std::function<void()> task) override;

 private:
  struct Entry {
    winrt::Microsoft::UI::Xaml::Window window{nullptr};
    winrt::Microsoft::UI::Xaml::Controls::Canvas canvas{nullptr};
    bool started{false};
    bool closing{false};
    bool app{false};
  };
  void report(SurfaceId surface);
  void place(Entry &entry, const WindowRequest &request, const WindowPlacement *placement);
  void closed(SurfaceId surface);

  Hooks hooks_;
  std::map<SurfaceId, Entry> windows_;
  SurfaceId front_{0};
  bool quitting_{false};
};

double scaleOf(const winrt::Microsoft::UI::Xaml::UIElement &element);

} // namespace ngn::winui
