// ReadDirectoryChangesW reports a folder's entries, so a watch on a file watches its folder and
// keeps the events that name the file. A rename within the folder arrives as its old name, then its
// new one, which is FSEvents' shape as the core reads it; a move across the folder's edge as a
// removal or an addition. An overflowed buffer, where Windows dropped events, is a rescan.
#include "services.h"

#include "dwrite-text.h"

#include <algorithm>
#include <cstddef>
#include <map>
#include <mutex>
#include <thread>
#include <vector>

namespace ngn::winui {

namespace {

// One watch: its folder's handle and the event that stops its thread, and its events' handler,
// which runs only while the watch lasts. The lock is held across each batch, so once stop has
// taken it none follows.
struct Watch {
  std::recursive_mutex lock;
  bool live{true};
  std::function<void(std::vector<FileWatcher::Event>)> events;
  HANDLE folder{INVALID_HANDLE_VALUE};
  HANDLE stopped{nullptr};
  // The folder as the core writes paths, and the watched path itself.
  std::string folderText;
  std::string watched;
  // The file's name within the folder, for a watch on a file; empty for a folder.
  std::wstring file;
};

std::string coreText(std::wstring path) {
  std::replace(path.begin(), path.end(), L'\\', L'/');
  return narrow(path);
}

bool sameName(const std::wstring &a, const std::wstring &b) {
  return CompareStringOrdinal(a.c_str(), static_cast<int>(a.size()), b.c_str(), static_cast<int>(b.size()), TRUE) == CSTR_EQUAL;
}

void deliver(Watch &watch, std::vector<FileWatcher::Event> batch) {
  if (batch.empty()) {
    return;
  }
  std::lock_guard lock(watch.lock);
  if (watch.live) {
    watch.events(std::move(batch));
  }
}

// The events in one completed read: a chain of FILE_NOTIFY_INFORMATION records.
std::vector<FileWatcher::Event> eventsIn(const Watch &watch, const BYTE *buffer, DWORD size) {
  std::vector<FileWatcher::Event> batch;
  for (DWORD at = 0; at + offsetof(FILE_NOTIFY_INFORMATION, FileName) <= size;) {
    auto *record = reinterpret_cast<const FILE_NOTIFY_INFORMATION *>(buffer + at);
    std::wstring name(record->FileName, record->FileNameLength / sizeof(WCHAR));
    if (watch.file.empty() || sameName(name, watch.file)) {
      FileWatcher::Event event{.path = watch.folderText + "/" + coreText(name)};
      switch (record->Action) {
        case FILE_ACTION_ADDED:
          event.created = true;
          break;
        case FILE_ACTION_REMOVED:
          event.removed = true;
          break;
        case FILE_ACTION_MODIFIED:
          event.modified = true;
          break;
        case FILE_ACTION_RENAMED_OLD_NAME:
        case FILE_ACTION_RENAMED_NEW_NAME:
          event.renamed = true;
          break;
        default:
          event.rescan = true;
          break;
      }
      batch.push_back(std::move(event));
    }
    if (record->NextEntryOffset == 0) {
      break;
    }
    at += record->NextEntryOffset;
  }
  return batch;
}

void watchFolder(std::shared_ptr<Watch> watch) {
  // DWORD-aligned, as ReadDirectoryChangesW needs, and under the 64 KB a network share takes.
  std::vector<DWORD> buffer(16 * 1024);
  OVERLAPPED overlapped{};
  overlapped.hEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  constexpr DWORD kChanges = FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE |
      FILE_NOTIFY_CHANGE_SIZE | FILE_NOTIFY_CHANGE_CREATION;
  auto bytes = static_cast<DWORD>(buffer.size() * sizeof(DWORD));
  while (overlapped.hEvent) {
    ResetEvent(overlapped.hEvent);
    if (!ReadDirectoryChangesW(watch->folder, buffer.data(), bytes, FALSE, kChanges, nullptr, &overlapped, nullptr)) {
      // The folder went away or cannot be read any more.
      deliver(*watch, {{.path = watch->watched, .removed = true}});
      break;
    }
    HANDLE waits[] = {overlapped.hEvent, watch->stopped};
    if (WaitForMultipleObjects(2, waits, FALSE, INFINITE) != WAIT_OBJECT_0) {
      CancelIoEx(watch->folder, &overlapped);
      DWORD ignored = 0;
      GetOverlappedResult(watch->folder, &overlapped, &ignored, TRUE);
      break;
    }
    DWORD read = 0;
    if (!GetOverlappedResult(watch->folder, &overlapped, &read, FALSE)) {
      if (GetLastError() == ERROR_NOTIFY_ENUM_DIR) {
        deliver(*watch, {{.path = watch->watched, .rescan = true}});
        continue;
      }
      deliver(*watch, {{.path = watch->watched, .removed = true}});
      break;
    }
    if (read == 0) {
      // More changed than the buffer held: what they were is found by listing again.
      deliver(*watch, {{.path = watch->watched, .rescan = true}});
      continue;
    }
    deliver(*watch, eventsIn(*watch, reinterpret_cast<const BYTE *>(buffer.data()), read));
  }
  if (overlapped.hEvent) {
    CloseHandle(overlapped.hEvent);
  }
  CloseHandle(watch->folder);
  CloseHandle(watch->stopped);
}

class DirectoryWatcher final : public FileWatcher {
 public:
  int start(const std::string &path, std::function<void(std::vector<Event>)> events) override {
    auto watch = std::make_shared<Watch>();
    watch->events = std::move(events);
    watch->watched = path;
    auto wide = windowsPath(path);
    while (wide.size() > 3 && wide.back() == L'\\') {
      wide.pop_back();
    }
    DWORD attributes = GetFileAttributesW(wide.c_str());
    std::wstring folder = wide;
    if (attributes == INVALID_FILE_ATTRIBUTES || !(attributes & FILE_ATTRIBUTE_DIRECTORY)) {
      auto slash = wide.rfind(L'\\');
      if (slash == std::wstring::npos || slash + 1 == wide.size()) {
        return 0;
      }
      watch->file = wide.substr(slash + 1);
      folder = wide.substr(0, slash == 2 && wide[1] == L':' ? 3 : slash);
    }
    watch->folderText = coreText(folder);
    if (!watch->folderText.empty() && watch->folderText.back() == '/') {
      watch->folderText.pop_back();
    }
    watch->folder = CreateFileW(folder.c_str(), FILE_LIST_DIRECTORY, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                                nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED, nullptr);
    if (watch->folder == INVALID_HANDLE_VALUE) {
      return 0;
    }
    watch->stopped = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    if (!watch->stopped) {
      CloseHandle(watch->folder);
      return 0;
    }
    int handle = 0;
    {
      std::lock_guard lock(mutex_);
      handle = next_++;
      watches_[handle] = watch;
    }
    std::thread(watchFolder, watch).detach();
    return handle;
  }

  void stop(int handle) override {
    std::shared_ptr<Watch> watch;
    {
      std::lock_guard lock(mutex_);
      auto found = watches_.find(handle);
      if (found == watches_.end()) {
        return;
      }
      watch = found->second;
      watches_.erase(found);
    }
    std::lock_guard lock(watch->lock);
    watch->live = false;
    SetEvent(watch->stopped);
  }

 private:
  std::mutex mutex_;
  std::map<int, std::shared_ptr<Watch>> watches_;
  int next_{1};
};

} // namespace

std::shared_ptr<FileWatcher> makeFileWatcher() {
  return std::make_shared<DirectoryWatcher>();
}

} // namespace ngn::winui
