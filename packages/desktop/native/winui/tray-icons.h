// The tray on Windows (tray-and-dock.h's TrayBackend): each `<tray-icon>` an icon in the taskbar's
// notification area, through Shell_NotifyIcon, owned by a hidden window of the host's that takes
// its clicks. A click on an icon with a menu, or a right-click, opens the menu as a Win32 popup
// menu, as the notification area's own icons do; a click on one without presses it.
//
// The icon is its SVG icon drawn in the taskbar's text colour (white on a dark taskbar, black on a
// light one), else the app's own icon (app.ico beside the executable, else the executable's). An
// SF Symbol or an image asset has no Windows equivalent here and leaves the app's icon. The tooltip
// is the icon's tooltip, else its title. When Explorer restarts, every icon is added again.
#pragma once

#include "ngn/tray-and-dock.h"

#include <functional>
#include <memory>
#include <string>

namespace ngn::winui {

struct TrayEvents {
  // Runs a task on the UI thread, which owns the icons' window.
  std::function<void(std::function<void()>)> runOnUiThread;
  // A click on an icon with no menu.
  std::function<void(const std::string &icon)> press;
  // An item of an icon's menu chosen, by the app's id for it.
  std::function<void(const std::string &icon, const std::string &id)> menuSelect;
  // An item with the OS's command chosen (a `menuRole` such as quit), which the host runs.
  std::function<void(MenuCommand command)> command;
};

class NotifyIconTray : public TrayBackend {
 public:
  // Takes every icon away, as the app quits: one left behind stays until the pointer passes it.
  virtual void removeAll() = 0;
};

std::shared_ptr<NotifyIconTray> makeNotifyIconTray(TrayEvents events);

} // namespace ngn::winui
