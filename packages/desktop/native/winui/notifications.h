// Local notifications on Windows (ngn/notifications.h): each a toast through the Windows App SDK's
// AppNotificationManager, which registers the app with Windows as the process starts, so an
// unpackaged app needs no installer. Windows has no scheduler for an unpackaged app's toasts, so
// triggers fire from the core's NotificationSchedule, kept in the app's data folder, while the app
// runs. A click on one is meant to raise the app and be the response the app hears, but does not
// reach it yet. There is no permission to ask for: Windows' settings decide whether a toast shows.
// No push, and no badge Windows draws for an app without a package: the count is kept for the app
// to read.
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
};

std::shared_ptr<NotificationCenter> makeNotificationCenter(const std::string &appData, std::shared_ptr<NotificationEvents> events,
                                                           NotificationHooks hooks);

} // namespace ngn::winui
