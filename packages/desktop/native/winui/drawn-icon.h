// An icon drawn with Direct2D, for the shell: a tray icon, or the taskbar button's badge.
#pragma once

#include <windows.h>

#include <d2d1_1.h>

#include <functional>

namespace ngn::winui {

// An icon `size` pixels square, cleared to transparent and drawn by `draw`; null on failure.
HICON drawnIcon(int size, const std::function<void(ID2D1DeviceContext *)> &draw);

} // namespace ngn::winui
