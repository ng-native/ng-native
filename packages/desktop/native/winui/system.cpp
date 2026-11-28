#include "system.h"

#include "dwrite-text.h"

#include "ngn/file-system.h"

#include <folly/json.h>

#include <windows.h>
#include <shellapi.h>
#include <shlobj.h>
#include <wincodec.h>
#include <winrt/Microsoft.UI.Xaml.Automation.Peers.h>
#include <winrt/Microsoft.UI.Xaml.Controls.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.UI.ViewManagement.h>
#include <winrt/base.h>

#include <filesystem>
#include <fstream>
#include <mutex>
#include <sstream>

namespace ngn::winui {

std::string systemColorScheme() {
  DWORD light = 1;
  DWORD size = sizeof light;
  RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize", L"AppsUseLightTheme",
               RRF_RT_REG_DWORD, nullptr, &light, &size);
  return light ? "light" : "dark";
}

std::string localAppData(const std::string &appId) {
  PWSTR wide = nullptr;
  std::string root;
  if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, KF_FLAG_CREATE, nullptr, &wide))) {
    root = narrow(wide);
  }
  CoTaskMemFree(wide);
  auto dir = std::filesystem::path(root) / appId;
  std::error_code ignored;
  std::filesystem::create_directories(dir, ignored);
  return pathText(dir);
}

namespace {

namespace xaml = winrt::Microsoft::UI::Xaml;

// A prompt in a ContentDialog over `root`: the request's text field or fields, its first button the
// primary one (Return), its cancel button the close one (Escape), and a third the secondary one.
// `done` gets the button's index (the request's), the text and the password. False when there is
// no window to show it in.
bool showPrompt(const xaml::XamlRoot &root, const AlertRequest &request, const std::function<void(int, std::string, std::string)> &done) {
  if (!root) {
    return false;
  }
  xaml::Controls::ContentDialog dialog;
  dialog.XamlRoot(root);
  dialog.Title(winrt::box_value(winrt::to_hstring(request.title)));
  xaml::Controls::StackPanel body;
  body.Spacing(12);
  if (!request.message.empty()) {
    xaml::Controls::TextBlock message;
    message.Text(winrt::to_hstring(request.message));
    message.TextWrapping(xaml::TextWrapping::Wrap);
    body.Children().Append(message);
  }
  xaml::Controls::TextBox text{nullptr};
  xaml::Controls::PasswordBox password{nullptr};
  if (request.input == AlertInput::PlainText || request.input == AlertInput::LoginPassword) {
    text = xaml::Controls::TextBox();
    text.Text(winrt::to_hstring(request.defaultValue));
    body.Children().Append(text);
  }
  if (request.input == AlertInput::SecureText || request.input == AlertInput::LoginPassword) {
    password = xaml::Controls::PasswordBox();
    if (request.input == AlertInput::SecureText) {
      password.Password(winrt::to_hstring(request.defaultValue));
    }
    body.Children().Append(password);
  }
  dialog.Content(body);
  // Which of the request's buttons each of the dialog's is: the first the primary, the cancel one
  // the close, and one more the secondary.
  int primary = -1, secondary = -1, close = request.cancelIndex;
  for (int i = 0; i < static_cast<int>(request.buttons.size()); ++i) {
    if (i == close) {
      continue;
    }
    if (primary < 0) {
      primary = i;
    } else if (secondary < 0) {
      secondary = i;
    }
  }
  if (primary >= 0) {
    dialog.PrimaryButtonText(winrt::to_hstring(request.buttons[primary].label));
    dialog.DefaultButton(request.buttons[primary].role == AlertButtonRole::Destructive ? xaml::Controls::ContentDialogButton::None
                                                                                      : xaml::Controls::ContentDialogButton::Primary);
  }
  if (secondary >= 0) {
    dialog.SecondaryButtonText(winrt::to_hstring(request.buttons[secondary].label));
  }
  if (close >= 0) {
    dialog.CloseButtonText(winrt::to_hstring(request.buttons[close].label));
  } else if (request.buttons.empty()) {
    dialog.CloseButtonText(L"OK");
    close = 0;
  }
  // Nothing typed goes to the app before the dialog closes: the first field takes the keys.
  dialog.Opened([text, password](auto &&, auto &&) {
    if (text) {
      text.Focus(xaml::FocusState::Programmatic);
    } else if (password) {
      password.Focus(xaml::FocusState::Programmatic);
    }
  });
  auto shown = dialog.ShowAsync();
  shown.Completed([done, primary, secondary, close, text, password](auto &&operation, auto &&) {
    auto result = operation.GetResults();
    int index = result == xaml::Controls::ContentDialogResult::Primary ? primary
        : result == xaml::Controls::ContentDialogResult::Secondary    ? secondary
                                                                      : close;
    if (done) {
      done(index, text ? winrt::to_string(text.Text()) : (password ? winrt::to_string(password.Password()) : ""),
           text && password ? winrt::to_string(password.Password()) : "");
    }
  });
  return true;
}

class WindowsSystem final : public System {
 public:
  WindowsSystem(std::string appId, SystemHooks hooks)
      : appId_(std::move(appId)), hooks_(std::move(hooks)), scheme_(systemColorScheme()) {
    // Windows' own scheme changing, which the app follows while it sets none of its own. The event
    // comes on a thread of the system's.
    settings_.ColorValuesChanged([this](auto &&, auto &&) {
      std::optional<std::string> changed;
      {
        std::lock_guard lock(mutex_);
        std::string now = systemColorScheme();
        if (now == scheme_) {
          return;
        }
        scheme_ = now;
        if (!override_) {
          changed = now;
        }
      }
      if (changed && hooks_.schemeChanged) {
        hooks_.schemeChanged(*changed);
      }
    });
  }

