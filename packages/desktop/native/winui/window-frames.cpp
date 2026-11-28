#include "window-frames.h"

#include <dwmapi.h>

#include <string_view>

namespace ngn::winui {

std::vector<HWND> appWindowHandles() {
  std::vector<HWND> found;
  EnumThreadWindows(
      GetCurrentThreadId(),
      [](HWND window, LPARAM param) -> BOOL {
        wchar_t name[64];
        if (GetWindow(window, GW_OWNER) == nullptr && GetClassNameW(window, name, 64) > 0 &&
            std::wstring_view(name) == L"WinUIDesktopWin32WindowClass") {
          reinterpret_cast<std::vector<HWND> *>(param)->push_back(window);
        }
        return TRUE;
      },
      reinterpret_cast<LPARAM>(&found));
  return found;
}

void setFramesDark(bool dark) {
  // DWMWA_USE_IMMERSIVE_DARK_MODE: 20 from Windows 10 20H1, 19 before it.
  BOOL value = dark ? TRUE : FALSE;
  for (HWND window : appWindowHandles()) {
    if (FAILED(DwmSetWindowAttribute(window, 20, &value, sizeof value))) {
      DwmSetWindowAttribute(window, 19, &value, sizeof value);
    }
    // The frame takes the attribute as it is drawn again, not before.
    SetWindowPos(window, nullptr, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
  }
}

} // namespace ngn::winui
