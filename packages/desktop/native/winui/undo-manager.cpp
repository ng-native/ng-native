#include "undo-manager.h"

namespace ngn::winui {

namespace {

class WindowsUndo final : public UndoManager {
 public:
  WindowsUndo(std::function<bool()> onUiThread, std::function<void(std::function<void()>)> runOnUiThread)
      : onUiThread_(std::move(onUiThread)), runOnUiThread_(std::move(runOnUiThread)) {}

  void registerAction(const std::string &label, std::function<void()> action) override {
    auto record = [stacks = stacks_, label, action = std::move(action)]() mutable { stacks->registerAction(label, std::move(action)); };
    // Inline on the UI thread: an undo registers its redo while it runs, and a queued registration
    // would find undoing() false by then.
    if (onUiThread_()) {
      record();
      return;
    }
    runOnUiThread_(std::move(record));
  }
  bool undoing() const override {
    return stacks_->undoing();
  }
  void undo() override {
    runOnUiThread_([stacks = stacks_] { stacks->undo(); });
  }
  void redo() override {
    runOnUiThread_([stacks = stacks_] { stacks->redo(); });
  }
  void clear() override {
    runOnUiThread_([stacks = stacks_] { stacks->clear(); });
  }

 private:
  std::function<bool()> onUiThread_;
  std::function<void(std::function<void()>)> runOnUiThread_;
  std::shared_ptr<UndoStacks> stacks_ = std::make_shared<UndoStacks>();
};

} // namespace

std::shared_ptr<UndoManager> makeUndoManager(std::function<bool()> onUiThread, std::function<void(std::function<void()>)> runOnUiThread) {
  return std::make_shared<WindowsUndo>(std::move(onUiThread), std::move(runOnUiThread));
}

} // namespace ngn::winui
