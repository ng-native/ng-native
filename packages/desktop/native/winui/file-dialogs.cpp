#include "services.h"

#include "dwrite-text.h"

#include "ngn/file-system.h"

#include <shobjidl.h>

#include <algorithm>
#include <filesystem>
#include <map>
#include <set>

namespace ngn::winui {

namespace {

// The extensions of the MIME types DocumentPicker is most often asked for, as mimeTypeOf names
// them; another exact type is looked up in the registry's MIME database.
const std::multimap<std::string, std::string> kExtensions{
    {"text/plain", "txt"}, {"text/csv", "csv"}, {"text/html", "html"}, {"text/html", "htm"}, {"text/markdown", "md"},
    {"application/json", "json"}, {"application/xml", "xml"}, {"text/xml", "xml"}, {"application/pdf", "pdf"},
    {"application/zip", "zip"}, {"image/png", "png"}, {"image/jpeg", "jpg"}, {"image/jpeg", "jpeg"}, {"image/gif", "gif"},
    {"image/heic", "heic"}, {"image/heif", "heif"}, {"image/webp", "webp"}, {"image/svg+xml", "svg"}, {"image/tiff", "tiff"},
    {"image/tiff", "tif"}, {"image/bmp", "bmp"}, {"image/avif", "avif"}, {"audio/mpeg", "mp3"}, {"audio/mp4", "m4a"},
    {"audio/wav", "wav"}, {"audio/aac", "aac"}, {"audio/flac", "flac"}, {"audio/ogg", "ogg"}, {"video/mp4", "mp4"},
    {"video/x-m4v", "m4v"}, {"video/quicktime", "mov"}, {"video/webm", "webm"}, {"video/x-matroska", "mkv"},
    {"video/ogg", "ogv"}, {"video/x-msvideo", "avi"}, {"video/3gpp", "3gp"}, {"video/3gpp2", "3g2"}};

// The registry's extension for an exact MIME type ("application/vnd.ms-excel" is ".xls").
std::optional<std::string> registeredExtension(const std::string &type) {
  auto key = L"MIME\\Database\\Content Type\\" + widen(type);
  wchar_t value[64] = L"";
  DWORD size = sizeof value;
  if (RegGetValueW(HKEY_CLASSES_ROOT, key.c_str(), L"Extension", RRF_RT_REG_SZ, nullptr, value, &size) != ERROR_SUCCESS) {
    return std::nullopt;
  }
  std::string extension = narrow(value);
  if (!extension.empty() && extension[0] == '.') {
    extension.erase(0, 1);
  }
  return extension.empty() ? std::nullopt : std::optional(extension);
}

// The extensions of one MIME type: a whole family's for `image/*`; none for `*/*`, any file.
std::vector<std::string> extensionsOf(const std::string &type) {
  std::vector<std::string> out;
  if (type.size() > 2 && type.compare(type.size() - 2, 2, "/*") == 0) {
    auto family = type.substr(0, type.size() - 1);
    for (const auto &[mime, extension] : kExtensions) {
      if (mime.compare(0, family.size(), family) == 0) {
        out.push_back(extension);
      }
    }
    return out;
  }
  auto [from, to] = kExtensions.equal_range(type);
  for (auto at = from; at != to; ++at) {
    out.push_back(at->second);
  }
  if (out.empty()) {
    if (auto extension = registeredExtension(type)) {
      out.push_back(*extension);
    }
  }
  return out;
}

// A filter's pattern, "*.png;*.jpg"; empty where a type allows any file, or none is known.
std::wstring patternOf(const std::vector<std::string> &types) {
  std::set<std::string> seen;
  std::wstring pattern;
  for (const auto &type : types) {
    if (type == "*/*" || type == "*") {
      return L"";
    }
    for (const auto &extension : extensionsOf(type)) {
      if (seen.insert(extension).second) {
        pattern += (pattern.empty() ? L"*." : L";*.") + widen(extension);
      }
    }
  }
  return pattern;
}

std::string joined(const std::vector<std::string> &types) {
  std::string out;
  for (const auto &type : types) {
    out += (out.empty() ? "" : ", ") + type;
  }
  return out;
}

std::optional<std::string> pathOf(IShellItem *item) {
  PWSTR path = nullptr;
  if (!item || FAILED(item->GetDisplayName(SIGDN_FILESYSPATH, &path))) {
    return std::nullopt;
  }
  auto out = pathText(std::filesystem::path(path));
  CoTaskMemFree(path);
  return out;
}

class ShellDialogs final : public FileDialogs {
 public:
  ShellDialogs(RunOnUiThread runOnUiThread, FrontWindow frontWindow)
      : runOnUiThread_(std::move(runOnUiThread)), frontWindow_(std::move(frontWindow)) {}

