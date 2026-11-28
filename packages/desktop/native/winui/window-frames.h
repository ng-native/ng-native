// The frames Windows draws around the app's windows: which they are, and their scheme.
#pragma once

#include <windows.h>

#include <vector>

namespace ngn::winui {

// The app's top-level XAML windows on this thread, the UI thread.
std::vector<HWND> appWindowHandles();

// Draws the title bars and borders of the app's windows dark or light. On the UI thread.
void setFramesDark(bool dark);

} // namespace ngn::winui
