// The app's badge on Windows: a count drawn over the taskbar buttons of the app's windows, as
// Windows draws no badge for an app without a package.
#pragma once

namespace ngn::winui {

// Draws `count` over the app's windows' taskbar buttons, or clears it for 0. On the UI thread.
void showTaskbarBadge(int count);

} // namespace ngn::winui