  void openFiles(const OpenRequest &request, std::function<void(std::optional<std::vector<std::string>>)> done) override {
    runOnUiThread_([frontWindow = frontWindow_, request, done = std::move(done)] {
      winrt::com_ptr<IFileOpenDialog> dialog;
      if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(dialog.put())))) {
        done(std::nullopt);
        return;
      }
      FILEOPENDIALOGOPTIONS options = 0;
      dialog->GetOptions(&options);
      options |= FOS_FORCEFILESYSTEM | FOS_FILEMUSTEXIST | FOS_PATHMUSTEXIST;
      if (request.multiple) {
        options |= FOS_ALLOWMULTISELECT;
      }
      dialog->SetOptions(options);
      if (!request.title.empty()) {
        dialog->SetTitle(widen(request.title).c_str());
      }
      auto pattern = patternOf(request.types);
      auto name = widen(request.filterName.empty() ? joined(request.types) : request.filterName);
      if (!pattern.empty()) {
        COMDLG_FILTERSPEC filter{name.c_str(), pattern.c_str()};
        dialog->SetFileTypes(1, &filter);
      }
      if (FAILED(dialog->Show(frontWindow ? frontWindow() : nullptr))) {
        done(std::nullopt);
        return;
      }
      winrt::com_ptr<IShellItemArray> items;
      DWORD count = 0;
      if (FAILED(dialog->GetResults(items.put())) || FAILED(items->GetCount(&count))) {
        done(std::nullopt);
        return;
      }
      std::vector<std::string> paths;
      for (DWORD i = 0; i < count; ++i) {
        winrt::com_ptr<IShellItem> item;
        if (SUCCEEDED(items->GetItemAt(i, item.put()))) {
          if (auto path = pathOf(item.get())) {
            paths.push_back(*path);
          }
        }
      }
      done(paths.empty() ? std::nullopt : std::optional(std::move(paths)));
    });
  }

  void saveFile(const SaveRequest &request, std::function<void(std::optional<std::string>)> done) override {
    runOnUiThread_([frontWindow = frontWindow_, request, done = std::move(done)] {
      winrt::com_ptr<IFileSaveDialog> dialog;
      if (FAILED(CoCreateInstance(CLSID_FileSaveDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(dialog.put())))) {
        done(std::nullopt);
        return;
      }
      FILEOPENDIALOGOPTIONS options = 0;
      dialog->GetOptions(&options);
      dialog->SetOptions(options | FOS_FORCEFILESYSTEM | FOS_OVERWRITEPROMPT | FOS_PATHMUSTEXIST);
      if (!request.suggestedName.empty()) {
        dialog->SetFileName(widen(request.suggestedName).c_str());
      }
      // A filter a type, the first the default, whose extension a name typed without one takes.
      std::vector<std::pair<std::wstring, std::wstring>> filters;
      for (const auto &type : request.types) {
        if (auto pattern = patternOf({type}); !pattern.empty()) {
          filters.emplace_back(widen(type), pattern);
        }
      }
      if (!filters.empty()) {
        std::vector<COMDLG_FILTERSPEC> specs;
        for (const auto &[name, pattern] : filters) {
          specs.push_back({name.c_str(), pattern.c_str()});
        }
        dialog->SetFileTypes(static_cast<UINT>(specs.size()), specs.data());
        dialog->SetFileTypeIndex(1);
        auto first = filters.front().second;
        auto end = first.find(L';');
        dialog->SetDefaultExtension(first.substr(2, end == std::wstring::npos ? std::wstring::npos : end - 2).c_str());
      }
      if (FAILED(dialog->Show(frontWindow ? frontWindow() : nullptr))) {
        done(std::nullopt);
        return;
      }
      winrt::com_ptr<IShellItem> item;
      done(SUCCEEDED(dialog->GetResult(item.put())) ? pathOf(item.get()) : std::nullopt);
    });
  }

  void chooseFolder(std::function<void(std::optional<std::string>)> done) override {
    runOnUiThread_([frontWindow = frontWindow_, done = std::move(done)] {
      winrt::com_ptr<IFileOpenDialog> dialog;
      if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(dialog.put())))) {
        done(std::nullopt);
        return;
      }
      FILEOPENDIALOGOPTIONS options = 0;
      dialog->GetOptions(&options);
      dialog->SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
      if (FAILED(dialog->Show(frontWindow ? frontWindow() : nullptr))) {
        done(std::nullopt);
        return;
      }
      winrt::com_ptr<IShellItem> item;
      done(SUCCEEDED(dialog->GetResult(item.put())) ? pathOf(item.get()) : std::nullopt);
    });
  }

 private:
  RunOnUiThread runOnUiThread_;
  FrontWindow frontWindow_;
};

} // namespace

std::shared_ptr<FileDialogs> makeFileDialogs(RunOnUiThread runOnUiThread, FrontWindow frontWindow) {
  return std::make_shared<ShellDialogs>(std::move(runOnUiThread), std::move(frontWindow));
}

} // namespace ngn::winui
