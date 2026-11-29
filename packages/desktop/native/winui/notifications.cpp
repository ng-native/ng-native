#include "notifications.h"

#include <winrt/Microsoft.Windows.AppNotifications.Builder.h>
#include <winrt/Microsoft.Windows.AppNotifications.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.h>

#include <atomic>
#include <chrono>
#include <cstdio>
#include <filesystem>

namespace ngn::winui {

namespace {

namespace toasts = winrt::Microsoft::Windows::AppNotifications;

// The argument a toast's click comes back with: the notification's identifier.
constexpr const wchar_t *kIdentifier = L"ngnId";

double nowMs() {
  return static_cast<double>(
      std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count());
}

class WindowsNotificationCenter final : public NotificationCenter, public std::enable_shared_from_this<WindowsNotificationCenter> {
 public:
  WindowsNotificationCenter(std::shared_ptr<NotificationEvents> events, NotificationHooks hooks)
      : events_(std::move(events)), hooks_(std::move(hooks)) {}

  ~WindowsNotificationCenter() override {
    if (registered_) {
      try {
        manager_.NotificationInvoked(invoked_);
        manager_.Unregister();
      } catch (const winrt::hresult_error &) {
        // Windows went first, as the process ends.
      }
    }
  }

  void start(const std::string &appData) {
    std::error_code ignored;
    std::filesystem::create_directories(std::filesystem::u8path(appData), ignored);
    std::weak_ptr<WindowsNotificationCenter> weak = weak_from_this();
    schedule_ = std::make_unique<NotificationSchedule>(appData + "/notifications.json", hooks_.clock, [weak](const NotificationRequest &request) {
      if (auto self = weak.lock()) {
        self->show(request);
      }
    });
    // On the UI thread: Register makes the process the COM server a click on a toast calls, in the
    // registering thread's apartment, which only a thread that pumps messages answers.
    hooks_.runOnUiThread([weak] {
      if (auto self = weak.lock()) {
        self->registerApp();
      }
    });
    schedule_->start();
  }

  void registerApp() {
    std::weak_ptr<WindowsNotificationCenter> weak = weak_from_this();
    try {
      manager_ = toasts::AppNotificationManager::Default();
      // A click, on a thread of the toast's: answered on the UI thread.
      invoked_ = manager_.NotificationInvoked([weak](auto &&, const toasts::AppNotificationActivatedEventArgs &args) {
        auto arguments = args.Arguments();
        if (!arguments.HasKey(kIdentifier)) {
          return;
        }
        std::string identifier = winrt::to_string(arguments.Lookup(kIdentifier));
        if (auto self = weak.lock()) {
          self->hooks_.runOnUiThread([weak, identifier] {
            if (auto self = weak.lock()) {
              self->clicked(identifier);
            }
          });
        }
      });
      // Before Register, which hands the click that launched the app to the handler.
      manager_.Register();
      registered_ = true;
    } catch (const winrt::hresult_error &e) {
      std::fprintf(stderr, "[ngn] notifications: Windows refused the app's registration: %s\n", winrt::to_string(e.message()).c_str());
    }
  }

  bool canPost() override {
    return registered_ && manager_.Setting() == toasts::AppNotificationSetting::Enabled;
  }

  void authorization(std::function<void(NotificationAuthorization)> done) override {
    done(canPost() ? NotificationAuthorization::Authorized : NotificationAuthorization::Denied);
  }

  void requestAuthorization(std::function<void(NotificationAuthorization)> done) override {
    authorization(std::move(done));
  }

  void add(const NotificationRequest &request, std::function<void(std::optional<std::string>)> done) override {
    if (!schedule_->add(request)) {
      done("The notification schedule could not be saved");
      return;
    }
    done(std::nullopt);
  }

  void pending(std::function<void(std::vector<NotificationRequest>)> done) override {
    done(schedule_->pending());
  }

  void delivered(std::function<void(std::vector<std::pair<double, NotificationRequest>>)> done) override {
    done(schedule_->delivered());
  }

  void removePending(const std::vector<std::string> &identifiers) override {
    schedule_->removePending(identifiers);
  }

  void removeAllPending() override {
    schedule_->removeAllPending();
  }

  void removeDelivered(const std::vector<std::string> &identifiers) override {
    withdraw(schedule_->removeDelivered(identifiers));
  }

  void removeAllDelivered() override {
    withdraw(schedule_->removeAllDelivered());
  }

  std::optional<double> nextDate(const NotificationTrigger &trigger) override {
    return firstFireDate(trigger, nowMs());
  }

  int badge() override {
    return badge_;
  }

  void setBadge(int count) override {
    badge_ = count;
    if (hooks_.badge) {
      hooks_.runOnUiThread([badge = hooks_.badge, count] { badge(count); });
    }
  }

 private:
  // As the schedule's timer fires, on the UI thread.
  void show(const NotificationRequest &request) {
    if (request.badge) {
      setBadge(*request.badge);
    }
    auto shown = schedule_->deliveredOne(request.identifier);
    events_->received(shown ? shown->first : nowMs(), request);
    if (!registered_) {
      return;
    }
    try {
      toasts::Builder::AppNotificationBuilder builder;
      builder.AddArgument(kIdentifier, winrt::to_hstring(request.identifier));
      builder.AddText(winrt::to_hstring(request.title));
      if (!request.subtitle.empty()) {
        builder.AddText(winrt::to_hstring(request.subtitle));
      }
      if (!request.body.empty()) {
        builder.AddText(winrt::to_hstring(request.body));
      }
      if (request.sound.empty()) {
        builder.MuteAudio();
      }
      auto notification = builder.BuildNotification();
      // Its identifier as its tag, which a dismissal removes it by. A tag is at most 64 characters.
      notification.Tag(winrt::to_hstring(request.identifier.substr(0, 64)));
      manager_.Show(notification);
    } catch (const winrt::hresult_error &e) {
      std::fprintf(stderr, "[ngn] notifications: Windows did not show %s: %s\n", request.identifier.c_str(),
                   winrt::to_string(e.message()).c_str());
    }
  }

  void withdraw(const std::vector<std::string> &identifiers) {
    if (!registered_) {
      return;
    }
    for (const auto &identifier : identifiers) {
      manager_.RemoveByTagAsync(winrt::to_hstring(identifier.substr(0, 64)));
    }
  }

  void clicked(const std::string &identifier) {
    if (auto shown = schedule_->deliveredOne(identifier)) {
      events_->responded(shown->first, shown->second);
    }
    if (hooks_.raise) {
      hooks_.raise();
    }
  }

  std::shared_ptr<NotificationEvents> events_;
  NotificationHooks hooks_;
  std::unique_ptr<NotificationSchedule> schedule_;
  toasts::AppNotificationManager manager_{nullptr};
  winrt::event_token invoked_{};
  std::atomic<bool> registered_{false};
  std::atomic<int> badge_{0};
};

} // namespace

std::shared_ptr<NotificationCenter> makeNotificationCenter(const std::string &appData, std::shared_ptr<NotificationEvents> events,
                                                           NotificationHooks hooks) {
  auto center = std::make_shared<WindowsNotificationCenter>(std::move(events), std::move(hooks));
  center->start(appData);
  return center;
}

} // namespace ngn::winui
