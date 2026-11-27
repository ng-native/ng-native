// The core's System on Windows: ShellExecute for urls, the personalization setting for the colour
// scheme, the clipboard through Win32, preferences in a JSON file in the app's data folder, image
// sizes through WIC and the data folder under %LOCALAPPDATA%.
#pragma once

#include "ngn/system.h"

#include <functional>
#include <memory>
#include <string>

namespace ngn::winui {

// `runOnUiThread` runs alerts on the XAML thread, where their dialog shows over `root`'s window.
std::shared_ptr<System> makeSystem(
    const std::string &appId,
    std::function<void(std::function<void()>)> runOnUiThread,
    std::function<void(const std::string &scheme)> schemeChanged);

// Windows' own scheme: "dark" when apps are set to the dark mode in Settings.
std::string systemColorScheme();

// %LOCALAPPDATA%\<appId>, with `/` between its parts as the core keeps paths.
std::string localAppData(const std::string &appId);

} // namespace ngn::winui
