#include "tray-icons.h"

#include "d2d-canvas.h"

#include "ngn/svg-markup.h"
#include "ngn/svg.h"

#include <d2d1_1.h>
#include <shellapi.h>
#include <wincodec.h>
#include <windowsx.h>
#include <winrt/base.h>

#include <algorithm>
#include <cstring>
#include <map>
#include <vector>

namespace ngn::winui {

namespace {

constexpr UINT kCallback = WM_APP + 41;

std::wstring widen(const std::string &text) {
  if (text.empty()) {
    return {};
  }
  int length = MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0);
  std::wstring wide(static_cast<size_t>(length), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), wide.data(), length);
  return wide;
}

// Whether the taskbar is light, which an icon is drawn dark against.
bool taskbarIsLight() {
  DWORD light = 0;
  DWORD size = sizeof light;
  RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize", L"SystemUsesLightTheme",
               RRF_RT_REG_DWORD, nullptr, &light, &size);
  return light != 0;
}

// `markup` drawn `size` pixels square in `argb`, as an icon; null when it is not an SVG.
HICON svgIcon(const std::string &markup, int size, uint32_t argb) {
  auto document = parseSvgMarkup(markup);
  if (!document || size <= 0) {
    return nullptr;
  }
  winrt::com_ptr<IWICImagingFactory> wic;
  winrt::com_ptr<IWICBitmap> bitmap;
  winrt::com_ptr<ID2D1Factory1> factory;
  winrt::com_ptr<ID2D1RenderTarget> target;
  if (FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(wic.put()))) ||
      FAILED(wic->CreateBitmap(size, size, GUID_WICPixelFormat32bppPBGRA, WICBitmapCacheOnLoad, bitmap.put())) ||
      FAILED(D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, __uuidof(ID2D1Factory1), nullptr, factory.put_void())) ||
      FAILED(factory->CreateWicBitmapRenderTarget(
          bitmap.get(),
          D2D1::RenderTargetProperties(D2D1_RENDER_TARGET_TYPE_SOFTWARE, D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_PREMULTIPLIED)),
          target.put()))) {
    return nullptr;
  }
  auto context = target.try_as<ID2D1DeviceContext>();
  if (!context) {
    return nullptr;
  }
  context->BeginDraw();
  context->Clear(D2D1::ColorF(0, 0, 0, 0));
  {
    D2DCanvas canvas(context.get());
    drawSvg(svgPaintedIn(*document, argb), size, size, canvas);
  }
  if (FAILED(context->EndDraw())) {
    return nullptr;
  }
  std::vector<uint8_t> pixels(static_cast<size_t>(size) * size * 4);
  WICRect all{0, 0, size, size};
  if (FAILED(bitmap->CopyPixels(&all, size * 4, static_cast<UINT>(pixels.size()), pixels.data()))) {
    return nullptr;
  }
  // An icon's colour is straight, not premultiplied by its alpha.
  for (size_t i = 0; i < pixels.size(); i += 4) {
    if (uint8_t alpha = pixels[i + 3]; alpha != 0 && alpha != 255) {
      for (size_t c = 0; c < 3; ++c) {
        pixels[i + c] = static_cast<uint8_t>(std::min(255, pixels[i + c] * 255 / alpha));
      }
    }
  }
  BITMAPV5HEADER header{};
  header.bV5Size = sizeof header;
  header.bV5Width = size;
  header.bV5Height = -size;
  header.bV5Planes = 1;
  header.bV5BitCount = 32;
  header.bV5Compression = BI_BITFIELDS;
  header.bV5RedMask = 0x00ff0000;
  header.bV5GreenMask = 0x0000ff00;
  header.bV5BlueMask = 0x000000ff;
  header.bV5AlphaMask = 0xff000000;
  void *bits = nullptr;
  HDC screen = GetDC(nullptr);
  HBITMAP color = CreateDIBSection(screen, reinterpret_cast<BITMAPINFO *>(&header), DIB_RGB_COLORS, &bits, nullptr, 0);
  ReleaseDC(nullptr, screen);
  if (!color) {
    return nullptr;
  }
  std::memcpy(bits, pixels.data(), pixels.size());
  HBITMAP mask = CreateBitmap(size, size, 1, 1, nullptr);
  ICONINFO info{TRUE, 0, 0, mask, color};
  HICON icon = CreateIconIndirect(&info);
  DeleteObject(mask);
  DeleteObject(color);
  return icon;
}

