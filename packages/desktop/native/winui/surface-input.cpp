#include "surface-input.h"

#include "ngn/file-system.h"
#include "ngn/input-dispatcher.h"

#include <winrt/Microsoft.UI.Input.h>
#include <winrt/Microsoft.UI.Xaml.Media.h>
#include <winrt/Windows.ApplicationModel.DataTransfer.DragDrop.h>
#include <winrt/Windows.ApplicationModel.DataTransfer.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Storage.h>

#include <windows.h>

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <filesystem>

namespace xaml = winrt::Microsoft::UI::Xaml;
namespace input = winrt::Microsoft::UI::Xaml::Input;
using facebook::react::Cursor;

namespace ngn::winui {

namespace {

// NGN_LOG_INPUT names a file each press is written to, for checking input by hand.
const char *const kLogInput = std::getenv("NGN_LOG_INPUT");

// A DOM `buttons` bitmask: primary 1, secondary 2, middle 4, back 8, forward 16.
// Whether `source`, or what holds it below `surface`, takes the press itself (kOwnsPointer).
bool ownedPress(winrt::Windows::Foundation::IInspectable source, const xaml::DependencyObject &surface) {
  for (auto at = source.try_as<xaml::DependencyObject>(); at && at != surface; at = xaml::Media::VisualTreeHelper::GetParent(at)) {
    if (auto element = at.try_as<xaml::FrameworkElement>(); element && element.Name() == kOwnsPointer) {
      return true;
    }
  }
  return false;
}

int buttonsOf(const winrt::Microsoft::UI::Input::PointerPointProperties &p) {
  return (p.IsLeftButtonPressed() ? 1 : 0) | (p.IsRightButtonPressed() ? 2 : 0) | (p.IsMiddleButtonPressed() ? 4 : 0) |
      (p.IsXButton1Pressed() ? 8 : 0) | (p.IsXButton2Pressed() ? 16 : 0);
}

std::function<bool(const xaml::Controls::Canvas &, const PointerInput &)> &contextMenuShower() {
  static std::function<bool(const xaml::Controls::Canvas &, const PointerInput &)> shower;
  return shower;
}

// Windows' system cursor nearest to a CSS cursor; nothing for `auto`, which keeps the arrow. Windows
// has no grab, zoom, cell or alias cursors: the nearest it has, as browsers on Windows draw them
// when they have no cursor file of their own.
std::optional<winrt::Microsoft::UI::Input::InputSystemCursorShape> shapeOf(Cursor cursor) {
  using Shape = winrt::Microsoft::UI::Input::InputSystemCursorShape;
  switch (cursor) {
    case Cursor::Auto: return std::nullopt;
    case Cursor::Default:
    case Cursor::Alias:
    case Cursor::Copy:
    case Cursor::ContextMenu:
    case Cursor::ZoomIn:
    case Cursor::ZoomOut: return Shape::Arrow;
    case Cursor::Pointer:
    case Cursor::Url: return Shape::Hand;
    case Cursor::Text: return Shape::IBeam;
    case Cursor::Crosshair:
    case Cursor::Cell: return Shape::Cross;
    case Cursor::Help: return Shape::Help;
    case Cursor::Wait: return Shape::Wait;
    case Cursor::Progress: return Shape::AppStarting;
    case Cursor::Move:
    case Cursor::AllScroll:
    case Cursor::Grab:
    case Cursor::Grabbing: return Shape::SizeAll;
    case Cursor::NotAllowed:
    case Cursor::NoDrop: return Shape::UniversalNo;
    case Cursor::EResize:
    case Cursor::WResize:
    case Cursor::EWResize:
    case Cursor::ColResize: return Shape::SizeWestEast;
    case Cursor::NResize:
    case Cursor::SResize:
    case Cursor::NSResize:
    case Cursor::RowResize: return Shape::SizeNorthSouth;
    case Cursor::NEResize:
    case Cursor::SWResize:
    case Cursor::NESWResize: return Shape::SizeNortheastSouthwest;
    case Cursor::NWResize:
    case Cursor::SEResize:
    case Cursor::NWSEResize: return Shape::SizeNorthwestSoutheast;
    // Windows has no hidden system cursor: the arrow stays.
    case Cursor::None: return std::nullopt;
  }
  return std::nullopt;
}

} // namespace

void SurfaceInput::showCursor(Cursor cursor) {
  // ProtectedCursor is for a control's own class; the protected interface reaches it on any
  // element, as a subclass would.
  auto element = surface_.as<xaml::IUIElementProtected>();
  auto shape = shapeOf(cursor);
  element.ProtectedCursor(shape ? winrt::Microsoft::UI::Input::InputSystemCursor::Create(*shape) : nullptr);
}

void setContextMenuShower(std::function<bool(const xaml::Controls::Canvas &surface, const PointerInput &input)> shower) {
  contextMenuShower() = std::move(shower);
}

SurfaceInput::SurfaceInput(
    winrt::Microsoft::UI::Xaml::Controls::Canvas surface,
    ContainerId container,
    facebook::react::SurfaceId surfaceId,
    InputSink *sink)
    : surface_(std::move(surface)), container_(container), surfaceId_(surfaceId), sink_(sink) {
  pressed_ = [this](auto &&, const input::PointerRoutedEventArgs &args) {
    if (ownedPress(args.OriginalSource(), surface_)) {
      return;
    }
    auto in = inputOf(args);
    // A double click: a press within the system's double-click time and distance of the last.
    uint64_t now = GetTickCount64();
    double reach = GetSystemMetrics(SM_CXDOUBLECLK) / 2.0;
    bool again = now - lastPress_ <= GetDoubleClickTime() && std::abs(in.point.x - lastPoint_.x) <= reach &&
        std::abs(in.point.y - lastPoint_.y) <= reach;
    clicks_ = again ? clicks_ + 1 : 1;
    lastPress_ = now;
    lastPoint_ = in.point;
    in.clickCount = clicks_;
    if ((in.buttons & 2) &&
        ((contextMenuShower() && contextMenuShower()(surface_, in)) || sink_->contextMenu(in))) {
      return;
    }
    surface_.CapturePointer(args.Pointer());
    if (kLogInput) {
      if (FILE *log = std::fopen(kLogInput, "a")) {
        std::fprintf(log, "press %d at %.1f,%.1f buttons %d\n", container_, in.point.x, in.point.y, in.buttons);
        std::fclose(log);
      }
    }
    sink_->pointerDown(in);
  };
  moved_ = [this](auto &&, const input::PointerRoutedEventArgs &args) { sink_->pointerMove(inputOf(args)); };
  released_ = [this](auto &&, const input::PointerRoutedEventArgs &args) {
    sink_->pointerUp(inputOf(args));
    if (kLogInput) {
      if (FILE *log = std::fopen(kLogInput, "a")) {
        std::fprintf(log, "release; under the pointer:");
        if (auto *dispatcher = dynamic_cast<InputDispatcher *>(sink_)) {
          for (auto tag : dispatcher->hovered(surfaceId_)) {
            std::fprintf(log, " %d", tag);
          }
        }
        std::fprintf(log, "\n");
        std::fclose(log);
      }
    }
    surface_.ReleasePointerCapture(args.Pointer());
  };
  exited_ = [this](auto &&, const input::PointerRoutedEventArgs &args) { sink_->pointerLeave(surfaceId_, inputOf(args)); };
  wheel_ = [this](auto &&, const input::PointerRoutedEventArgs &args) {
    auto point = args.GetCurrentPoint(surface_);
    auto properties = point.Properties();
    // A notch is 120: a line of 40 pixels, as the DOM reports a Windows wheel in pixels.
    double delta = -properties.MouseWheelDelta() / 120.0 * 40;
    WheelDelta wheel;
    wheel.mode = 0;
    if (properties.IsHorizontalMouseWheel()) {
      wheel.x = -delta;
    } else {
      wheel.y = delta;
    }
    sink_->wheel(inputOf(args), wheel);
  };
  surface_.AddHandler(xaml::UIElement::PointerPressedEvent(), winrt::box_value(pressed_), true);
  surface_.AddHandler(xaml::UIElement::PointerMovedEvent(), winrt::box_value(moved_), true);
  surface_.AddHandler(xaml::UIElement::PointerReleasedEvent(), winrt::box_value(released_), true);
  surface_.AddHandler(xaml::UIElement::PointerExitedEvent(), winrt::box_value(exited_), true);
  surface_.AddHandler(xaml::UIElement::PointerWheelChangedEvent(), winrt::box_value(wheel_), true);
  surface_.AllowDrop(true);
  dragEnter_ = surface_.DragEnter([this](auto &&, const xaml::DragEventArgs &args) { dragged(args, false); });
  dragOver_ = surface_.DragOver([this](auto &&, const xaml::DragEventArgs &args) { dragged(args, false); });
  dragLeave_ = surface_.DragLeave([this](auto &&, auto &&) {
    endDrag();
    sink_->dragExit(container_);
  });
  drop_ = surface_.Drop([this](auto &&, const xaml::DragEventArgs &args) { dragged(args, true); });
}

SurfaceInput::~SurfaceInput() {
  *alive_ = false;
  surface_.DragEnter(dragEnter_);
  surface_.DragOver(dragOver_);
  surface_.DragLeave(dragLeave_);
  surface_.Drop(drop_);
  surface_.RemoveHandler(xaml::UIElement::PointerPressedEvent(), winrt::box_value(pressed_));
  surface_.RemoveHandler(xaml::UIElement::PointerMovedEvent(), winrt::box_value(moved_));
  surface_.RemoveHandler(xaml::UIElement::PointerReleasedEvent(), winrt::box_value(released_));
  surface_.RemoveHandler(xaml::UIElement::PointerExitedEvent(), winrt::box_value(exited_));
  surface_.RemoveHandler(xaml::UIElement::PointerWheelChangedEvent(), winrt::box_value(wheel_));
}

winrt::fire_and_forget SurfaceInput::dragged(xaml::DragEventArgs args, bool dropping) {
  namespace transfer = winrt::Windows::ApplicationModel::DataTransfer;
  args.Handled(true);
  if (dragItems_) {
    answerDrag(args, dropping);
    co_return;
  }
  if (readingDrag_) {
    // Its items are still being read: nothing is taken yet, and a drop now ends the drag untaken.
    args.AcceptedOperation(transfer::DataPackageOperation::None);
    if (dropping) {
      endDrag();
    }
    co_return;
  }
  readingDrag_ = true;
  uint64_t drag = drag_;
  auto alive = alive_;
  auto deferral = args.GetDeferral();
  std::vector<std::string> urls;
  std::optional<std::string> text;
  try {
    auto view = args.DataView();
    if (view.Contains(transfer::StandardDataFormats::StorageItems())) {
      for (const auto &item : co_await view.GetStorageItemsAsync()) {
        if (!item.Path().empty()) {
          urls.push_back(fileUri(pathText(std::filesystem::path(item.Path().c_str()))));
        }
      }
    }
    if (view.Contains(transfer::StandardDataFormats::WebLink())) {
      urls.push_back(winrt::to_string((co_await view.GetWebLinkAsync()).AbsoluteUri()));
    }
    if (view.Contains(transfer::StandardDataFormats::Text())) {
      text = winrt::to_string(co_await view.GetTextAsync());
    }
  } catch (const winrt::hresult_error &) {
    // What could not be read is left out.
  }
  // Unless the drag left, or the surface went, while its items were read: they are not the next one's.
  if (*alive && drag == drag_) {
    readingDrag_ = false;
    dragItems_ = dragItems(urls, text);
    answerDrag(args, dropping);
  } else {
    args.AcceptedOperation(transfer::DataPackageOperation::None);
  }
  deferral.Complete();
}

void SurfaceInput::endDrag() {
  ++drag_;
  readingDrag_ = false;
  dragItems_.reset();
}

void SurfaceInput::answerDrag(const xaml::DragEventArgs &args, bool dropping) {
  namespace transfer = winrt::Windows::ApplicationModel::DataTransfer;
  auto in = dragInput(args);
  bool taken = dropping ? sink_->drop(in, *dragItems_) : sink_->dragOver(in, *dragItems_);
  args.AcceptedOperation(taken ? transfer::DataPackageOperation::Copy : transfer::DataPackageOperation::None);
  if (dropping) {
    endDrag();
  }
}

PointerInput SurfaceInput::dragInput(const xaml::DragEventArgs &args) const {
  auto position = args.GetPosition(surface_);
  PointerInput in;
  in.container = container_;
  in.point = {static_cast<facebook::react::Float>(position.X), static_cast<facebook::react::Float>(position.Y)};
  POINT screen{};
  GetCursorPos(&screen);
  double scale = surface_.XamlRoot() ? surface_.XamlRoot().RasterizationScale() : 1.0;
  in.screenPoint = {static_cast<facebook::react::Float>(screen.x / scale), static_cast<facebook::react::Float>(screen.y / scale)};
  in.timestamp = static_cast<double>(GetTickCount64()) / 1000;
  return in;
}

PointerInput SurfaceInput::inputOf(const input::PointerRoutedEventArgs &args) const {
  auto point = args.GetCurrentPoint(surface_);
  auto position = point.Position();
  PointerInput in;
  in.container = container_;
  in.point = {static_cast<facebook::react::Float>(position.X), static_cast<facebook::react::Float>(position.Y)};
  POINT screen{};
  GetCursorPos(&screen);
  double scale = surface_.XamlRoot() ? surface_.XamlRoot().RasterizationScale() : 1.0;
  in.screenPoint = {static_cast<facebook::react::Float>(screen.x / scale), static_cast<facebook::react::Float>(screen.y / scale)};
  auto properties = point.Properties();
  in.buttons = buttonsOf(properties);
  in.pressure = properties.Pressure();
  // Microseconds since the system started, as the pointer stamps it.
  in.timestamp = static_cast<double>(point.Timestamp()) / 1e6;
  return in;
}

} // namespace ngn::winui
