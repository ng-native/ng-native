// The app's menu bar on WinUI 3, the core's MenuBackend (app-menus.h): a XAML MenuBar across the top
// of each window, rebuilt from the core's items whenever they change, each item's shortcut its
// keyboard accelerator. Choosing an item calls `chosen`, which runs the OS's commands itself and
// hands the rest to the MenuHost, as the GTK host's runMenuItem does.
#pragma once

#include "ngn/app-menus.h"
#include "ngn/default-menu.h"

#include <windows.h>
#undef GetCurrentTime
#include <winrt/Microsoft.UI.Xaml.Controls.h>

#include <functional>
#include <map>
#include <mutex>

namespace ngn::winui {

// A menu of `items` over `target`: at `at`, in the target's points, or under it when there is no
// point (a press's menu). `chosen` is called with the item picked.
void showMenu(
    const winrt::Microsoft::UI::Xaml::UIElement &target,
    std::optional<std::pair<double, double>> at,
    const std::vector<MenuItem> &items,
    std::function<void(const MenuItem &)> chosen);

class WinuiMenus final : public MenuBackend {
 public:
  WinuiMenus(std::function<void(std::function<void()>)> runOnUiThread, std::function<void(const MenuItem &, SurfaceId)> chosen);

  // A window's bar, kept up to date with the app's items until the window goes.
  winrt::Microsoft::UI::Xaml::Controls::MenuBar barFor(SurfaceId surface);
  void forget(SurfaceId surface);

  void setMenuBar(std::vector<MenuItem> bar) override;

 private:
  void fill(SurfaceId surface, winrt::Microsoft::UI::Xaml::Controls::MenuBar bar);

  std::function<void(std::function<void()>)> runOnUiThread_;
  std::function<void(const MenuItem &, SurfaceId)> chosen_;
  std::mutex mutex_;
  std::vector<MenuItem> items_;
  std::map<SurfaceId, winrt::Microsoft::UI::Xaml::Controls::MenuBar> bars_;
};

} // namespace ngn::winui
