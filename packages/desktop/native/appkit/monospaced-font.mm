#import "monospaced-font.h"

#import <CoreText/CoreText.h>

#include <map>
#include <mutex>
#include <utility>

namespace ngn::appkit {

namespace {

// A nil answer is rare, and two in a row rarer: this many tries leave no real chance of none.
constexpr int kTries = 16;
// An app asks for a handful of sizes; one animating its font size asks for many, and they are dropped.
constexpr size_t kKept = 256;

} // namespace

NSFont *monospacedSystemFont(CGFloat size, NSFontWeight weight) {
  static std::mutex mutex;
  static std::map<std::pair<CGFloat, CGFloat>, NSFont *> made;
  std::lock_guard<std::mutex> lock(mutex);
  auto key = std::make_pair(size, static_cast<CGFloat>(weight));
  auto known = made.find(key);
  if (known != made.end()) {
    return known->second;
  }
  for (int i = 0; i < kTries; i++) {
    NSFont *font = [NSFont monospacedSystemFontOfSize:size weight:weight];
    if (font != nil) {
      if (made.size() >= kKept) {
        made.clear();
      }
      made[key] = font;
      return font;
    }
  }
  // Not kept: the next ask may find AppKit answering again.
  NSFont *fixed = CFBridgingRelease(CTFontCreateUIFontForLanguage(kCTFontUIFontUserFixedPitch, size, nullptr));
  return fixed != nil ? fixed : [NSFont systemFontOfSize:size weight:weight];
}

} // namespace ngn::appkit
