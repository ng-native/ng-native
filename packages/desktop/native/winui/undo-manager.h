// The app's undo stack on Windows (the core's undo.h): the core's UndoStacks, kept on the UI
// thread whichever thread asks, as GTK's is. Edit > Undo and Redo reach it when no text box has
// the focus; a focused one keeps its own history.
#pragma once

#include "ngn/undo.h"

#include <functional>
#include <memory>

namespace ngn::winui {

// `onUiThread` says whether the caller is on the UI thread; `runOnUiThread` queues a task there.
std::shared_ptr<UndoManager> makeUndoManager(std::function<bool()> onUiThread, std::function<void(std::function<void()>)> runOnUiThread);

} // namespace ngn::winui
