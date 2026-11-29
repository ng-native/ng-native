#include "edit-commands.h"

#include <winrt/Microsoft.UI.Dispatching.h>
#include <winrt/Microsoft.UI.Xaml.Controls.Primitives.h>
#include <winrt/Microsoft.UI.Xaml.Controls.h>
#include <winrt/Microsoft.UI.Xaml.Input.h>
#include <winrt/Microsoft.UI.Xaml.Media.h>
#include <winrt/Windows.Foundation.h>

namespace ngn::winui {

namespace {

namespace xaml = winrt::Microsoft::UI::Xaml;
namespace controls = winrt::Microsoft::UI::Xaml::Controls;

// The text box being edited. Weak, so an unmounted one goes.
winrt::weak_ref<controls::TextBox> gEditing;

// Whether `element` is a part of the menu bar or of an open menu.
bool inMenu(xaml::DependencyObject element) {
  for (; element; element = xaml::Media::VisualTreeHelper::GetParent(element)) {
    // The popup a menu opens in takes the focus before and after its items, and an item that was
    // chosen is out of its menu by then.
    if (element.try_as<controls::MenuBar>() || element.try_as<controls::MenuFlyoutPresenter>() ||
        element.try_as<controls::MenuFlyoutItemBase>() || element.try_as<controls::Primitives::Popup>()) {
      return true;
    }
  }
  return false;
}

} // namespace

void watchEditing() {
  xaml::Input::FocusManager::GotFocus([](auto &&, const xaml::Input::FocusManagerGotFocusEventArgs &args) {
    auto element = args.NewFocusedElement();
    if (auto box = element.try_as<controls::TextBox>()) {
      gEditing = winrt::make_weak(box);
    } else if (element && !inMenu(element)) {
      gEditing = nullptr;
    }
  });
}

bool editText(MenuCommand command, const xaml::XamlRoot &root) {
  auto box = gEditing ? gEditing.get() : nullptr;
  if (!box || !root || !box.IsLoaded() || box.XamlRoot() != root) {
    return false;
  }
  switch (command) {
    case MenuCommand::Undo: box.Undo(); break;
    case MenuCommand::Redo: box.Redo(); break;
    case MenuCommand::Cut: box.CutSelectionToClipboard(); break;
    case MenuCommand::Copy: box.CopySelectionToClipboard(); break;
    case MenuCommand::Paste: box.PasteFromClipboard(); break;
    case MenuCommand::SelectAll: box.SelectAll(); break;
    case MenuCommand::Delete: box.SelectedText(L""); break;
    default: return false;
  }
  // Once the menu has closed, which gives the focus to the menu bar as it goes.
  box.DispatcherQueue().TryEnqueue(winrt::Microsoft::UI::Dispatching::DispatcherQueuePriority::Low, [weak = winrt::make_weak(box)] {
    if (auto editing = weak.get()) {
      editing.Focus(xaml::FocusState::Programmatic);
    }
  });
  return true;
}

} // namespace ngn::winui
