// boost::thread_specific_ptr's two out-of-line functions, which folly's pthread emulation on
// Windows (folly/portability/PThread.cpp) keys its thread-local values with. Boost.Thread is not
// built here (its headers alone are fetched), so these stand in for its tss implementation: a
// per-thread map of key to value, each value's cleanup run when the thread ends, as Boost runs it.
#include <boost/thread/tss.hpp>

#include <unordered_map>

namespace boost::detail {

namespace {

struct Entry {
  thread::cleanup_caller_t caller{nullptr};
  thread::cleanup_func_t func{nullptr};
  void *value{nullptr};
};

struct ThreadData {
  std::unordered_map<void const *, Entry> entries;
  ~ThreadData() {
    // A cleanup may set other keys: run until none is left.
    while (!entries.empty()) {
      auto node = entries.extract(entries.begin());
      auto &entry = node.mapped();
      if (entry.caller && entry.func && entry.value) {
        entry.caller(entry.func, entry.value);
      }
    }
  }
};

ThreadData &threadData() {
  thread_local ThreadData data;
  return data;
}

} // namespace

void *get_tss_data(void const *key) {
  auto &entries = threadData().entries;
  auto it = entries.find(key);
  return it == entries.end() ? nullptr : it->second.value;
}

void set_tss_data(
    void const *key,
    thread::cleanup_caller_t caller,
    thread::cleanup_func_t func,
    void *tss_data,
    bool cleanup_existing) {
  auto &entries = threadData().entries;
  auto it = entries.find(key);
  if (it != entries.end()) {
    if (cleanup_existing && it->second.caller && it->second.func && it->second.value && it->second.value != tss_data) {
      it->second.caller(it->second.func, it->second.value);
    }
    if (!tss_data) {
      entries.erase(it);
      return;
    }
    it->second = {caller, func, tss_data};
    return;
  }
  if (tss_data) {
    entries.emplace(key, Entry{caller, func, tss_data});
  }
}

} // namespace boost::detail
