#include "services.h"

#include <mutex>

namespace ngn::winui {

namespace {

// One power request for the process's life, set while the app holds the display awake. A request,
// unlike SetThreadExecutionState, belongs to no thread, so any thread may hold or release it.
class PowerRequest final : public SleepPreventer {
 public:
  PowerRequest() {
    REASON_CONTEXT reason{POWER_REQUEST_CONTEXT_VERSION, POWER_REQUEST_CONTEXT_SIMPLE_STRING};
    reason.Reason.SimpleReasonString = const_cast<LPWSTR>(L"Kept awake by the app");
    request_ = PowerCreateRequest(&reason);
  }
  ~PowerRequest() override {
    if (request_ != INVALID_HANDLE_VALUE) {
      if (awake_) {
        set(false);
      }
      CloseHandle(request_);
    }
  }
  PowerRequest(const PowerRequest &) = delete;
  PowerRequest &operator=(const PowerRequest &) = delete;

  void hold(bool awake) override {
    std::lock_guard lock(mutex_);
    if (request_ == INVALID_HANDLE_VALUE || awake == awake_) {
      return;
    }
    set(awake);
  }

 private:
  void set(bool awake) {
    // The display, and the system under it, which would otherwise sleep on its own timer.
    for (auto type : {PowerRequestDisplayRequired, PowerRequestSystemRequired}) {
      if (awake) {
        PowerSetRequest(request_, type);
      } else {
        PowerClearRequest(request_, type);
      }
    }
    awake_ = awake;
  }

  std::mutex mutex_;
  HANDLE request_{INVALID_HANDLE_VALUE};
  bool awake_{false};
};

} // namespace

std::shared_ptr<SleepPreventer> makeSleepPreventer() {
  return std::make_shared<PowerRequest>();
}

} // namespace ngn::winui
