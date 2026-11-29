// The pointer over a surface, to the core's input dispatcher: presses, moves, releases, leaving and
// the wheel, read on the surface's root with handled events too, so whichever XAML element is under
// the pointer the core's hit test decides where it lands, as the GTK backend's capture-phase
// controller hands it on.
#pragma once

#include "ngn/input.h"

#include <react/renderer/components/view/primitives.h>

#include <functional>
#include <memory>
#include <optional>

#undef GetCurrentTime
#include <winrt/Microsoft.UI.Xaml.Controls.h>
#include <winrt/Microsoft.UI.Xaml.Input.h>

namespace ngn::winui {

// What a secondary click on a surface shows before the core hears of it: the context menu of the
// view under it, drawn at the click. True when it showed one, and the click goes no further.
void setContextMenuShower(
    std::function<bool(const winrt::Microsoft::UI::Xaml::Controls::Canvas &surface, const PointerInput &input)> shower);

// The name of a host element that takes a press itself, such as a split view's divider: a press on
// it or in it never reaches the core, which would take the pointer from it.
constexpr const wchar_t *kOwnsPointer = L"ngn-owns-pointer";

class SurfaceInput {
 public:
  SurfaceInput(winrt::Microsoft::UI::Xaml::Controls::Canvas surface, ContainerId container, facebook::react::SurfaceId surfaceId, InputSink *sink);
  ~SurfaceInput();
  SurfaceInput(const SurfaceInput &) = delete;
  SurfaceInput &operator=(const SurfaceInput &) = delete;

  // The cursor the views under the pointer ask for, over this surface.
  void showCursor(facebook::react::Cursor cursor);

 private:
  PointerInput inputOf(const winrt::Microsoft::UI::Xaml::Input::PointerRoutedEventArgs &args) const;
  // A drag from another app over the surface, or dropped on it: its items read once, as it enters,
  // then each step asks the core whether a view under it takes them.
  winrt::fire_and_forget dragged(winrt::Microsoft::UI::Xaml::DragEventArgs args, bool dropping);
  // The drag left or was dropped: its items, and any read of them, are forgotten.
  void endDrag();
  void answerDrag(const winrt::Microsoft::UI::Xaml::DragEventArgs &args, bool dropping);
  PointerInput dragInput(const winrt::Microsoft::UI::Xaml::DragEventArgs &args) const;

  winrt::Microsoft::UI::Xaml::Controls::Canvas surface_;
  ContainerId container_;
  facebook::react::SurfaceId surfaceId_;
  InputSink *sink_;
  // The last press's time and place, for a double click's count.
  uint64_t lastPress_{0};
  facebook::react::Point lastPoint_{};
  int clicks_{0};
  winrt::Microsoft::UI::Xaml::Input::PointerEventHandler pressed_, moved_, released_, exited_, wheel_;
  // The drag's items once read, and whether they are being read.
  std::optional<DragItems> dragItems_;
  bool readingDrag_{false};
  // Counts the drags that ended, so a read begun in one is not taken for the next.
  uint64_t drag_{0};
  winrt::event_token dragEnter_{}, dragOver_{}, dragLeave_{}, drop_{};
  // Cleared as the input goes, which a read of a drag's items checks as it comes back.
  std::shared_ptr<bool> alive_ = std::make_shared<bool>(true);
};

} // namespace ngn::winui
