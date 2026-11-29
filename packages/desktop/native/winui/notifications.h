// Local notifications on Windows (ngn/notifications.h): each a toast through the Windows App SDK's
// AppNotificationManager, which registers the app with Windows as the process starts, so an
// unpackaged app needs no installer. Windows has no scheduler for an unpackaged app's toasts, so
// triggers fire from the core's NotificationSchedule, kept in the app's data folder, while the app
// runs. A click on one, as a banner or in the notification centre, raises the app and is the
// response the app hears. There is no permission to ask for: Windows' settings decide whether a
// toast shows.
// No push. Windows draws no badge for an app without a package, so the count is drawn over the
// taskbar buttons of the app's windows.
#pragma once

#include "ngn/notification-schedule.h"
#include "ngn/notifications.h"

#include <functional>
#include <memory>
#include <string>

namespace ngn::winui {

struct NotificationHooks {
  // The schedule's clock: now, and a timer on the UI thread.
  NotificationSchedule::Clock clock;
  // Runs a task on the UI thread, where a click is answered.
  std::function<void(std::function<void()>)> runOnUiThread;
  // Brings the app's window to the front.
  std::function<void()> raise;
  // Shows the app's badge count, on the UI thread.
  std::function<void(int)> badge;
};

std::shared_ptr<NotificationCenter> makeNotificationCenter(const std::string &appData, std::shared_ptr<NotificationEvents> events,
                                                           NotificationHooks hooks);

} // namespace ngn::winui
