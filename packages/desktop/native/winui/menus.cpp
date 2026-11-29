#include "menus.h"

#include <winrt/Microsoft.UI.Xaml.Controls.Primitives.h>
#include <winrt/Microsoft.UI.Xaml.Input.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.System.h>

#include <cctype>

namespace xaml = winrt::Microsoft::UI::Xaml;
namespace controls = winrt::Microsoft::UI::Xaml::Controls;
using winrt::Windows::System::VirtualKey;
using winrt::Windows::System::VirtualKeyModifiers;

namespace ngn::winui {

namespace {

// A shortcut's key as Windows names it: a letter or digit, a named key, or none.
std::optional<VirtualKey> keyOf(const std::string &key) {
  if (key.size() == 1) {
    char c = static_cast<char>(std::toupper(static_cast<unsigned char>(key[0])));
    if ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) {
      return static_cast<VirtualKey>(c);
    }
    switch (c) {
      case ',': return static_cast<VirtualKey>(0xBC);
      case '.': return static_cast<VirtualKey>(0xBE);
      case '/': return static_cast<VirtualKey>(0xBF);
      case '-': return static_cast<VirtualKey>(0xBD);
      case '=': return static_cast<VirtualKey>(0xBB);
      default: return std::nullopt;
    }
  }
  static const std::map<std::string, VirtualKey> named{
      {"Enter", VirtualKey::Enter}, {"Escape", VirtualKey::Escape}, {"Backspace", VirtualKey::Back},
      {"Delete", VirtualKey::Delete}, {"Tab", VirtualKey::Tab}, {"ArrowLeft", VirtualKey::Left},
      {"ArrowRight", VirtualKey::Right}, {"ArrowUp", VirtualKey::Up}, {"ArrowDown", VirtualKey::Down},
      {"F1", VirtualKey::F1}, {"F5", VirtualKey::F5}, {"F9", VirtualKey::F9}, {"F11", VirtualKey::F11},
  };
  auto it = named.find(key);
  return it == named.end() ? std::nullopt : std::optional<VirtualKey>(it->second);
}

VirtualKeyModifiers modifiersOf(unsigned modifiers) {
  auto out = VirtualKeyModifiers::None;
  // Command, the web's meta, is the Windows key, which apps leave to Windows: read as Control.
  if (modifiers & (MenuModifier::Control | MenuModifier::Command)) {
    out = out | VirtualKeyModifiers::Control;
  }
  if (modifiers & MenuModifier::Shift) {
    out = out | VirtualKeyModifiers::Shift;
  }
  if (modifiers & MenuModifier::Option) {
    out = out | VirtualKeyModifiers::Menu;
  }
  return out;
}

void addItems(
    winrt::Windows::Foundation::Collections::IVector<controls::MenuFlyoutItemBase> into,
    const std::vector<MenuItem> &items,
    const std::function<void(const MenuItem &)> &choose) {
  for (const auto &item : items) {
    if (item.separator) {
      into.Append(controls::MenuFlyoutSeparator());
      continue;
    }
    if (!item.items.empty()) {
      controls::MenuFlyoutSubItem sub;
      sub.Text(winrt::to_hstring(item.title));
      addItems(sub.Items(), item.items, choose);
      into.Append(sub);
      continue;
    }
    controls::MenuFlyoutItem entry{nullptr};
    if (item.checked) {
      controls::ToggleMenuFlyoutItem toggle;
      toggle.IsChecked(true);
      entry = toggle;
    } else {
      entry = controls::MenuFlyoutItem();
    }
    entry.Text(winrt::to_hstring(item.title));
    entry.IsEnabled(!item.disabled);
    if (auto key = keyOf(item.key)) {
      xaml::Input::KeyboardAccelerator accelerator;
      accelerator.Key(*key);
      accelerator.Modifiers(modifiersOf(item.modifiers));
      entry.KeyboardAccelerators().Append(accelerator);
    }
    entry.Click([choose, item](auto &&, auto &&) { choose(item); });
    into.Append(entry);
  }
}

} // namespace

void showMenu(
    const xaml::UIElement &target,
    std::optional<std::pair<double, double>> at,
    const std::vector<MenuItem> &items,
    std::function<void(const MenuItem &)> chosen) {
  if (items.empty() || !target.XamlRoot()) {
    return;
  }
  controls::MenuFlyout flyout;
  addItems(flyout.Items(), items, chosen);
  controls::Primitives::FlyoutShowOptions options;
  options.Placement(controls::Primitives::FlyoutPlacementMode::BottomEdgeAlignedLeft);
  if (at) {
    options.Position(winrt::Windows::Foundation::Point{static_cast<float>(at->first), static_cast<float>(at->second)});
  }
  flyout.ShowAt(target, options);
}

WinuiMenus::WinuiMenus(std::function<void(std::function<void()>)> runOnUiThread, std::function<void(const MenuItem &, SurfaceId)> chosen)
    : runOnUiThread_(std::move(runOnUiThread)), chosen_(std::move(chosen)) {}

controls::MenuBar WinuiMenus::barFor(SurfaceId surface) {
  controls::MenuBar bar;
  bars_[surface] = bar;
  fill(surface, bar);
  return bar;
}

void WinuiMenus::forget(SurfaceId surface) {
  bars_.erase(surface);
}

void WinuiMenus::setMenuBar(std::vector<MenuItem> bar) {
  {
    std::lock_guard lock(mutex_);
    items_ = std::move(bar);
  }
  runOnUiThread_([this] {
    for (auto &[surface, bar] : bars_) {
      fill(surface, bar);
    }
  });
}

void WinuiMenus::fill(SurfaceId surface, controls::MenuBar bar) {
  std::vector<MenuItem> items;
  {
    std::lock_guard lock(mutex_);
    items = items_;
  }
  bar.Items().Clear();
  for (const auto &group : items) {
    if (group.items.empty()) {
      continue;
    }
    controls::MenuBarItem menu;
    menu.Title(winrt::to_hstring(group.title));
    addItems(menu.Items(), group.items, [this, surface](const MenuItem &item) { chosen_(item, surface); });
    bar.Items().Append(menu);
  }
  // A bar with no menus takes no room.
  bar.Visibility(bar.Items().Size() == 0 ? xaml::Visibility::Collapsed : xaml::Visibility::Visible);
}

} // namespace ngn::winui
