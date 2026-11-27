#include "system.h"

#include "dwrite-text.h"

#include "ngn/file-system.h"

#include <folly/json.h>

#include <windows.h>
#include <shellapi.h>
#include <shlobj.h>
#include <wincodec.h>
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

class WindowsSystem final : public System {
 public:
  WindowsSystem(std::string appId, std::function<void(std::function<void()>)> runOnUiThread)
      : appId_(std::move(appId)), runOnUiThread_(std::move(runOnUiThread)), scheme_(systemColorScheme()) {}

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
    if (applied) {
      applied(now);
    }
  }

  void showAlert(const AlertRequest &request, std::function<void(int, std::string, std::string)> done) override {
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

  void announce(const Announcement &) override {
    // UI Automation's notification event, raised on the window's root peer: to come with the
    // accessibility work.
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
  std::function<void(std::function<void()>)> runOnUiThread_;
  std::mutex mutex_;
  std::string scheme_;
  std::optional<std::string> override_;
  std::optional<folly::dynamic> preferences_;
};

} // namespace

std::shared_ptr<System> makeSystem(
    const std::string &appId,
    std::function<void(std::function<void()>)> runOnUiThread,
    std::function<void(const std::string &)>) {
  return std::make_shared<WindowsSystem>(appId, std::move(runOnUiThread));
}

} // namespace ngn::winui