// The app's own icon: app.ico beside the executable, as a package has it, else the executable's.
HICON appIcon(int size) {
  wchar_t path[MAX_PATH];
  DWORD length = GetModuleFileNameW(nullptr, path, MAX_PATH);
  std::wstring exe(path, length);
  std::wstring ico = exe.substr(0, exe.find_last_of(L'\\') + 1) + L"app.ico";
  if (auto icon = static_cast<HICON>(LoadImageW(nullptr, ico.c_str(), IMAGE_ICON, size, size, LR_LOADFROMFILE))) {
    return icon;
  }
  HICON smallIcon = nullptr;
  if (ExtractIconExW(exe.c_str(), 0, nullptr, &smallIcon, 1) > 0 && smallIcon) {
    return smallIcon;
  }
  return CopyIcon(LoadIconW(nullptr, MAKEINTRESOURCEW(32512)));
}

class Tray final : public NotifyIconTray, public std::enable_shared_from_this<Tray> {
 public:
  explicit Tray(TrayEvents events) : events_(std::move(events)) {}

  ~Tray() override {
    removeIcons();
    if (window_) {
      DestroyWindow(window_);
    }
  }

  void setIcons(std::vector<TrayIcon> icons) override {
    std::weak_ptr<Tray> weak = shared_from_this();
    events_.runOnUiThread([weak, icons = std::move(icons)]() mutable {
      if (auto self = weak.lock()) {
        self->apply(std::move(icons));
      }
    });
  }

  void removeAll() override {
    removeIcons();
  }

 private:
  struct Shown {
    TrayIcon icon;
    UINT uid{0};
    HICON hicon{nullptr};
  };

  void apply(std::vector<TrayIcon> icons) {
    if (!makeWindow()) {
      return;
    }
    std::map<std::string, Shown> before;
    for (auto &shown : shown_) {
      before.emplace(shown.icon.id, std::move(shown));
    }
    shown_.clear();
    for (auto &icon : icons) {
      Shown shown;
      bool known = false;
      if (auto it = before.find(icon.id); it != before.end()) {
        shown = std::move(it->second);
        before.erase(it);
        known = true;
      } else {
        shown.uid = ++lastUid_;
      }
      bool redraw = !known || shown.icon.svgIcon != icon.svgIcon;
      shown.icon = std::move(icon);
      if (redraw) {
        if (shown.hicon) {
          DestroyIcon(shown.hicon);
        }
        shown.hicon = drawIcon(shown.icon);
      }
      notify(known ? NIM_MODIFY : NIM_ADD, shown);
      shown_.push_back(std::move(shown));
    }
    for (auto &[id, gone] : before) {
      notify(NIM_DELETE, gone);
      if (gone.hicon) {
        DestroyIcon(gone.hicon);
      }
    }
  }

  HICON drawIcon(const TrayIcon &icon) {
    int size = GetSystemMetricsForDpi(SM_CXSMICON, GetDpiForWindow(window_));
    if (!icon.svgIcon.empty()) {
      if (HICON drawn = svgIcon(icon.svgIcon, size, taskbarIsLight() ? 0xff000000 : 0xffffffff)) {
        return drawn;
      }
    }
    return appIcon(size);
  }

  void notify(DWORD message, const Shown &shown) {
    NOTIFYICONDATAW data{sizeof data};
    data.hWnd = window_;
    data.uID = shown.uid;
    data.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP;
    data.uCallbackMessage = kCallback;
    data.hIcon = shown.hicon;
    std::wstring tip = widen(shown.icon.tooltip.empty() ? shown.icon.title : shown.icon.tooltip);
    wcsncpy_s(data.szTip, tip.c_str(), _TRUNCATE);
    Shell_NotifyIconW(message, &data);
    if (message == NIM_ADD) {
      // Version 4: the callback names the icon in HIWORD and the event in LOWORD.
      data.uVersion = NOTIFYICON_VERSION_4;
      Shell_NotifyIconW(NIM_SETVERSION, &data);
    }
  }

  void removeIcons() {
    for (auto &shown : shown_) {
      notify(NIM_DELETE, shown);
      if (shown.hicon) {
        DestroyIcon(shown.hicon);
      }
    }
    shown_.clear();
  }

  bool makeWindow() {
    if (window_) {
      return true;
    }
    static const wchar_t *kClass = L"NgnTrayIcons";
    WNDCLASSW type{};
    type.lpfnWndProc = &Tray::procedure;
    type.hInstance = GetModuleHandleW(nullptr);
    type.lpszClassName = kClass;
    RegisterClassW(&type);
    // A hidden top-level window, not a message-only one, which Explorer's TaskbarCreated reaches.
    window_ = CreateWindowExW(0, kClass, L"", WS_POPUP, 0, 0, 0, 0, nullptr, nullptr, type.hInstance, nullptr);
    if (!window_) {
      return false;
    }
    SetWindowLongPtrW(window_, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(this));
    taskbarCreated_ = RegisterWindowMessageW(L"TaskbarCreated");
    return true;
  }

