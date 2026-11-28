// The pointer over a surface, to the core's input dispatcher: presses, moves, releases, leaving and
// the wheel, read on the surface's root with handled events too, so whichever XAML element is under
// the pointer the core's hit test decides where it lands, as the GTK backend's capture-phase
// controller hands it on.
#pragma once

#include "ngn/input.h"

#include <react/renderer/components/view/primitives.h>

#include <functional>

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

  winrt::Microsoft::UI::Xaml::Controls::Canvas surface_;
  ContainerId container_;
  facebook::react::SurfaceId surfaceId_;
  InputSink *sink_;
  // The last press's time and place, for a double click's count.
  uint64_t lastPress_{0};
  facebook::react::Point lastPoint_{};
  int clicks_{0};
  winrt::Microsoft::UI::Xaml::Input::PointerEventHandler pressed_, moved_, released_, exited_, wheel_;
};

} // namespace ngn::winui
