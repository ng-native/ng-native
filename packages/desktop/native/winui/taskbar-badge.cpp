#include "taskbar-badge.h"

#include "drawn-icon.h"

#include <dwrite.h>
#include <shobjidl.h>
#include <winrt/base.h>

#include <string>
#include <vector>

namespace ngn::winui {

namespace {

// The process's top-level windows with a taskbar button: the XAML windows it made.
std::vector<HWND> appWindows() {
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

// `text` in white on a red disc, `size` pixels square.
HICON badgeIcon(const std::wstring &text, int size) {
  winrt::com_ptr<IDWriteFactory> write;
  if (FAILED(DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED, __uuidof(IDWriteFactory), reinterpret_cast<IUnknown **>(write.put())))) {
    return nullptr;
  }
  winrt::com_ptr<IDWriteTextFormat> format;
  float points = text.size() > 2 ? size * 0.45f : size * 0.62f;
  if (FAILED(write->CreateTextFormat(L"Segoe UI", nullptr, DWRITE_FONT_WEIGHT_BOLD, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_STRETCH_NORMAL,
                                     points, L"", format.put()))) {
    return nullptr;
  }
  format->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER);
  format->SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER);
  return drawnIcon(size, [&](ID2D1DeviceContext *context) {
    float half = size / 2.0f;
    winrt::com_ptr<ID2D1SolidColorBrush> red;
    winrt::com_ptr<ID2D1SolidColorBrush> white;
    context->CreateSolidColorBrush(D2D1::ColorF(0xc42b1c), red.put());
    context->CreateSolidColorBrush(D2D1::ColorF(D2D1::ColorF::White), white.put());
    context->FillEllipse(D2D1::Ellipse(D2D1::Point2F(half, half), half, half), red.get());
    context->DrawText(text.c_str(), static_cast<UINT32>(text.size()), format.get(), D2D1::RectF(0, 0, static_cast<float>(size), static_cast<float>(size)),
                      white.get());
  });
}

} // namespace

void showTaskbarBadge(int count) {
  winrt::com_ptr<ITaskbarList3> taskbar;
  if (FAILED(CoCreateInstance(CLSID_TaskbarList, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(taskbar.put()))) || FAILED(taskbar->HrInit())) {
    return;
  }
  HICON icon = nullptr;
  std::wstring label;
  if (count > 0) {
    std::wstring text = count > 99 ? L"99+" : std::to_wstring(count);
    icon = badgeIcon(text, GetSystemMetrics(SM_CXSMICON));
    label = std::to_wstring(count);
  }
  for (HWND window : appWindows()) {
    taskbar->SetOverlayIcon(window, icon, label.c_str());
  }
  if (icon) {
    DestroyIcon(icon);
  }
}

} // namespace ngn::winui
