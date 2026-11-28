// The core's System on Windows: ShellExecute for urls, the personalization setting for the colour
// scheme, the clipboard through Win32, preferences in a JSON file in the app's data folder, image
// sizes through WIC and the data folder under %LOCALAPPDATA%.
#pragma once

#include "ngn/system.h"

#undef GetCurrentTime
#include <winrt/Microsoft.UI.Xaml.h>

#include <functional>
#include <memory>
#include <optional>
#include <string>

namespace ngn::winui {

struct SystemHooks {
  // Runs a task on the XAML thread, where a prompt's dialog and the theme change.
  std::function<void(std::function<void()>)> runOnUiThread;
  // The scheme the app is drawn in changed: the system's, while the app sets none.
  std::function<void(const std::string &scheme)> schemeChanged;
  // Draws every window in "light" or "dark", or as the system does for nothing. On the XAML thread.
  std::function<void(const std::optional<std::string> &scheme)> applyScheme;
  // The front window's XAML root, which a prompt shows in and an announcement is raised from; null
  // for none. On the XAML thread.
  std::function<winrt::Microsoft::UI::Xaml::XamlRoot()> frontRoot;
};

std::shared_ptr<System> makeSystem(const std::string &appId, SystemHooks hooks);

// Windows' own scheme: "dark" when apps are set to the dark mode in Settings.
std::string systemColorScheme();

// %LOCALAPPDATA%\<appId>, with `/` between its parts as the core keeps paths.
std::string localAppData(const std::string &appId);

} // namespace ngn::winui
