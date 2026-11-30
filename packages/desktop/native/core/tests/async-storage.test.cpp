#include "fake-system.h"
#include "ngn/core-modules.h"

#include <doctest/doctest.h>

#include <unistd.h>
#include <folly/json.h>

#include <filesystem>
#include <fstream>

using folly::dynamic;

namespace {

struct TempDir {
  std::filesystem::path path = std::filesystem::temp_directory_path() /
      ("ngn-kv-" + std::to_string(getpid()) + "-" + std::to_string(reinterpret_cast<uintptr_t>(this)));
  TempDir() {
    std::filesystem::remove_all(path);
  }
  ~TempDir() {
    std::filesystem::remove_all(path);
  }
};

} // namespace

TEST_CASE("the key-value store persists to its file, and a new store reads it back") {
  TempDir dir;
  {
    ngn::KeyValueStore store(dir.path.string());
    CHECK(store.set("db", {{"a", "1"}, {"b", "2"}}));
    CHECK(store.remove("db", {"b"}));
    CHECK(store.set("other", {{"x", "y"}}));
  }
  ngn::KeyValueStore again(dir.path.string());
  CHECK(again.get("db", {"a", "b"}) == std::vector<std::optional<std::string>>{"1", std::nullopt});
  CHECK(again.keys("other") == std::vector<std::string>{"x"});
  CHECK(again.clear("db"));
  CHECK(ngn::KeyValueStore(dir.path.string()).keys("db").empty());
  // A database name cannot reach outside the directory.
  CHECK(again.set("../escape", {{"k", "v"}}));
  CHECK_FALSE(std::filesystem::exists(dir.path.parent_path() / "escape.json"));
}

TEST_CASE("the key-value store keeps databases whose names differ only in what a file name cannot hold apart") {
  TempDir dir;
  const std::vector<std::string> names{"a/b", "a_b", "a:b", "A_B", "", ".", "_", "%"};
  {
    ngn::KeyValueStore store(dir.path.string());
    for (const auto &name : names) {
      CHECK(store.set(name, {{"k", name}}));
    }
  }
  ngn::KeyValueStore again(dir.path.string());
  for (const auto &name : names) {
    CAPTURE(name);
    CHECK(again.get(name, {"k"}) == std::vector<std::optional<std::string>>{name});
  }
}

TEST_CASE("the key-value store keeps what it had when a change cannot be written") {
  TempDir dir;
  ngn::KeyValueStore store(dir.path.string());
  REQUIRE(store.set("db", {{"a", "1"}}));
  std::filesystem::permissions(dir.path, std::filesystem::perms::owner_read | std::filesystem::perms::owner_exec);
  try {
    CHECK_FALSE(store.set("db", {{"a", "2"}, {"b", "3"}}));
    CHECK_FALSE(store.merge("db", {{"a", "4"}}));
    CHECK_FALSE(store.remove("db", {"a"}));
    CHECK_FALSE(store.clear("db"));
    CHECK(store.get("db", {"a", "b"}) == std::vector<std::optional<std::string>>{"1", std::nullopt});
  } catch (...) {
    std::filesystem::permissions(dir.path, std::filesystem::perms::owner_all);
    throw;
  }
  std::filesystem::permissions(dir.path, std::filesystem::perms::owner_all);
}

TEST_CASE("merge combines JSON objects recursively and replaces anything else") {
  TempDir dir;
  ngn::KeyValueStore store(dir.path.string());
  store.set("db", {{"user", R"({"name":"Ada","prefs":{"theme":"dark","size":1}})"}, {"count", "1"}});
  store.merge("db", {{"user", R"({"prefs":{"size":2},"age":36})"}, {"count", "2"}, {"new", R"({"a":1})"}});
  auto values = store.get("db", {"user", "count", "new"});
  CHECK(folly::parseJson(*values[0]) ==
        folly::parseJson(R"({"name":"Ada","prefs":{"theme":"dark","size":2},"age":36})"));
  CHECK(values[1] == "2");
  CHECK(values[2] == R"({"a":1})");
}

TEST_CASE("merge keeps a stored object whose JSON folly reads differently from JSON.parse") {
  TempDir dir;
  ngn::KeyValueStore store(dir.path.string());
  // An integer past int64, which JSON.parse reads as a number, merges like any other.
  REQUIRE(store.set("db", {{"user", R"({"name":"Ada","id":9223372036854775808})"}}));
  CHECK(store.merge("db", {{"user", R"({"age":36})"}}));
  folly::json::serialization_opts asJavaScript;
  asJavaScript.double_fallback = true;
  auto merged = folly::parseJson(*store.get("db", {"user"})[0], asJavaScript);
  CHECK(merged["name"] == "Ada");
  CHECK(merged["id"] == 9223372036854775808.0);
  CHECK(merged["age"] == 36);
  // A lone surrogate, which Hermes's JSON.stringify writes for a string cut mid-emoji, fails the
  // merge with nothing changed, stored or merged.
  const std::string lone = R"({"name":"Ada","preview":"\ud83d"})";
  REQUIRE(store.set("db", {{"user", lone}, {"other", R"({"a":1})"}}));
  CHECK_FALSE(store.merge("db", {{"other", R"({"b":2})"}, {"user", R"({"age":36})"}}));
  CHECK(store.get("db", {"user", "other"}) == std::vector<std::optional<std::string>>{lone, R"({"a":1})"});
  CHECK_FALSE(store.merge("db", {{"other", lone}}));
  CHECK(store.get("db", {"other"}) == std::vector<std::optional<std::string>>{R"({"a":1})"});
  CHECK(ngn::KeyValueStore(dir.path.string()).get("db", {"user", "other"}) ==
        std::vector<std::optional<std::string>>{lone, R"({"a":1})"});
}

