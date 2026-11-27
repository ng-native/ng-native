#include "services.h"

#include "dwrite-text.h"

#include <shellapi.h>
#include <shlobj.h>
#include <shobjidl.h>

#include <algorithm>
#include <cwctype>
#include <set>
#include <sstream>
#include <thread>

namespace ngn::winui {

namespace {

using Done = std::function<void(bool)>;

// The extensions whose opening runs code beyond PATHEXT's: script hosts and shells, installers and
// app packages, ClickOnce and settings shortcuts, control panel items and consoles, HTML apps,
// screen savers, registry files, Java archives and Python scripts.
const std::set<std::wstring> kRunsCode{
    L".exe", L".com", L".bat", L".cmd", L".ps1", L".psm1", L".psd1", L".ps1xml", L".psc1", L".vbs", L".vbe", L".vb",
    L".js", L".jse", L".wsf", L".wsh", L".ws", L".wsc", L".sct", L".msi", L".msp", L".mst", L".msix", L".msixbundle",
    L".appx", L".appxbundle", L".appinstaller", L".application", L".appref-ms", L".settingcontent-ms", L".scr", L".pif",
    L".cpl", L".msc", L".hta", L".jar", L".reg", L".inf", L".scf", L".shb", L".shs", L".chm", L".diagcab", L".gadget",
    L".xbap", L".py", L".pyw", L".pyz", L".lnk", L".url"};

std::wstring lower(std::wstring text) {
  std::transform(text.begin(), text.end(), text.begin(), [](wchar_t c) { return static_cast<wchar_t>(std::towlower(c)); });
  return text;
}

std::wstring extensionOf(const std::wstring &path) {
  auto slash = path.find_last_of(L"\\/");
  auto dot = path.rfind(L'.');
  if (dot == std::wstring::npos || (slash != std::wstring::npos && dot < slash)) {
    return L"";
  }
  return lower(path.substr(dot));
}

// PATHEXT's extensions, lowercase, or Windows' own list where it is not set.
std::set<std::wstring> programExtensions() {
  std::wstring list(L".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC");
  if (DWORD size = GetEnvironmentVariableW(L"PATHEXT", nullptr, 0); size > 0) {
    std::wstring value(size, L'\0');
    value.resize(GetEnvironmentVariableW(L"PATHEXT", value.data(), size));
    list = value;
  }
  std::set<std::wstring> out;
  std::wstringstream parts(list);
  for (std::wstring part; std::getline(parts, part, L';');) {
    if (!part.empty()) {
      out.insert(lower(part));
    }
  }
  return out;
}

// COM for this thread, as the shell's calls need it: single-threaded, unless the thread already
// joined another apartment, which serves as well.
class ComApartment {
 public:
  ComApartment() : initialized_(SUCCEEDED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE))) {}
  ~ComApartment() {
    if (initialized_) {
      CoUninitialize();
    }
  }
  ComApartment(const ComApartment &) = delete;
  ComApartment &operator=(const ComApartment &) = delete;

 private:
  bool initialized_;
};

// The path a shortcut points at; empty where it points at no file (a shell folder, a broken link).
std::wstring shortcutTarget(const std::wstring &path) {
  ComApartment com;
  winrt::com_ptr<IShellLinkW> link;
  if (FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(link.put())))) {
    return L"";
  }
  auto file = link.try_as<IPersistFile>();
  if (!file || FAILED(file->Load(path.c_str(), STGM_READ))) {
    return L"";
  }
  wchar_t target[MAX_PATH * 4] = L"";
  if (FAILED(link->GetPath(target, static_cast<int>(std::size(target)), nullptr, SLGP_RAWPATH))) {
    return L"";
  }
  wchar_t expanded[MAX_PATH * 4] = L"";
  if (ExpandEnvironmentStringsW(target, expanded, static_cast<DWORD>(std::size(expanded))) == 0) {
    return target;
  }
  return expanded;
}

