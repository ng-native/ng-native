// Edit's commands (Undo, Cut, Paste and the rest) on the text box being edited. Opening a menu takes
// the focus from that box before an item is chosen, so the box last focused is remembered while the
// focus is in a menu, and forgotten once anything else takes it.
#pragma once

#include "ngn/default-menu.h"

#undef GetCurrentTime
#include <winrt/Microsoft.UI.Xaml.h>

namespace ngn::winui {

// Starts following the focus. Once, on the UI thread, as the app launches.
void watchEditing();

// Runs Edit's `command` on the text box being edited in `root`'s window, and gives it the focus
// back. False for any other command, or when no text box there is being edited.
bool editText(MenuCommand command, const winrt::Microsoft::UI::Xaml::XamlRoot &root);

} // namespace ngn::winui