TEST_CASE("the key-value store does not write over a database file it cannot read") {
  TempDir dir;
  REQUIRE(ngn::KeyValueStore(dir.path.string()).set("db", {{"a", "1"}, {"b", "2"}}));
  std::filesystem::path file;
  for (const auto &entry : std::filesystem::directory_iterator(dir.path)) {
    file = entry.path();
  }
  auto contents = [&] {
    std::ifstream in(file);
    return std::string(std::istreambuf_iterator<char>(in), {});
  };
  const std::string written = contents();

  SUBCASE("cut short") {
    std::filesystem::resize_file(file, written.size() - 3);
    const std::string cut = contents();
    ngn::KeyValueStore store(dir.path.string());
    CHECK_FALSE(store.set("db", {{"c", "3"}}));
    CHECK_FALSE(store.merge("db", {{"c", "3"}}));
    CHECK_FALSE(store.remove("db", {"a"}));
    CHECK(contents() == cut);
  }
  SUBCASE("unreadable") {
    std::filesystem::permissions(file, std::filesystem::perms::none);
    ngn::KeyValueStore store(dir.path.string());
    bool saved = store.set("db", {{"c", "3"}});
    std::filesystem::permissions(file, std::filesystem::perms::owner_read | std::filesystem::perms::owner_write);
    CHECK_FALSE(saved);
    // Read again once it can be.
    CHECK(store.get("db", {"a", "b", "c"}) == std::vector<std::optional<std::string>>{"1", "2", std::nullopt});
  }
  SUBCASE("empty, which holds nothing to lose") {
    std::filesystem::resize_file(file, 0);
    ngn::KeyValueStore store(dir.path.string());
    CHECK(store.set("db", {{"c", "3"}}));
    CHECK(store.keys("db") == std::vector<std::string>{"c"});
  }
}

TEST_CASE("RNCAsyncStorage (2.x) and RNAsyncStorage's legacy calls (3.x) share one database") {
  TempDir dir;
  auto system = std::make_shared<ngn::testing::FakeSystem>();
  ngn::CoreModuleServices services{.system = system, .storage = std::make_shared<ngn::KeyValueStore>(dir.path.string())};
  auto v2 = ngn::makeLegacyAsyncStorage(services);
  dynamic answer;
  auto record = [&](dynamic a) { answer = a; };
  v2->callWithCallbacks("multiSet", dynamic::array(dynamic::array(dynamic::array("k", "v"), dynamic::array("j", "w")), nullptr), {record});
  CHECK(answer == dynamic::array());
  v2->callWithCallbacks("multiGet", dynamic::array(dynamic::array("k", "missing"), nullptr), {record});
  CHECK(answer == dynamic::array(nullptr, dynamic::array(dynamic::array("k", "v"), dynamic::array("missing", nullptr))));
  v2->callWithCallbacks("multiRemove", dynamic::array(dynamic::array("j"), nullptr), {record});
  v2->callWithCallbacks("getAllKeys", dynamic::array(nullptr), {record});
  CHECK(answer == dynamic::array(nullptr, dynamic::array("k")));

  auto v3 = ngn::makeAsyncStorage(services);
  dynamic resolved;
  ngn::JsPromise promise{[&](dynamic v) { resolved = v; }, nullptr};
  v3->callWithPromise("legacy_multiGet", dynamic::array(dynamic::array("k")), promise);
  CHECK(resolved == dynamic::array(dynamic::array("k", "v")));

  v3->callWithPromise("setValues", dynamic::array("notes", dynamic::array(dynamic::object("key", "a")("value", "1"))), promise);
  v3->callWithPromise("getValues", dynamic::array("notes", dynamic::array("a", "k")), promise);
  CHECK(resolved == dynamic::array(dynamic::object("key", "a")("value", "1"), dynamic::object("key", "k")("value", nullptr)));
  v3->callWithPromise("getKeys", dynamic::array("notes"), promise);
  CHECK(resolved == dynamic::array("a"));
  // A value that is neither a string nor null fails the whole batch, and nothing is written.
  std::string refused;
  v3->callWithPromise(
      "setValues",
      dynamic::array("notes", dynamic::array(dynamic::object("key", "b")("value", "2"), dynamic::object("key", "a")("value", 5))),
      {[&](dynamic) {}, [&](const std::string &message) { refused = message; }});
  CHECK(refused.find("key a") != std::string::npos);
  v3->callWithPromise("getValues", dynamic::array("notes", dynamic::array("a", "b")), promise);
  CHECK(resolved == dynamic::array(dynamic::object("key", "a")("value", "1"), dynamic::object("key", "b")("value", nullptr)));
  // Null, or no value, removes the key.
  v3->callWithPromise("setValues", dynamic::array("notes", dynamic::array(dynamic::object("key", "a")("value", nullptr))), promise);
  v3->callWithPromise("getKeys", dynamic::array("notes"), promise);
  CHECK(resolved == dynamic::array());
  v3->callWithPromise("clearStorage", dynamic::array("notes"), promise);
  v3->callWithPromise("getKeys", dynamic::array("notes"), promise);
  CHECK(resolved == dynamic::array());

  v2->callWithCallbacks("clear", dynamic::array(nullptr), {record});
  v3->callWithPromise("legacy_getAllKeys", dynamic::array(), promise);
  CHECK(resolved == dynamic::array());
}
