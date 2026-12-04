// The benchmark's "mounted" on macOS, as a C++ TurboModule the desktop host links (see
// packages/desktop/native/cmake/linked-modules.cmake): answered on the main thread after Core
// Animation has committed the run-loop turn that mounted the change. The call is queued on the
// main queue after the mount, and the answer waits for the run loop's before-waiting step, ordered
// after Core Animation's commit observer (2000000), so the layout, drawing and commit of the
// change are counted every time, as the iOS module does.
#import <CoreFoundation/CoreFoundation.h>
#import <dispatch/dispatch.h>

#include <ReactCommon/CxxTurboModuleUtils.h>

#include "ngn/native-module.h"

namespace {

class BenchMounted : public ngn::NativeModule {
 public:
  BenchMounted() : NativeModule("BenchMounted") {
    promise("mounted", [](const folly::dynamic &, ngn::JsPromise answer) {
      dispatch_async(dispatch_get_main_queue(), ^{
        CFRunLoopObserverRef observer = CFRunLoopObserverCreateWithHandler(
            kCFAllocatorDefault, kCFRunLoopBeforeWaiting | kCFRunLoopExit, false, 2000001,
            ^(CFRunLoopObserverRef, CFRunLoopActivity) {
              answer.resolve(nullptr);
            });
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, kCFRunLoopCommonModes);
        CFRelease(observer);
      });
    });
  }
};

__attribute__((constructor)) void registerBenchMounted() {
  facebook::react::registerCxxModuleToGlobalModuleMap(
      "BenchMounted", [](std::shared_ptr<facebook::react::CallInvoker> jsInvoker) {
        return ngn::turboModule(std::make_shared<BenchMounted>(), jsInvoker);
      });
}

} // namespace
