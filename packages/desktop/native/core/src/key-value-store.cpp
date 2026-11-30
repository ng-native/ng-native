#include "ngn/key-value-store.h"

#include <folly/json.h>

#include <cstdint>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iterator>

namespace ngn {

namespace {

void mergeInto(folly::dynamic &into, const folly::dynamic &from) {
  for (const auto &[k, v] : from.items()) {
    if (v.isObject() && into.count(k) && into[k].isObject()) {
      mergeInto(into[k], v);
    } else {
      into[k] = v;
    }
  }
}

std::optional<folly::dynamic> parse(const std::string &json) {
  folly::json::serialization_opts opts;
  opts.double_fallback = true;
  try {
    return folly::parseJson(json, opts);
  } catch (...) {
    return std::nullopt;
  }
}

std::optional<std::string> merged(const std::string &stored, const std::string &incoming) {
  auto into = parse(stored);
  auto from = parse(incoming);
  if (!into || !from) {
    return std::nullopt;
  }
  if (!into->isObject() || !from->isObject()) {
    return incoming;
  }
  mergeInto(*into, *from);
  try {
    return folly::toJson(*into);
  } catch (...) {
    return std::nullopt;
  }
}

} // namespace

KeyValueStore::KeyValueStore(std::string directory) : directory_(std::move(directory)) {}

std::string KeyValueStore::path(const std::string &db) const {
  // A database name becomes a file name: anything but letters, digits, dot, dash and underscore
  // turns into an underscore, so a name cannot leave the directory. A hash of the whole name
  // follows, so names that read the same that way (a/b and a_b), or only differ in case on a
  // case-insensitive disk, keep files of their own.
  std::string name;
  for (char c : db) {
    name += std::isalnum(static_cast<unsigned char>(c)) || c == '.' || c == '-' || c == '_' ? c : '_';
  }
  if (name.empty() || name[0] == '.') {
    name = "_" + name;
  }
  // 64-bit FNV-1a.
  uint64_t hash = 0xcbf29ce484222325ULL;
  for (unsigned char c : db) {
    hash = (hash ^ c) * 0x100000001b3ULL;
  }
  char hex[17];
  std::snprintf(hex, sizeof hex, "%016llx", static_cast<unsigned long long>(hash));
  return directory_ + "/" + name + "-" + hex + ".json";
}

std::map<std::string, std::string> *KeyValueStore::load(const std::string &db) {
  auto it = dbs_.find(db);
  if (it != dbs_.end()) {
    return &it->second;
  }
  std::error_code error;
  std::string file = path(db);
  if (!std::filesystem::exists(file, error)) {
    return error ? nullptr : &dbs_[db];
  }
  std::ifstream in(file, std::ios::binary);
  if (!in) {
    return nullptr;
  }
  std::string text(std::istreambuf_iterator<char>(in), {});
  if (in.bad()) {
    return nullptr;
  }
  if (text.empty()) {
    return &dbs_[db];
  }
  auto json = parse(text);
  if (!json || !json->isObject()) {
    return nullptr;
  }
  std::map<std::string, std::string> values;
  for (const auto &[k, v] : json->items()) {
    if (k.isString() && v.isString()) {
      values[k.asString()] = v.asString();
    }
  }
  return &(dbs_[db] = std::move(values));
}

bool KeyValueStore::save(const std::string &db, std::map<std::string, std::string> values) {
  folly::dynamic json = folly::dynamic::object();
  for (const auto &[k, v] : values) {
    json[k] = v;
  }
  std::error_code error;
  std::filesystem::create_directories(directory_, error);
  std::string target = path(db);
  std::string temp = target + ".tmp";
  std::ofstream out(temp, std::ios::binary | std::ios::trunc);
  if (!out) {
    return false;
  }
  out << folly::toJson(json);
  // Closed and checked first: a write that fails as it is flushed leaves the old file in place.
  out.close();
  if (!out || std::rename(temp.c_str(), target.c_str()) != 0) {
    std::filesystem::remove(temp, error);
    return false;
  }
  // Kept only once written, so a change that could not be saved is not read back.
  dbs_[db] = std::move(values);
  return true;
}

std::vector<std::optional<std::string>> KeyValueStore::get(const std::string &db, const std::vector<std::string> &keys) {
  std::lock_guard lock(mutex_);
  auto *values = load(db);
  std::vector<std::optional<std::string>> out;
  for (const auto &key : keys) {
    out.push_back(values && values->count(key) ? std::optional(values->at(key)) : std::nullopt);
  }
  return out;
}

bool KeyValueStore::set(const std::string &db, const std::vector<std::pair<std::string, std::optional<std::string>>> &values) {
  std::lock_guard lock(mutex_);
  auto *loaded = load(db);
  if (!loaded) {
    return false;
  }
  auto stored = *loaded;
  for (const auto &[k, v] : values) {
    if (v) {
      stored[k] = *v;
    } else {
      stored.erase(k);
    }
  }
  return save(db, std::move(stored));
}

bool KeyValueStore::merge(const std::string &db, const std::vector<std::pair<std::string, std::string>> &values) {
  std::lock_guard lock(mutex_);
  auto *loaded = load(db);
  if (!loaded) {
    return false;
  }
  auto stored = *loaded;
  for (const auto &[k, v] : values) {
    auto it = stored.find(k);
    auto value = it == stored.end() ? std::optional(v) : merged(it->second, v);
    if (!value) {
      return false;
    }
    stored[k] = *value;
  }
  return save(db, std::move(stored));
}

bool KeyValueStore::remove(const std::string &db, const std::vector<std::string> &keys) {
  std::lock_guard lock(mutex_);
  auto *loaded = load(db);
  if (!loaded) {
    return false;
  }
  auto stored = *loaded;
  for (const auto &k : keys) {
    stored.erase(k);
  }
  return save(db, std::move(stored));
}

std::vector<std::string> KeyValueStore::keys(const std::string &db) {
  std::lock_guard lock(mutex_);
  std::vector<std::string> out;
  if (auto *values = load(db)) {
    for (const auto &[k, _] : *values) {
      out.push_back(k);
    }
  }
  return out;
}

bool KeyValueStore::clear(const std::string &db) {
  std::lock_guard lock(mutex_);
  return save(db, {});
}

} // namespace ngn