// Whether opening a location file (a shortcut or an internet shortcut) runs code: what it points
// at does, or it points at something that cannot be told. Shortcuts to shortcuts are followed a
// few deep.
bool locationRunsCode(const std::wstring &path, const std::wstring &extension, int depth) {
  if (depth > 4) {
    return true;
  }
  if (extension == L".url") {
    wchar_t url[4096] = L"";
    GetPrivateProfileStringW(L"InternetShortcut", L"URL", L"", url, static_cast<DWORD>(std::size(url)), path.c_str());
    // Only a url Shell would hand on by itself is safe to open: a file: url names a file of any kind.
    return !externalUrlAllowed(narrow(url));
  }
  auto target = shortcutTarget(path);
  if (target.empty()) {
    return true;
  }
  DWORD attributes = GetFileAttributesW(target.c_str());
  if (attributes != INVALID_FILE_ATTRIBUTES && (attributes & FILE_ATTRIBUTE_DIRECTORY)) {
    return false;
  }
  auto targetExtension = extensionOf(target);
  if (targetExtension == L".lnk" || targetExtension == L".url") {
    return locationRunsCode(target, targetExtension, depth + 1);
  }
  return kRunsCode.count(targetExtension) > 0 || programExtensions().count(targetExtension) > 0;
}

// Runs `work` on a thread of its own, in a single-threaded apartment, and reports its answer.
void onShellThread(std::function<bool()> work, Done done) {
  std::thread([work = std::move(work), done = std::move(done)] {
    bool opened = false;
    {
      ComApartment com;
      opened = work();
    }
    if (done) {
      done(opened);
    }
  }).detach();
}

bool shellExecute(const std::wstring &target) {
  SHELLEXECUTEINFOW info{sizeof info};
  info.fMask = SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
  info.lpFile = target.c_str();
  info.nShow = SW_SHOWNORMAL;
  return ShellExecuteExW(&info);
}

class WindowsShellOpener final : public ShellOpener {
 public:
  PathFacts facts(const std::string &path) override {
    PathFacts facts;
    auto wide = windowsPath(path);
    DWORD attributes = GetFileAttributesW(wide.c_str());
    facts.exists = attributes != INVALID_FILE_ATTRIBUTES;
    if (!facts.exists || (attributes & FILE_ATTRIBUTE_DIRECTORY)) {
      return facts;
    }
    auto code = codeExtensionOf(path);
    facts.executable = code.executable;
    facts.runsCode = code.runsCode;
    auto extension = extensionOf(wide);
    if (extension == L".lnk" || extension == L".url") {
      facts.runsCode = locationRunsCode(wide, extension, 0);
    }
    return facts;
  }

  void openUrl(const std::string &url, Done done) override {
    onShellThread([url = widen(url)] { return shellExecute(url); }, std::move(done));
  }

  void openPath(const std::string &path, Done done) override {
    onShellThread([path = windowsPath(path)] { return GetFileAttributesW(path.c_str()) != INVALID_FILE_ATTRIBUTES && shellExecute(path); },
                  std::move(done));
  }

  void showItemInFolder(const std::string &path, Done done) override {
    onShellThread([path = windowsPath(path)] {
      PIDLIST_ABSOLUTE item = nullptr;
      if (FAILED(SHParseDisplayName(path.c_str(), nullptr, &item, 0, nullptr))) {
        return false;
      }
      bool shown = SUCCEEDED(SHOpenFolderAndSelectItems(item, 0, nullptr, 0));
      CoTaskMemFree(item);
      return shown;
    }, std::move(done));
  }
};

} // namespace

std::wstring windowsPath(const std::string &path) {
  auto wide = widen(path);
  std::replace(wide.begin(), wide.end(), L'/', L'\\');
  return wide;
}

CodeExtension codeExtensionOf(const std::string &path) {
  auto extension = extensionOf(widen(path));
  if (extension.empty()) {
    return {};
  }
  bool executable = programExtensions().count(extension) > 0;
  return {.executable = executable, .runsCode = executable || kRunsCode.count(extension) > 0};
}

std::shared_ptr<ShellOpener> makeShellOpener() {
  return std::make_shared<WindowsShellOpener>();
}

} // namespace ngn::winui