  static LRESULT CALLBACK procedure(HWND window, UINT message, WPARAM wParam, LPARAM lParam) {
    auto *self = reinterpret_cast<Tray *>(GetWindowLongPtrW(window, GWLP_USERDATA));
    if (self && message == kCallback) {
      self->clicked(HIWORD(lParam), LOWORD(lParam), GET_X_LPARAM(wParam), GET_Y_LPARAM(wParam));
      return 0;
    }
    if (self && self->taskbarCreated_ && message == self->taskbarCreated_) {
      // Explorer restarted: the notification area is new and empty.
      for (auto &shown : self->shown_) {
        self->notify(NIM_ADD, shown);
      }
      return 0;
    }
    return DefWindowProcW(window, message, wParam, lParam);
  }

  void clicked(UINT uid, UINT event, int x, int y) {
    auto it = std::find_if(shown_.begin(), shown_.end(), [uid](const Shown &shown) { return shown.uid == uid; });
    if (it == shown_.end()) {
      return;
    }
    // Version 4's own events: a click or Enter selects, and a right-click or Shift+F10 asks for the
    // menu. The mouse's button messages come as well, and would open it twice.
    bool primary = event == NIN_SELECT || event == NIN_KEYSELECT;
    bool secondary = event == WM_CONTEXTMENU;
    if (!primary && !secondary) {
      return;
    }
    std::string id = it->icon.id;
    if (it->icon.menu) {
      // A copy: the menu's loop runs the UI thread's tasks, and a setIcons among them replaces the
      // icons this one's items are in.
      std::vector<MenuItem> items = *it->icon.menu;
      showMenu(id, items, x, y);
    } else if (primary && events_.press) {
      events_.press(id);
    }
  }

  // `items` into `menu`, each chosen item's place in `chosen` its command id.
  void addItems(HMENU menu, const std::vector<MenuItem> &items, std::vector<const MenuItem *> &chosen) {
    for (const auto &item : items) {
      if (item.separator) {
        AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
      } else if (item.inlineItems) {
        AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
        addItems(menu, item.items, chosen);
        AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
      } else if (!item.items.empty()) {
        HMENU sub = CreatePopupMenu();
        addItems(sub, item.items, chosen);
        AppendMenuW(menu, MF_POPUP | (item.disabled ? MF_GRAYED : 0), reinterpret_cast<UINT_PTR>(sub), widen(item.title).c_str());
      } else {
        chosen.push_back(&item);
        UINT flags = MF_STRING | (item.disabled ? MF_GRAYED : 0) | (item.checked ? MF_CHECKED : 0);
        AppendMenuW(menu, flags, chosen.size(), widen(item.title).c_str());
      }
    }
  }

  void showMenu(const std::string &icon, const std::vector<MenuItem> &items, int x, int y) {
    HMENU menu = CreatePopupMenu();
    std::vector<const MenuItem *> chosen;
    addItems(menu, items, chosen);
    // The menu closes on a click elsewhere only when its window is in front.
    SetForegroundWindow(window_);
    UINT align = GetSystemMetrics(SM_MENUDROPALIGNMENT) ? TPM_RIGHTALIGN : TPM_LEFTALIGN;
    UINT picked = TrackPopupMenuEx(menu, align | TPM_BOTTOMALIGN | TPM_RIGHTBUTTON | TPM_RETURNCMD | TPM_NONOTIFY, x, y, window_, nullptr);
    PostMessageW(window_, WM_NULL, 0, 0);
    // Copied before the menu goes: the items are the icon's, which a later setIcons replaces.
    MenuItem item;
    if (picked >= 1 && picked <= chosen.size()) {
      item = *chosen[picked - 1];
    }
    DestroyMenu(menu);
    if (picked == 0) {
      return;
    }
    // The app's own item, or one the OS runs (a `menuRole` such as quit).
    if (item.command != MenuCommand::AppItem && item.command != MenuCommand::None) {
      if (events_.command) {
        events_.command(item.command);
      }
    } else if (events_.menuSelect) {
      events_.menuSelect(icon, item.id);
    }
  }

  TrayEvents events_;
  HWND window_{nullptr};
  UINT taskbarCreated_{0};
  UINT lastUid_{0};
  std::vector<Shown> shown_;
};

} // namespace

std::shared_ptr<NotifyIconTray> makeNotifyIconTray(TrayEvents events) {
  return std::make_shared<Tray>(std::move(events));
}

} // namespace ngn::winui
