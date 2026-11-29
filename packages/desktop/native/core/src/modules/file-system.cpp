#include "ngn/file-system.h"

#include "ngn/bytes.h"

#include <folly/json.h>

#include <fcntl.h>
#include <sys/stat.h>

#ifdef _WIN32
#include <io.h>
#include <process.h>
#include <windows.h>
#else
#include <unistd.h>
#endif

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cerrno>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <map>
#include <sstream>
#include <stdexcept>

namespace fs = std::filesystem;

namespace ngn {

bool isAbsolutePath(std::string_view path) {
#ifdef _WIN32
  auto slash = [](char c) { return c == '/' || c == '\\'; };
  if (path.size() >= 3 && std::isalpha(static_cast<unsigned char>(path[0])) && path[1] == ':' && slash(path[2])) {
    return true;
  }
  // A share (//server/...), or a path rooted at / on the current drive, which every call resolves
  // to the same drive path before checking it against the file boundary.
  return !path.empty() && slash(path[0]);
#else
  return path.starts_with('/');
#endif
}

std::string pathText(const std::filesystem::path &path) {
#ifdef _WIN32
  return path.generic_string();
#else
  return path.string();
#endif
}

std::string fileUri(const std::string &path) {
  static const char *hex = "0123456789ABCDEF";
  std::string out = "file://";
#ifdef _WIN32
  std::string generic = path;
  std::replace(generic.begin(), generic.end(), '\\', '/');
  size_t start = 0;
  if (generic.size() >= 2 && std::isalpha(static_cast<unsigned char>(generic[0])) && generic[1] == ':') {
    // file:///C:/..., the drive's colon as it is.
    out += '/';
    out += generic.substr(0, 2);
    start = 2;
  } else if (generic.starts_with("//")) {
    // A share, file://server/share/...: the server is the uri's host.
    start = 2;
  }
  for (unsigned char c : std::string_view(generic).substr(start)) {
#else
  for (unsigned char c : path) {
#endif
    if (std::isalnum(c) || c == '/' || c == '-' || c == '.' || c == '_' || c == '~') {
      out += static_cast<char>(c);
    } else {
      out += '%';
      out += hex[c >> 4];
      out += hex[c & 15];
    }
  }
  return out;
}

bool replaceFile(const std::string &path, const std::string &bytes) {
  static std::atomic<unsigned> written{0};
  auto partial = path + ".part-" + std::to_string(
#ifdef _WIN32
      ::_getpid()
#else
      ::getpid()
#endif
      ) + "-" + std::to_string(++written);
  std::error_code ignored;
  // Created here or not at all: an entry already at the name, a link to another file included,
  // is never opened, so nothing is written through it and the failure removes nothing.
#ifdef _WIN32
  // Windows has no links to write through by accident here, but _O_EXCL still refuses a name
  // already taken. The host's UTF-8 code page makes the narrow path UTF-8.
  int fd = ::_open(partial.c_str(), _O_WRONLY | _O_CREAT | _O_EXCL | _O_BINARY | _O_NOINHERIT, _S_IREAD | _S_IWRITE);
#else
  int fd = ::open(partial.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0666);
#endif
  if (fd < 0) {
    return false;
  }
  bool whole = true;
  for (size_t offset = 0; offset < bytes.size();) {
#ifdef _WIN32
    auto n = ::_write(fd, bytes.data() + offset, static_cast<unsigned>(std::min<size_t>(bytes.size() - offset, 1u << 30)));
#else
    auto n = ::write(fd, bytes.data() + offset, bytes.size() - offset);
#endif
    if (n < 0 && errno == EINTR) {
      continue;
    }
    if (n <= 0) {
      whole = false;
      break;
    }
    offset += static_cast<size_t>(n);
  }
#ifdef _WIN32
  if (::_close(fd) != 0) {
#else
  if (::close(fd) != 0) {
#endif
    whole = false;
  }
  if (!whole) {
    fs::remove(partial, ignored);
    return false;
  }
  std::error_code error;
  fs::rename(partial, path, error);
#ifdef _WIN32
  // Windows refuses to rename over a read-only file, which POSIX replaces whenever its folder can be
  // written; the file's own flag guards its bytes, not its name. Cleared for the rename, and put
  // back if the rename still fails.
  if (error) {
    auto target = fs::path(path);
    DWORD attributes = ::GetFileAttributesW(target.c_str());
    if (attributes != INVALID_FILE_ATTRIBUTES && (attributes & FILE_ATTRIBUTE_READONLY) &&
        !(attributes & FILE_ATTRIBUTE_DIRECTORY) && ::SetFileAttributesW(target.c_str(), attributes & ~FILE_ATTRIBUTE_READONLY)) {
      error.clear();
      fs::rename(partial, path, error);
      if (error) {
        ::SetFileAttributesW(target.c_str(), attributes);
      }
    }
  }
#endif
  if (error) {
    fs::remove(partial, ignored);
    return false;
  }
  return true;
}

std::optional<std::string> pathOfUri(const std::string &uri) {
  constexpr std::string_view scheme = "file://";
  if (isAbsolutePath(uri)) {
#ifdef _WIN32
    std::string generic = uri;
    std::replace(generic.begin(), generic.end(), '\\', '/');
    return generic;
#else
    return uri;
#endif
  }
#ifdef _WIN32
  // Also file://C:/..., as `"file://" + path` writes a drive path: a drive is never a host.
  auto drive = [&](size_t at) {
    return uri.size() > at + 2 && std::isalpha(static_cast<unsigned char>(uri[at])) && uri[at + 1] == ':' &&
        (uri[at + 2] == '/' || uri[at + 2] == '\\');
  };
  if (!uri.starts_with(scheme) || uri.size() == scheme.size() || (uri[scheme.size()] != '/' && !drive(scheme.size()))) {
    return std::nullopt;
  }
#else
  if (!uri.starts_with(scheme) || uri.size() == scheme.size() || uri[scheme.size()] != '/') {
    return std::nullopt;
  }
#endif
  std::string out;
  for (size_t i = scheme.size(); i < uri.size(); i++) {
    if (uri[i] == '%' && i + 2 < uri.size() && std::isxdigit(static_cast<unsigned char>(uri[i + 1])) &&
        std::isxdigit(static_cast<unsigned char>(uri[i + 2]))) {
      out += static_cast<char>(std::stoi(uri.substr(i + 1, 2), nullptr, 16));
      i += 2;
    } else {
      out += uri[i];
    }
  }
#ifdef _WIN32
  // file:///C:/... names C:/...; file:///a names /a, on the current drive.
  if (out.size() >= 3 && out[0] == '/' && std::isalpha(static_cast<unsigned char>(out[1])) && out[2] == ':') {
    out.erase(0, 1);
  }
  std::replace(out.begin(), out.end(), '\\', '/');
  if (!isAbsolutePath(out)) {
    return std::nullopt;
  }
#endif
  return out;
}

namespace {

// fs::weakly_canonical, except that on Windows a path rooted at / without a drive is made a drive
// path first: the STL leaves /a as it is when nothing after the root exists, but makes /b C:/b when
// b does, so one folder could otherwise be two strings and a root would not hold what is inside it.
fs::path weaklyCanonical(const fs::path &path, std::error_code &error) {
#ifdef _WIN32
  auto absolute = fs::absolute(path, error);
  return error ? fs::path() : fs::weakly_canonical(absolute, error);
#else
  return fs::weakly_canonical(path, error);
#endif
}

// The path with every symbolic link in the part that exists followed, and `.` and `..` gone.
std::string resolved(const std::string &path) {
  std::error_code error;
  auto out = weaklyCanonical(fs::path(path), error);
  return error ? pathText(fs::path(path).lexically_normal()) : pathText(out);
}

// The directory entry a path names: its folder with every link followed, and its last part as it
// is, so a final symbolic link is the link itself. Two links to one file are two entries.
std::string entryOf(const std::string &path) {
  auto p = fs::path(path);
  auto last = p.filename();
  if (last.empty() || last == "." || last == "..") {
    return resolved(path);
  }
  return pathText(fs::path(resolved(pathText(p.parent_path()))) / last);
}

bool inside(const std::string &path, const std::string &root) {
  return path == root || (path.starts_with(root) && (root.ends_with('/') || path[root.size()] == '/'));
}

} // namespace

FileAccess::FileAccess(Folders folders, const folly::dynamic &declared) : folders_(std::move(folders)) {
  for (const auto *own : {&folders_.cache, &folders_.document, &folders_.appData, &folders_.temp}) {
    add(*own, Access::ReadWrite);
  }
  if (!declared.isArray()) {
    return;
  }
  for (const auto &entry : declared) {
    if (!entry.isObject() || !entry.count("path") || !entry["path"].isString()) {
      continue;
    }
    auto path = entry["path"].asString();
    if (path == "~" || path.starts_with("~/")) {
      path = folders_.home + path.substr(1);
    }
    if (!isAbsolutePath(path)) {
      continue;
    }
    bool write = entry.count("access") && entry["access"] == "readwrite";
    add(path, write ? Access::ReadWrite : Access::Read);
  }
}

void FileAccess::add(const std::string &path, Access access) {
  if (path.empty()) {
    return;
  }
  std::lock_guard lock(mutex_);
  roots_.push_back({.path = resolved(path), .access = access});
}

void FileAccess::allowPicked(const std::string &path) {
  add(path, Access::ReadWrite);
  std::shared_ptr<PickStore> picks;
  {
    std::lock_guard lock(mutex_);
    picks = picks_;
  }
  if (picks) {
    picks->remember(resolved(path));
  }
}

void FileAccess::keepPicks(std::shared_ptr<PickStore> store) {
  for (const auto &path : store->restore()) {
    add(path, Access::ReadWrite);
  }
  std::lock_guard lock(mutex_);
  picks_ = std::move(store);
}

FileAccess::Use FileAccess::use(const std::string &path) const {
  std::shared_ptr<PickStore> picks;
  {
    std::lock_guard lock(mutex_);
    picks = picks_;
  }
  if (!picks || !isAbsolutePath(path)) {
    return {};
  }
  auto bookmark = picks->bookmarkFor(resolved(path));
  if (!bookmark || !picks->bookmarks().startAccess(*bookmark)) {
    return {};
  }
  return Use(std::move(picks), std::move(*bookmark));
}

FileRefused::FileRefused(const std::string &path, bool write)
    : std::runtime_error(
          write ? path + " is outside the files this app may write: its own folders, the files the user picked and the "
                         "paths its capabilities declare readwrite"
                : path + " is outside the files this app may read: its own folders, the files the user picked, the paths "
                         "its capabilities declare and its bundle's assets") {}

std::shared_ptr<FileAccess::Use> FileAccess::readFor(const std::string &path) const {
  if (!isAbsolutePath(path)) {
    throw FileRefused(path);
  }
  if (accessTo(path) < Access::Read) {
    if (folders_.bundle.empty() || !inside(resolved(path), resolved(folders_.bundle))) {
      throw FileRefused(path);
    }
  }
  return std::make_shared<Use>(use(path));
}

std::shared_ptr<FileAccess::Use> FileAccess::writeFor(const std::string &path) const {
  if (!isAbsolutePath(path) || accessTo(path) < Access::ReadWrite) {
    throw FileRefused(path, true);
  }
  return std::make_shared<Use>(use(path));
}

bool isFileScheme(const std::string &uri) {
  return uri.size() >= 5 && uri[4] == ':' &&
      std::equal(uri.begin(), uri.begin() + 4, "file", [](char a, char b) { return std::tolower(static_cast<unsigned char>(a)) == b; });
}

ReadableSource readableSource(const FileAccess *access, const std::string &uri) {
  bool scheme = isFileScheme(uri);
  if (!scheme && !isAbsolutePath(uri)) {
    return {.uri = uri, .use = nullptr};
  }
  // A uri's query and fragment are not part of the file it names.
  auto file = scheme ? "file" + uri.substr(4, uri.find_first_of("?#") - 4) : uri;
  auto path = pathOfUri(file);
  if (!path) {
    throw FileRefused(uri);
  }
  return {.uri = fileUri(*path), .use = readableFile(access, *path)};
}

namespace {
std::mutex viewAccessMutex;
std::shared_ptr<FileAccess> viewAccess;
} // namespace

void useViewFileAccess(std::shared_ptr<FileAccess> access) {
  std::lock_guard lock(viewAccessMutex);
  viewAccess = std::move(access);
}

std::shared_ptr<FileAccess> viewFileAccess() {
  std::lock_guard lock(viewAccessMutex);
  return viewAccess;
}

std::shared_ptr<FileAccess::Use> readableFile(const FileAccess *access, const std::string &path) {
  if (access == nullptr) {
    throw FileRefused(path);
  }
  return access->readFor(path);
}

FileAccess::Use::Use(std::shared_ptr<PickStore> store, std::string bookmark)
    : store_(std::move(store)), bookmark_(std::move(bookmark)) {}

FileAccess::Use::Use(Use &&other) noexcept
    : store_(std::move(other.store_)), bookmark_(std::move(other.bookmark_)) {
  other.store_ = nullptr;
}

FileAccess::Use &FileAccess::Use::operator=(Use &&other) noexcept {
  if (this != &other) {
    release();
    store_ = std::move(other.store_);
    bookmark_ = std::move(other.bookmark_);
    other.store_ = nullptr;
  }
  return *this;
}

FileAccess::Use::~Use() {
  release();
}

void FileAccess::Use::release() {
  if (store_) {
    store_->bookmarks().stopAccess(bookmark_);
    store_ = nullptr;
  }
}

PickStore::PickStore(Persistence persistence, std::shared_ptr<Bookmarks> bookmarks)
    : persistence_(std::move(persistence)), bookmarks_(std::move(bookmarks)) {
  auto text = persistence_.load ? persistence_.load() : std::nullopt;
  if (!text) {
    return;
  }
  try {
    auto json = folly::parseJson(*text);
    if (!json.isObject() || json.getDefault("version", 0) != 1 || !json.getDefault("picks").isArray()) {
      return;
    }
    for (const auto &pick : json["picks"]) {
      if (!pick.isObject() || !pick.getDefault("path").isString() || !pick.getDefault("bookmark").isString()) {
        continue;
      }
      if (auto bookmark = base64Decode(pick["bookmark"].asString())) {
        picks_.push_back({.path = pick["path"].asString(), .bookmark = std::move(*bookmark)});
      }
    }
  } catch (const std::exception &) {
    // A store that does not parse holds nothing.
  }
}

std::vector<std::string> PickStore::restore() {
  std::lock_guard lock(mutex_);
  bool changed = false;
  std::vector<Pick> kept;
  for (auto &pick : picks_) {
    auto resolved = bookmarks_->resolve(pick.bookmark);
    if (!resolved) {
      changed = true;
      continue;
    }
    if (resolved->stale) {
      // Made again where it points now; one that cannot be made as it was keeps the stale bookmark,
      // which still resolves.
      if (auto fresh = bookmarks_->renew(pick.bookmark, resolved->path)) {
        pick.bookmark = std::move(*fresh);
      }
      changed = true;
    }
    if (resolved->path != pick.path) {
      pick.path = resolved->path;
      changed = true;
    }
    kept.push_back(std::move(pick));
  }
  picks_ = std::move(kept);
  if (changed) {
    save();
  }
  std::vector<std::string> paths;
  for (const auto &pick : picks_) {
    paths.push_back(pick.path);
  }
  return paths;
}

void PickStore::remember(const std::string &path) {
  auto bookmark = bookmarks_->make(path);
  if (!bookmark) {
    return;
  }
  std::lock_guard lock(mutex_);
  auto it = std::find_if(picks_.begin(), picks_.end(), [&](const Pick &pick) { return pick.path == path; });
  if (it != picks_.end()) {
    it->bookmark = std::move(*bookmark);
  } else {
    picks_.push_back({.path = path, .bookmark = std::move(*bookmark)});
  }
  save();
}

std::optional<std::string> PickStore::bookmarkFor(const std::string &path) const {
  std::lock_guard lock(mutex_);
  const Pick *best = nullptr;
  for (const auto &pick : picks_) {
    if (inside(path, pick.path) && (!best || pick.path.size() > best->path.size())) {
      best = &pick;
    }
  }
  return best ? std::optional<std::string>(best->bookmark) : std::nullopt;
}

void PickStore::save() {
  if (!persistence_.save) {
    return;
  }
  folly::dynamic picks = folly::dynamic::array();
  for (const auto &pick : picks_) {
    picks.push_back(folly::dynamic::object("path", pick.path)("bookmark", base64Encode(pick.bookmark)));
  }
  persistence_.save(folly::toJson(folly::dynamic::object("version", 1)("picks", std::move(picks))));
}

FileAccess::Access FileAccess::accessTo(const std::string &path) const {
  if (!isAbsolutePath(path)) {
    return Access::None;
  }
  auto target = resolved(path);
  Access best = Access::None;
  std::lock_guard lock(mutex_);
  for (const auto &root : roots_) {
    if (inside(target, root.path) && root.access > best) {
      best = root.access;
    }
  }
  return best;
}

FileChanges::FileChanges(std::string watched, const Exists &exists) : watched_(std::move(watched)) {
  std::error_code error;
  folder_ = fs::is_directory(watched_, error);
  auto here = exists(watched_);
  if (here.value_or(false)) {
    seen_.insert(watched_);
  }
  listed_ = here.has_value() && (!folder_ || list(seen_));
}

bool FileChanges::list(std::set<std::string> &into) const {
  // Advanced with an error code: a range-for's ++ throws on an I/O error mid-listing.
  std::error_code error;
  fs::directory_iterator it(watched_, error);
  for (; !error && it != fs::directory_iterator(); it.increment(error)) {
    into.insert(pathText(it->path()));
  }
  return !error;
}

bool FileChanges::concerns(const std::string &path) const {
  return path == watched_ || (folder_ && fs::path(path).parent_path() == fs::path(watched_));
}

namespace {
folly::dynamic change(const char *type, const std::string &path) {
  return folly::dynamic::object("type", type)("uri", fileUri(path));
}
} // namespace

void FileChanges::rescan(folly::dynamic &out, const Exists &exists) {
  std::set<std::string> now;
  auto known = exists(watched_);
  if (!known) {
    rescanOwed_ = true;
    return;
  }
  bool here = *known;
  if (here) {
    now.insert(watched_);
  }
  // A folder not listed keeps what was seen, and is listed again at the next event, unless it is
  // confirmed gone (it went after the check above) or no longer a folder (a file took its place):
  // either took its entries with it. A type that cannot be read (an ancestor no longer searchable)
  // confirms nothing.
  rescanOwed_ = false;
  if (folder_ && here && !list(now)) {
    std::error_code error;
    // The entry itself decides whether it went; a link left in its place (even one leading
    // nowhere) keeps it, with its old entries gone.
    auto entry = fs::symlink_status(watched_, error);
    std::error_code targetError;
    auto target = fs::status(watched_, targetError);
    if (entry.type() == fs::file_type::not_found) {
      now.clear();
    } else if (!error && (target.type() == fs::file_type::not_found ||
                          (!targetError && !fs::is_directory(target)))) {
      now = {watched_};
    } else {
      rescanOwed_ = true;
      return;
    }
  }
  for (auto it = seen_.begin(); it != seen_.end();) {
    if (concerns(*it) && !now.contains(*it)) {
      out.push_back(change("deleted", *it));
      it = seen_.erase(it);
    } else {
      ++it;
    }
  }
  for (const auto &path : now) {
    if (seen_.insert(path).second) {
      out.push_back(change("created", path));
    }
  }
}

folly::dynamic FileChanges::changes(const std::vector<FileWatcher::Event> &events, const Exists &exists) {
  folly::dynamic out = folly::dynamic::array();
  if (rescanOwed_) {
    rescan(out, exists);
  }
  for (size_t i = 0; i < events.size(); i++) {
    const auto &event = events[i];
    if (event.rescan) {
      rescan(out, exists);
      continue;
    }
    auto found = exists(event.path);
    // FSEvents reports a rename as two events in a row: the old path, then the new one.
    auto foundTo = found == false && event.renamed && i + 1 < events.size() && events[i + 1].renamed
        ? exists(events[i + 1].path)
        : std::optional<bool>(false);
    if (!found || !foundTo) {
      // Unknown, not gone: the listing owed next settles what came and went.
      rescanOwed_ = true;
      continue;
    }
    bool here = *found;
    if (*foundTo) {
      const auto &to = events[i + 1].path;
      i++;
      seen_.erase(event.path);
      bool known = seen_.contains(to);
      seen_.insert(to);
      if (concerns(event.path)) {
        auto renamed = change("renamed", event.path);
        renamed["newUri"] = fileUri(to);
        out.push_back(std::move(renamed));
      } else if (concerns(to)) {
        out.push_back(change(known ? "modified" : "created", to));
      }
      continue;
    }
    bool known = seen_.contains(event.path);
    if (here) {
      seen_.insert(event.path);
    } else {
      seen_.erase(event.path);
    }
    if (!concerns(event.path)) {
      continue;
    }
    if (!here) {
      out.push_back(change("deleted", event.path));
    } else if (!known) {
      out.push_back(change("created", event.path));
    } else {
      out.push_back(change("modified", event.path));
    }
  }
  return out;
}

namespace {

struct FileError : std::runtime_error {
  using std::runtime_error::runtime_error;
};

std::string stringArg(const folly::dynamic &args, size_t index) {
  return args.size() > index && args[index].isString() ? args[index].asString() : std::string{};
}

const folly::dynamic &option(const folly::dynamic &args, size_t index, const char *key) {
  static const folly::dynamic none = nullptr;
  if (args.size() > index && args[index].isObject()) {
    if (const auto *value = args[index].get_ptr(key)) {
      return *value;
    }
  }
  return none;
}

bool flagOption(const folly::dynamic &args, size_t index, const char *key) {
  const auto &value = option(args, index, key);
  return value.isBool() && value.asBool();
}

#ifdef _WIN32
// A FILETIME (100 ns since 1601) as milliseconds since 1970.
int64_t millisSince1970(const FILETIME &time) {
  auto ticks = (static_cast<int64_t>(time.dwHighDateTime) << 32) | time.dwLowDateTime;
  return (ticks - 116444736000000000LL) / 10000;
}

folly::dynamic statOf(const std::string &uri, const std::string &path) {
  // Followed through a link as stat follows one: the attributes of what the path names. Windows
  // keeps a creation time, as macOS does.
  WIN32_FILE_ATTRIBUTE_DATA info{};
  if (!GetFileAttributesExA(path.c_str(), GetFileExInfoStandard, &info)) {
    return nullptr;
  }
  std::error_code error;
  auto target = fs::status(path, error);
  if (error || !fs::exists(target)) {
    return nullptr;
  }
  bool directory = fs::is_directory(target);
  int64_t size = directory ? 0 : static_cast<int64_t>(fs::file_size(path, error));
  return folly::dynamic::object("uri", uri)("directory", directory)("size", error ? int64_t{0} : size)(
      "modified", millisSince1970(info.ftLastWriteTime))("created", millisSince1970(info.ftCreationTime));
}
#else
int64_t millisSince1970(const struct timespec &time) {
  return static_cast<int64_t>(time.tv_sec) * 1000 + time.tv_nsec / 1000000;
}

folly::dynamic statOf(const std::string &uri, const std::string &path) {
  struct stat info {};
  if (::stat(path.c_str(), &info) != 0) {
    return nullptr;
  }
  bool directory = S_ISDIR(info.st_mode);
#if defined(__APPLE__)
  folly::dynamic modified = millisSince1970(info.st_mtimespec);
  folly::dynamic created = millisSince1970(info.st_birthtimespec);
#else
  folly::dynamic modified = millisSince1970(info.st_mtim);
  folly::dynamic created = nullptr;
#endif
  return folly::dynamic::object("uri", uri)("directory", directory)(
      "size", directory ? int64_t{0} : static_cast<int64_t>(info.st_size))("modified", modified)("created", created);
}
#endif

std::string readAll(const std::string &path) {
  std::ifstream in(path, std::ios::binary);
  if (!in) {
    throw FileError("The file could not be read: " + path);
  }
  std::ostringstream bytes;
  bytes << in.rdbuf();
  return bytes.str();
}

// fs::copy's recursive copy, with each file it writes checked against `access` on its own: a
// symbolic link inside the folder is copied as a link, never followed out of reach, and a link
// already at a destination is never written through to a file the app may not write.
void copyEntry(const FileAccess &access, const fs::path &from, const fs::path &to, bool top) {
  auto status = top ? fs::status(from) : fs::symlink_status(from);
  auto writable = [&](const fs::path &path) {
    if (access.accessTo(pathText(path)) < FileAccess::Access::ReadWrite) {
      throw FileError(pathText(path) + " is outside the folders the app can write");
    }
  };
  if (fs::is_symlink(status)) {
    if (fs::is_symlink(fs::symlink_status(to)) || fs::exists(to)) {
      fs::remove(to);
    }
    fs::copy_symlink(from, to);
  } else if (fs::is_directory(status)) {
    writable(to);
    if (!fs::exists(to)) {
      fs::create_directory(to, from);
    }
    for (const auto &entry : fs::directory_iterator(from)) {
      copyEntry(access, entry.path(), to / entry.path().filename(), false);
    }
  } else if (fs::is_regular_file(status)) {
    writable(to);
    fs::copy_file(from, to, fs::copy_options::overwrite_existing);
  }
}

void copyWithin(const FileAccess &access, const std::string &from, const std::string &to) {
  // A file onto a folder lands in it, as fs::copy puts it.
  fs::path target = to;
  if (!fs::is_directory(from) && fs::is_directory(to)) {
    target /= fs::path(from).filename();
  }
  // A folder copied into itself would list each copy it makes, nesting until a path is too long.
  if (fs::is_directory(from)) {
#ifdef _WIN32
    // Drive paths both, as resolved() makes them, so /a and C:/a compare as one folder.
    auto source = fs::weakly_canonical(fs::absolute(from));
    auto destination = fs::weakly_canonical(fs::absolute(target));
#else
    auto source = fs::weakly_canonical(from);
    auto destination = fs::weakly_canonical(target);
#endif
    if (std::mismatch(source.begin(), source.end(), destination.begin(), destination.end()).first == source.end()) {
      throw FileError(from + " cannot be copied into itself");
    }
  }
  copyEntry(access, from, target, true);
}

// The open watches and where their changes go, outliving the module for a callback in flight.
struct WatchSink {
  std::mutex mutex;
  bool open{true};
  std::function<void(folly::dynamic)> emit;
};

} // namespace

std::shared_ptr<NativeModule> makeFileSystemModule(std::shared_ptr<FileAccess> access, std::shared_ptr<FileWatcher> watcher) {
  struct FileSystem : NativeModule {
    std::shared_ptr<FileWatcher> watcher;
    std::shared_ptr<WatchSink> sink = std::make_shared<WatchSink>();
    std::mutex watchesMutex;
    std::vector<int> watches;
    // Each watch's pick, open until it stops.
    std::map<int, std::shared_ptr<FileAccess::Use>> uses;

    FileSystem(std::shared_ptr<FileAccess> access, std::shared_ptr<FileWatcher> fileWatcher)
        : NativeModule("NgNativeFileSystem"), watcher(std::move(fileWatcher)) {
      sink->emit = [this](folly::dynamic body) { emit("ngNativeFileSystem", std::move(body)); };

      // The path a uri names, when the app may do `needed` there.
      auto reach = [access](const std::string &uri, FileAccess::Access needed) {
        auto path = pathOfUri(uri);
        if (!path) {
          throw FileError("Not a file uri or an absolute path: " + uri);
        }
        // No trailing slash, so a folder's path compares equal however its uri was written. The
        // path checked is the one handed on: `..` after a symbolic link names another file once
        // it is taken away, so the check never sees a path the call does not use.
        auto normal = pathText(fs::path(*path).lexically_normal());
        if (normal.size() > 1 && normal.ends_with('/')) {
          normal.pop_back();
        }
        // And the path handed on is the one the OS would use: a `..` after a symbolic link climbs
        // out of where the link leads, not out of the link, so a path where the two differ is
        // refused rather than acted on as another file.
        auto parts = fs::path(*path);
        if (std::find(parts.begin(), parts.end(), "..") != parts.end() && entryOf(*path) != entryOf(normal)) {
          throw FileError(*path +
                          " climbs out of a symbolic link with .., which names another file: use the path it leads to.");
        }
        auto had = access->accessTo(normal);
        if (had < needed) {
          throw FileError(
              *path +
              (had == FileAccess::Access::Read
                   ? " can only be read: declare it with access 'readwrite' in the @ng-native/desktop plugin's capabilities.paths."
                   : " is outside the folders the app can reach: declare it in the @ng-native/desktop plugin's capabilities.paths."));
        }
        return normal;
      };
      constexpr auto Read = FileAccess::Access::Read;
      constexpr auto Write = FileAccess::Access::ReadWrite;

      auto paths = [access] {
        const auto &f = access->folders();
        folly::dynamic out = folly::dynamic::object();
        for (const auto &[name, path] : std::vector<std::pair<const char *, std::string>>{
                 {"cache", f.cache}, {"document", f.document}, {"appData", f.appData}, {"temp", f.temp},
                 {"home", f.home}, {"desktop", f.desktop}, {"downloads", f.downloads}}) {
          if (!path.empty() && access->accessTo(path) != FileAccess::Access::None) {
            out[name] = fileUri(path) + "/";
          }
        }
        return out;
      };
      property("paths", paths);
      property("documentDirectory", [access] { return folly::dynamic(fileUri(access->folders().document) + "/"); });
      property("cacheDirectory", [access] { return folly::dynamic(fileUri(access->folders().cache) + "/"); });
      constants([paths, access] {
        return folly::dynamic::object("paths", paths())("documentDirectory", fileUri(access->folders().document) + "/")(
            "cacheDirectory", fileUri(access->folders().cache) + "/");
      });

      // A function that throws its failure, as a promise under `name` and as a synchronous call
      // under the name with `Async` (or nothing) swapped for `Sync`, which throws instead.
      auto answer = [this](const std::string &name, std::function<folly::dynamic(const folly::dynamic &)> fn) {
        auto base = name.ends_with("Async") ? name.substr(0, name.size() - 5) : name;
        sync(base + "Sync", fn);
        promise(name, [fn = std::move(fn)](const folly::dynamic &args, JsPromise promise) {
          folly::dynamic value;
          try {
            value = fn(args);
          } catch (const std::exception &error) {
            promise.reject(error.what());
            return;
          }
          promise.resolve(std::move(value));
        });
      };

      answer("readdir", [reach, access](const folly::dynamic &args) {
        auto path = reach(stringArg(args, 0), Read);
        auto use = access->use(path);
        if (!fs::is_directory(path)) {
          throw FileError("Not a folder: " + path);
        }
        std::vector<fs::directory_entry> entries(fs::directory_iterator(path), fs::directory_iterator{});
        std::sort(entries.begin(), entries.end(), [](const auto &a, const auto &b) { return a.path().filename() < b.path().filename(); });
        folly::dynamic out = folly::dynamic::array();
        for (const auto &entry : entries) {
          out.push_back(folly::dynamic::object("name", entry.path().filename().string())("uri", fileUri(pathText(entry.path())))(
              "directory", entry.is_directory()));
        }
        return out;
      });
      answer("stat", [reach, access](const folly::dynamic &args) {
        auto uri = stringArg(args, 0);
        auto path = reach(uri, Read);
        auto use = access->use(path);
        return statOf(uri, path);
      });
      answer("readAsStringAsync", [reach, access](const folly::dynamic &args) {
        auto path = reach(stringArg(args, 0), Read);
        auto use = access->use(path);
        auto bytes = readAll(path);
        return folly::dynamic(option(args, 1, "encoding") == "base64" ? base64Encode(bytes) : bytes);
      });
      answer("writeAsStringAsync", [reach, access](const folly::dynamic &args) {
        auto path = reach(stringArg(args, 0), Write);
        auto use = access->use(path);
        std::string bytes = stringArg(args, 1);
        if (option(args, 2, "encoding") == "base64") {
          auto decoded = base64Decode(bytes);
          if (!decoded) {
            throw FileError("The contents are not base64");
          }
          bytes = std::move(*decoded);
        }
        std::ofstream out(path, std::ios::binary | (flagOption(args, 2, "append") ? std::ios::app : std::ios::trunc));
        out.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
        // Closed first, so a flush that fails is reported rather than lost in the destructor.
        out.close();
        if (!out) {
          throw FileError("The file could not be written: " + path);
        }
        return folly::dynamic(nullptr);
      });
      answer("deleteAsync", [reach, access](const folly::dynamic &args) {
        auto path = reach(stringArg(args, 0), Write);
        auto use = access->use(path);
        if (!fs::exists(fs::symlink_status(path))) {
          if (flagOption(args, 1, "idempotent")) {
            return folly::dynamic(nullptr);
          }
          throw FileError("Nothing to delete at " + path);
        }
        fs::remove_all(path);
        return folly::dynamic(nullptr);
      });
      answer("makeDirectoryAsync", [reach, access](const folly::dynamic &args) {
        auto path = reach(stringArg(args, 0), Write);
        auto use = access->use(path);
        if (flagOption(args, 1, "intermediates")) {
          fs::create_directories(path);
        } else if (!fs::create_directory(path)) {
          throw FileError("The folder is there already: " + path);
        }
        return folly::dynamic(nullptr);
      });
      answer("moveAsync", [reach, access](const folly::dynamic &args) {
        auto from = reach(option(args, 0, "from").isString() ? option(args, 0, "from").asString() : "", Write);
        auto to = reach(option(args, 0, "to").isString() ? option(args, 0, "to").asString() : "", Write);
        auto useFrom = access->use(from);
        auto useTo = access->use(to);
        fs::rename(from, to);
        return folly::dynamic(nullptr);
      });
      answer("copyAsync", [reach, access](const folly::dynamic &args) {
        auto from = reach(option(args, 0, "from").isString() ? option(args, 0, "from").asString() : "", Read);
        auto to = reach(option(args, 0, "to").isString() ? option(args, 0, "to").asString() : "", Write);
        auto useFrom = access->use(from);
        auto useTo = access->use(to);
        copyWithin(*access, from, to);
        return folly::dynamic(nullptr);
      });
      answer("createFile", [reach, access](const folly::dynamic &args) {
        auto folder = reach(stringArg(args, 0), Write);
        auto use = access->use(folder);
        auto name = stringArg(args, 1);
        if (name.empty() || name == "." || name == ".." || name.find('/') != std::string::npos) {
          throw FileError("Not a file name: " + name);
        }
        if (!fs::is_directory(folder)) {
          throw FileError("Not a folder: " + folder);
        }
        auto path = pathText(fs::path(folder) / name);
        // "x" fails when the file is there, rather than emptying it.
        FILE *file = std::fopen(path.c_str(), "wx");
        if (!file) {
          throw FileError("The file could not be created (it may be there already): " + path);
        }
        std::fclose(file);
        return folly::dynamic::object("uri", fileUri(path));
      });

      sync("watch", [this, reach, access](const folly::dynamic &args) -> folly::dynamic {
        std::string path;
        try {
          path = reach(stringArg(args, 0), Read);
        } catch (const FileError &) {
          return nullptr;
        }
        // Open for as long as the watch runs.
        auto use = std::make_shared<FileAccess::Use>(access->use(path));
        if (!fs::exists(path)) {
          return nullptr;
        }
        // The watch's id, which start() answers only after the watcher may have sent a batch:
        // the changes before it are held, then sent with the id, ahead of any later ones.
        struct Id {
          std::mutex mutex;
          int value{0};
          std::vector<folly::dynamic> held;
        };
        auto id = std::make_shared<Id>();
        auto send = [sink = sink](folly::dynamic changes, int watch) {
          std::lock_guard lock(sink->mutex);
          if (!sink->open) {
            return;
          }
          for (auto &change : changes) {
            change["watch"] = watch;
            sink->emit(std::move(change));
          }
        };
        auto exists = [](const std::string &p) -> std::optional<bool> {
          std::error_code error;
          auto status = fs::symlink_status(p, error);
          if (error && status.type() != fs::file_type::not_found) {
            return std::nullopt;
          }
          return fs::exists(status);
        };
        // Called on the watcher's own serial queue, one batch at a time.
        auto tracker = std::make_shared<FileChanges>(path, exists);
        // Without a full listing to start from, an entry already there would later be reported
        // created: a folder that cannot be listed cannot be watched.
        if (!tracker->listed()) {
          return nullptr;
        }
        int handle = watcher->start(path, [send, tracker, exists, id](std::vector<FileWatcher::Event> events) {
          auto changes = tracker->changes(events, exists);
          std::lock_guard lock(id->mutex);
          if (id->value == 0) {
            id->held.push_back(std::move(changes));
            return;
          }
          send(std::move(changes), id->value);
        });
        // A watch the OS would not start would never report: there is none.
        if (handle == 0) {
          return nullptr;
        }
        {
          std::lock_guard lock(id->mutex);
          id->value = handle;
          for (auto &changes : id->held) {
            send(std::move(changes), handle);
          }
          id->held.clear();
        }
        std::lock_guard lock(watchesMutex);
        watches.push_back(handle);
        uses[handle] = use;
        return handle;
      });
      sync("unwatch", [this](const folly::dynamic &args) -> folly::dynamic {
        if (args.empty() || !args[0].isNumber()) {
          return nullptr;
        }
        int handle = static_cast<int>(args[0].asDouble());
        {
          std::lock_guard lock(watchesMutex);
          auto it = std::find(watches.begin(), watches.end(), handle);
          if (it == watches.end()) {
            return nullptr;
          }
          watches.erase(it);
        }
        watcher->stop(handle);
        std::lock_guard lock(watchesMutex);
        uses.erase(handle);
        return nullptr;
      });
    }

    ~FileSystem() override {
      {
        std::lock_guard lock(sink->mutex);
        sink->open = false;
      }
      for (int handle : watches) {
        watcher->stop(handle);
      }
    }
  };
  return std::make_shared<FileSystem>(std::move(access), std::move(watcher));
}

} // namespace ngn