  DeviceFacts facts() override {
    DeviceFacts facts;
    facts.systemName = "Windows";
    facts.interfaceIdiom = "desktop";
    // The real version, which GetVersionEx hides from an app without a manifest naming it.
    using RtlGetVersion = LONG(WINAPI *)(OSVERSIONINFOW *);
    OSVERSIONINFOW version{sizeof version};
    if (auto get = reinterpret_cast<RtlGetVersion>(GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "RtlGetVersion"))) {
      get(&version);
    }
    facts.osVersion = std::to_string(version.dwMajorVersion) + "." + std::to_string(version.dwMinorVersion) + "." +
        std::to_string(version.dwBuildNumber);
    wchar_t locale[LOCALE_NAME_MAX_LENGTH] = L"en-US";
    GetUserDefaultLocaleName(locale, LOCALE_NAME_MAX_LENGTH);
    facts.locale = narrow(locale);
    DWORD reading = 0;
    facts.rightToLeft = GetLocaleInfoEx(locale, LOCALE_IREADINGLAYOUT | LOCALE_RETURN_NUMBER, reinterpret_cast<LPWSTR>(&reading),
                                        sizeof reading / sizeof(wchar_t)) &&
        reading == 1;
    return facts;
  }

  void openUrl(const std::string &url, std::function<void(bool)> done) override {
    auto result = reinterpret_cast<INT_PTR>(ShellExecuteW(nullptr, L"open", widen(url).c_str(), nullptr, nullptr, SW_SHOWNORMAL));
    if (done) {
      done(result > 32);
    }
  }

  bool canOpenUrl(const std::string &url) override {
    auto colon = url.find(':');
    if (colon == std::string::npos || colon == 0) {
      return false;
    }
    std::wstring scheme = widen(url.substr(0, colon));
    // A scheme some app has registered to open.
    HKEY key = nullptr;
    bool registered = RegOpenKeyExW(HKEY_CLASSES_ROOT, scheme.c_str(), 0, KEY_READ, &key) == ERROR_SUCCESS;
    if (key) {
      RegCloseKey(key);
    }
    return registered;
  }

  void openSettings(std::function<void(bool)> done) override {
    openUrl("ms-settings:appsfeatures", std::move(done));
  }

  std::string colorScheme() override {
    std::lock_guard lock(mutex_);
    return override_.value_or(scheme_);
  }

  void setColorScheme(std::optional<std::string> scheme, std::function<void(std::string)> applied) override {
    std::string now;
    {
      std::lock_guard lock(mutex_);
      override_ = scheme;
      now = override_.value_or(scheme_ = systemColorScheme());
    }
    if (hooks_.runOnUiThread && hooks_.applyScheme) {
      hooks_.runOnUiThread([apply = hooks_.applyScheme, scheme, applied = std::move(applied), now] {
        apply(scheme);
        if (applied) {
          applied(now);
        }
      });
    } else if (applied) {
      applied(now);
    }
  }

  void showAlert(const AlertRequest &request, std::function<void(int, std::string, std::string)> done) override {
    // A prompt takes text, which a task dialog has no field for: a XAML dialog in the window, with
    // up to three buttons.
    if (request.input != AlertInput::None && request.buttons.size() <= 3 && hooks_.runOnUiThread && hooks_.frontRoot) {
      hooks_.runOnUiThread([frontRoot = hooks_.frontRoot, request, done = std::move(done)] {
        if (!showPrompt(frontRoot(), request, done) && done) {
          done(request.cancelIndex, request.defaultValue, "");
        }
      });
      return;
    }
    // A task dialog: Windows' own alert, its buttons in Windows' order (the affirmative first).
    std::wstring title = widen(request.title);
    std::wstring message = widen(request.message);
    std::vector<std::wstring> labels;
    for (const auto &button : request.buttons) {
      labels.push_back(widen(button.label));
    }
    std::vector<TASKDIALOG_BUTTON> buttons;
    for (size_t i = 0; i < labels.size(); i++) {
      buttons.push_back({static_cast<int>(1000 + i), labels[i].c_str()});
    }
    TASKDIALOGCONFIG config{sizeof config};
    config.hwndParent = GetActiveWindow();
    config.dwFlags = TDF_POSITION_RELATIVE_TO_WINDOW | (request.cancelIndex >= 0 ? TDF_ALLOW_DIALOG_CANCELLATION : 0);
    config.pszWindowTitle = title.c_str();
    config.pszMainInstruction = title.c_str();
    config.pszContent = message.empty() ? nullptr : message.c_str();
    config.cButtons = static_cast<UINT>(buttons.size());
    config.pButtons = buttons.empty() ? nullptr : buttons.data();
    config.dwCommonButtons = buttons.empty() ? TDCBF_OK_BUTTON : 0;
    int pressed = 0;
    TaskDialogIndirect(&config, &pressed, nullptr, nullptr);
    int index = pressed >= 1000 ? pressed - 1000 : (pressed == IDCANCEL ? request.cancelIndex : 0);
    if (done) {
      done(index, request.defaultValue, "");
    }
  }

  std::optional<std::string> clipboardText() override {
    if (!OpenClipboard(nullptr)) {
      return std::nullopt;
    }
    std::optional<std::string> text;
    if (HANDLE data = GetClipboardData(CF_UNICODETEXT)) {
      if (auto *wide = static_cast<const wchar_t *>(GlobalLock(data))) {
        text = narrow(wide);
        GlobalUnlock(data);
      }
    }
    CloseClipboard();
    return text;
  }

  void setClipboardText(const std::string &text) override {
    std::wstring wide = widen(text);
    if (!OpenClipboard(nullptr)) {
      return;
    }
    EmptyClipboard();
    size_t bytes = (wide.size() + 1) * sizeof(wchar_t);
    if (HGLOBAL memory = GlobalAlloc(GMEM_MOVEABLE, bytes)) {
      std::memcpy(GlobalLock(memory), wide.c_str(), bytes);
      GlobalUnlock(memory);
      if (!SetClipboardData(CF_UNICODETEXT, memory)) {
        GlobalFree(memory);
      }
    }
    CloseClipboard();
  }

  int64_t clipboardChangeCount() override {
    return GetClipboardSequenceNumber();
  }

  std::optional<folly::dynamic> preference(const std::string &key) override {
    std::lock_guard lock(mutex_);
    auto &all = preferences();
    if (!all.isObject() || !all.count(key)) {
      return std::nullopt;
    }
    return all[key];
  }

  void setPreference(const std::string &key, std::optional<folly::dynamic> value) override {
    std::lock_guard lock(mutex_);
    auto &all = preferences();
    if (value) {
      all[key] = *value;
    } else {
      all.erase(key);
    }
    replaceFile(appDataDirectory() + "/preferences.json", folly::toJson(all));
  }

  std::optional<std::pair<double, double>> imageSize(const std::string &bytes) override {
    winrt::com_ptr<IWICImagingFactory> factory;
    if (FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(factory.put())))) {
      return std::nullopt;
    }
    winrt::com_ptr<IWICStream> stream;
    factory->CreateStream(stream.put());
    if (!stream || FAILED(stream->InitializeFromMemory(reinterpret_cast<BYTE *>(const_cast<char *>(bytes.data())), static_cast<DWORD>(bytes.size())))) {
      return std::nullopt;
    }
    winrt::com_ptr<IWICBitmapDecoder> decoder;
    if (FAILED(factory->CreateDecoderFromStream(stream.get(), nullptr, WICDecodeMetadataCacheOnDemand, decoder.put()))) {
      return std::nullopt;
    }
    winrt::com_ptr<IWICBitmapFrameDecode> frame;
    UINT width = 0, height = 0;
    if (FAILED(decoder->GetFrame(0, frame.put())) || FAILED(frame->GetSize(&width, &height))) {
      return std::nullopt;
    }
    return std::pair<double, double>{width, height};
  }

  void announce(const Announcement &announcement) override {
    // UI Automation's notification event, raised on the front window's content, which Narrator
    // reads: a high priority one interrupts what it is saying.
    if (!hooks_.runOnUiThread || !hooks_.frontRoot) {
      return;
    }
    hooks_.runOnUiThread([frontRoot = hooks_.frontRoot, announcement] {
      using namespace winrt::Microsoft::UI::Xaml::Automation::Peers;
      auto root = frontRoot();
      auto content = root ? root.Content().try_as<winrt::Microsoft::UI::Xaml::FrameworkElement>() : nullptr;
      auto peer = content ? FrameworkElementAutomationPeer::CreatePeerForElement(content) : nullptr;
      if (!peer) {
        return;
      }
      auto processing = announcement.priority == AnnouncementPriority::High ? AutomationNotificationProcessing::ImportantMostRecent
                                                                             : AutomationNotificationProcessing::All;
      peer.RaiseNotificationEvent(AutomationNotificationKind::Other, processing, winrt::to_hstring(announcement.text), L"ngn-announce");
    });
  }

  std::string appDataDirectory() override {
    return localAppData(appId_);
  }

 private:
  // Under mutex_.
  folly::dynamic &preferences() {
    if (!preferences_) {
      preferences_ = folly::dynamic::object();
      std::ifstream in(std::filesystem::path(appDataDirectory()) / "preferences.json", std::ios::binary);
      std::stringstream text;
      text << in.rdbuf();
      try {
        auto parsed = folly::parseJson(text.str());
        if (parsed.isObject()) {
          preferences_ = std::move(parsed);
        }
      } catch (const std::exception &) {
        // A missing or unreadable file is no preferences.
      }
    }
    return *preferences_;
  }

  std::string appId_;
  SystemHooks hooks_;
  winrt::Windows::UI::ViewManagement::UISettings settings_;
  std::mutex mutex_;
  std::string scheme_;
  std::optional<std::string> override_;
  std::optional<folly::dynamic> preferences_;
};

} // namespace

std::shared_ptr<System> makeSystem(const std::string &appId, SystemHooks hooks) {
  return std::make_shared<WindowsSystem>(appId, std::move(hooks));
}

} // namespace ngn::winui
