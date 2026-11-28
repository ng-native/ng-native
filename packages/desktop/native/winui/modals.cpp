#include "modals.h"

#include "winui-backend.h"

#include "ngn/header-bar.h"
#include "ngn/split-view.h"

#include <react/renderer/components/FBReactNativeSpec/EventEmitters.h>
#include <react/renderer/components/modal/ModalHostViewState.h>
#include <react/renderer/components/view/ViewProps.h>
#include <react/renderer/core/ConcreteState.h>
#include <react/renderer/core/RawEvent.h>

#include <winrt/Microsoft.UI.Xaml.Automation.h>
#include <winrt/Microsoft.UI.Xaml.Controls.Primitives.h>
#include <winrt/Microsoft.UI.Xaml.Input.h>
#include <winrt/Microsoft.UI.Xaml.Media.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.System.h>
#include <winrt/Windows.UI.Text.h>
#include <winrt/Windows.UI.Xaml.Interop.h>
#include <winrt/Windows.UI.h>

#include <algorithm>
#include <cmath>

using namespace facebook::react;
namespace xaml = winrt::Microsoft::UI::Xaml;
namespace controls = winrt::Microsoft::UI::Xaml::Controls;
namespace media = winrt::Microsoft::UI::Xaml::Media;
using winrt::Windows::System::VirtualKey;

namespace ngn::winui {

namespace {

// A theme resource of the app's, or `fallback` where the theme has none.
media::Brush themeBrush(const wchar_t *key, winrt::Windows::UI::Color fallback) {
  try {
    return xaml::Application::Current().Resources().Lookup(winrt::box_value(key)).as<media::Brush>();
  } catch (...) {
    return media::SolidColorBrush(fallback);
  }
}

const ViewData *headerConfigOf(WinuiBackend &backend, Tag screen) {
  ViewData *d = backend.data(screen);
  if (!d) {
    return nullptr;
  }
  for (Tag child : d->children) {
    if (ViewData *c = backend.data(child); c && c->component == "RNSScreenStackHeaderConfig") {
      return c;
    }
  }
  return nullptr;
}

// A key anywhere in the window: XAML's accelerators are global to their root unless scoped.
void onKey(xaml::UIElement element, VirtualKey key, std::function<bool()> fn) {
  xaml::Input::KeyboardAccelerator accelerator;
  accelerator.Key(key);
  accelerator.Invoked([fn = std::move(fn)](auto &&, const xaml::Input::KeyboardAcceleratorInvokedEventArgs &args) {
    args.Handled(fn());
  });
  element.KeyboardAccelerators().Append(accelerator);
  // Not the key's name in a tooltip over the presentation, which XAML shows for an accelerator.
  element.KeyboardAcceleratorPlacementMode(xaml::Input::KeyboardAcceleratorPlacementMode::Hidden);
}

} // namespace

Modals::~Modals() {
  while (!presented_.empty()) {
    dismiss(presented_.begin()->first);
  }
}

void Modals::mounted(SurfaceId surfaceId, Tag tag) {
  if (!presented_.count(tag)) {
    pending_.insert({surfaceId, tag});
  }
}

void Modals::setPresented(SurfaceId surfaceId, Tag screen, bool presented) {
  if (presented) {
    mounted(surfaceId, screen);
  } else {
    unmounted(screen);
  }
}

void Modals::unmounted(Tag tag) {
  for (auto it = pending_.begin(); it != pending_.end();) {
    it = it->second == tag ? pending_.erase(it) : std::next(it);
  }
  dismiss(tag);
}

void Modals::surfaceRemoved(SurfaceId surfaceId) {
  for (auto it = pending_.begin(); it != pending_.end();) {
    it = it->first == surfaceId ? pending_.erase(it) : std::next(it);
  }
  std::vector<Tag> gone;
  for (const auto &[tag, p] : presented_) {
    if (p.surfaceId == surfaceId) {
      gone.push_back(tag);
    }
  }
  for (Tag tag : gone) {
    dismiss(tag);
  }
}

void Modals::settle() {
  auto pending = std::move(pending_);
  pending_.clear();
  for (auto [surfaceId, tag] : pending) {
    present(surfaceId, tag);
  }
  for (auto &[tag, p] : presented_) {
    dress(tag, p);
    fit(tag, p);
  }
}

Tag Modals::frontOf(SurfaceId surfaceId) const {
  const std::pair<const Tag, Presented> *front = nullptr;
  for (const auto &entry : presented_) {
    if (entry.second.surfaceId == surfaceId && (!front || entry.second.order > front->second.order)) {
      front = &entry;
    }
  }
  return front ? front->first : 0;
}

void Modals::press(Tag tag, const std::string &buttonId) {
  if (const ViewData *config = headerConfigOf(backend_, tag); config && config->emitter) {
    config->emitter->dispatchEvent(
        "pressHeaderBarButtonItem", folly::dynamic::object("buttonId", buttonId), RawEvent::Category::Discrete);
  }
}

void Modals::requestClose(Tag tag) {
  auto it = presented_.find(tag);
  if (it == presented_.end()) {
    return;
  }
  if (it->second.screen) {
    // A sheet's Cancel takes Escape; otherwise the screen is dismissed natively, and the router follows.
    for (const auto &button : it->second.chrome.buttons) {
      if (button.cancel && !button.disabled) {
        press(tag, button.id);
        return;
      }
    }
    if (const ViewData *d = backend_.data(tag); d && d->emitter) {
      d->emitter->dispatchEvent("dismissed", folly::dynamic::object("dismissCount", 1), RawEvent::Category::Discrete);
    }
    return;
  }
  if (const ViewData *d = backend_.data(tag)) {
    if (auto emitter = std::dynamic_pointer_cast<const ModalHostViewEventEmitter>(d->emitter)) {
      emitter->onRequestClose({});
    }
  }
}

bool Modals::pressDefault(Tag tag) {
  auto it = presented_.find(tag);
  if (it == presented_.end()) {
    return false;
  }
  for (const auto &button : it->second.chrome.buttons) {
    if (button.isDefault && !button.disabled) {
      press(tag, button.id);
      return true;
    }
  }
  return false;
}

void Modals::present(SurfaceId surfaceId, Tag tag) {
  ViewData *d = backend_.data(tag);
  auto grid = windowGrid ? windowGrid(surfaceId) : nullptr;
  if (!d || !d->props || !grid || presented_.count(tag)) {
    return;
  }
  Presented p{.surfaceId = surfaceId, .screen = d->component == "RNSScreen", .order = ++presentations_};
  Tag anchor = 0;
  if (p.screen) {
    p.presentation = screenPresentation(*d->props).value_or(ModalPresentation::Sheet);
    if (const auto *props = dynamic_cast<const ScreenProps *>(d->props.get())) {
      anchor = props->anchor;
    }
  } else if (const auto *props = dynamic_cast<const DesktopModalProps *>(d->props.get())) {
    p.presentation = modalPresentation(*props);
    anchor = props->anchor;
  }
  // A popover points at its anchor; one with no anchor on screen is a sheet, as on macOS.
  ViewData *anchorView = anchor ? backend_.data(anchor) : nullptr;
  bool anchorShown = anchorView && anchorView->element && anchorView->element.XamlRoot() &&
      anchorView->element.Visibility() == xaml::Visibility::Visible;
  if (anchorShown) {
    p.presentation = ModalPresentation::Popover;
  } else if (p.presentation == ModalPresentation::Popover) {
    p.presentation = ModalPresentation::Sheet;
  }
  p.slot = controls::Canvas();
  p.slot.Background(media::SolidColorBrush(winrt::Windows::UI::Colors::Transparent()));
  // The content drawn past the slot's edge stays inside the card.
  media::RectangleGeometry clip;
  p.slot.Clip(clip);
  backend_.hostView(tag, p.slot);
  auto weak = this;
  if (p.presentation == ModalPresentation::Popover) {
    p.flyout = controls::Flyout();
    p.flyout.Content(p.slot);
    p.hiding = std::make_shared<bool>(false);
    // The flyout's own padding and minimum size would leave the content off its laid-out place.
    xaml::Style style(winrt::xaml_typename<controls::FlyoutPresenter>());
    style.Setters().Append(xaml::Setter(controls::Control::PaddingProperty(), winrt::box_value(xaml::ThicknessHelper::FromUniformLength(0))));
    style.Setters().Append(xaml::Setter(xaml::FrameworkElement::MinWidthProperty(), winrt::box_value(0.0)));
    style.Setters().Append(xaml::Setter(xaml::FrameworkElement::MinHeightProperty(), winrt::box_value(0.0)));
    style.Setters().Append(xaml::Setter(xaml::FrameworkElement::MaxWidthProperty(), winrt::box_value(10000.0)));
    style.Setters().Append(xaml::Setter(xaml::FrameworkElement::MaxHeightProperty(), winrt::box_value(10000.0)));
    p.flyout.FlyoutPresenterStyle(style);
    // A click outside or Escape: the app decides, and the flyout stays until it unmounts the modal.
    p.flyout.Closing([weak, tag, hiding = p.hiding](auto &&, const controls::Primitives::FlyoutBaseClosingEventArgs &args) {
      if (*hiding) {
        return;
      }
      args.Cancel(true);
      weak->requestClose(tag);
    });
  } else if (p.presentation == ModalPresentation::Sheet) {
    // A card in the middle of a dimmed window, the header row and content both: the window holds
    // still behind it, as behind a sheet on macOS.
    controls::Grid backdrop;
    backdrop.Background(media::SolidColorBrush(winrt::Windows::UI::ColorHelper::FromArgb(0x4d, 0, 0, 0)));
    p.card = controls::Grid();
    controls::RowDefinition headerRow;
    headerRow.Height(xaml::GridLengthHelper::Auto());
    p.card.RowDefinitions().Append(headerRow);
    p.card.RowDefinitions().Append(controls::RowDefinition());
    p.card.HorizontalAlignment(xaml::HorizontalAlignment::Center);
    p.card.VerticalAlignment(xaml::VerticalAlignment::Center);
    p.card.CornerRadius(xaml::CornerRadiusHelper::FromUniformRadius(8));
    p.card.Background(themeBrush(L"SolidBackgroundFillColorBaseBrush", winrt::Windows::UI::Colors::White()));
    p.card.BorderBrush(themeBrush(L"SurfaceStrokeColorDefaultBrush", winrt::Windows::UI::ColorHelper::FromArgb(0x66, 0x75, 0x75, 0x75)));
    p.card.BorderThickness(xaml::ThicknessHelper::FromUniformLength(1));
    controls::Grid::SetRow(p.slot, 1);
    p.card.Children().Append(p.slot);
    backdrop.Children().Append(p.card);
    controls::Grid::SetRow(backdrop, 1);
    controls::Grid::SetRowSpan(backdrop, 2);
    p.layer = backdrop;
  } else {
    // A cover fills the content below the header row.
    controls::Grid cover;
    cover.Background(themeBrush(L"SolidBackgroundFillColorBaseBrush", winrt::Windows::UI::Colors::White()));
    cover.Children().Append(p.slot);
    controls::Grid::SetRow(cover, 2);
    p.layer = cover;
  }
  xaml::UIElement keys = p.layer ? p.layer.as<xaml::UIElement>() : p.slot.as<xaml::UIElement>();
  // Whichever presentation's accelerator runs, the one in front takes the key.
  onKey(keys, VirtualKey::Escape, [weak, surfaceId] {
    if (Tag front = weak->frontOf(surfaceId)) {
      weak->requestClose(front);
      return true;
    }
    return false;
  });
  onKey(keys, VirtualKey::Enter, [weak, surfaceId] {
    Tag front = weak->frontOf(surfaceId);
    return front && weak->pressDefault(front);
  });
  if (p.layer) {
    grid.Children().Append(p.layer);
  }
  auto &presented = presented_[tag] = p;
  dress(tag, presented);
  fit(tag, presented);
  if (presented.flyout) {
    presented.flyout.ShowAt(anchorView->element);
  }
  if (auto emitter = std::dynamic_pointer_cast<const ModalHostViewEventEmitter>(d->emitter)) {
    emitter->onShow({});
  }
}

void Modals::dress(Tag tag, Presented &p) {
  const ViewData *config = p.screen ? headerConfigOf(backend_, tag) : nullptr;
  auto bar = config && config->props ? headerBar(*config->props) : std::nullopt;
  SheetChrome chrome = bar ? sheetChrome(*bar, p.presentation) : SheetChrome{};
  if (const ViewData *d = backend_.data(tag)) {
    if (auto props = std::dynamic_pointer_cast<const ViewProps>(d->props)) {
      auto label = winrt::to_hstring(presentationLabel(props->accessibilityLabel, chrome.label));
      xaml::DependencyObject named = p.layer ? p.layer.as<xaml::DependencyObject>() : p.slot.as<xaml::DependencyObject>();
      xaml::Automation::AutomationProperties::SetName(named, label);
    }
  }
  if (p.dressed && chrome == p.chrome) {
    return;
  }
  p.dressed = true;
  p.chrome = chrome;
  if (p.header) {
    uint32_t at = 0;
    if (p.card.Children().IndexOf(p.header, at)) {
      p.card.Children().RemoveAt(at);
    }
    p.header = nullptr;
  }
  if (!p.card || (chrome.heading.empty() && chrome.buttons.empty())) {
    return;
  }
  // The title in the middle, the left items (Cancel) before it, the right ones after, the last of
  // them the accent button Return presses.
  controls::Grid header;
  header.Padding(xaml::ThicknessHelper::FromLengths(8, 6, 8, 6));
  header.ColumnSpacing(6);
  controls::ColumnDefinition start, middle, end;
  start.Width(xaml::GridLengthHelper::Auto());
  end.Width(xaml::GridLengthHelper::Auto());
  header.ColumnDefinitions().Append(start);
  header.ColumnDefinitions().Append(middle);
  header.ColumnDefinitions().Append(end);
  controls::StackPanel leading, trailing;
  leading.Orientation(controls::Orientation::Horizontal);
  trailing.Orientation(controls::Orientation::Horizontal);
  leading.Spacing(6);
  trailing.Spacing(6);
  controls::Grid::SetColumn(trailing, 2);
  controls::TextBlock title;
  title.Text(winrt::to_hstring(chrome.heading));
  title.FontWeight(winrt::Windows::UI::Text::FontWeight{600});
  title.HorizontalAlignment(xaml::HorizontalAlignment::Center);
  title.VerticalAlignment(xaml::VerticalAlignment::Center);
  title.TextTrimming(xaml::TextTrimming::CharacterEllipsis);
  controls::Grid::SetColumn(title, 1);
  size_t left = static_cast<size_t>(std::count_if(bar->left.begin(), bar->left.end(), [](const BarButton &b) {
    return !b.spacing && !(b.title.empty() && b.accessibilityLabel.empty());
  }));
  auto weak = this;
  for (size_t i = 0; i < chrome.buttons.size(); ++i) {
    const SheetButton &b = chrome.buttons[i];
    controls::Button button;
    button.Content(winrt::box_value(winrt::to_hstring(b.title)));
    button.IsEnabled(!b.disabled);
    if (b.isDefault) {
      button.Style(xaml::Application::Current().Resources().Lookup(winrt::box_value(L"AccentButtonStyle")).as<xaml::Style>());
    }
    button.Click([weak, tag, id = b.id](auto &&, auto &&) { weak->press(tag, id); });
    (i < left ? leading : trailing).Children().Append(button);
  }
  header.Children().Append(leading);
  header.Children().Append(title);
  header.Children().Append(trailing);
  p.header = header;
  p.card.Children().Append(header);
  p.size = {0, 0};
}

void Modals::fit(Tag tag, Presented &p) {
  auto surface = backend_.surface(p.surfaceId);
  ViewData *d = backend_.data(tag);
  if (!surface || !d) {
    return;
  }
  Size window{static_cast<Float>(surface.ActualWidth()), static_cast<Float>(surface.ActualHeight())};
  Size size = window;
  auto node = sheetNodes ? sheetNodes(p.surfaceId, tag) : std::nullopt;
  if (p.presentation == ModalPresentation::Sheet) {
    // The content at the core's size below the header, which the sheet stays within the window with.
    Float header = 0;
    if (p.header) {
      p.header.Measure({std::numeric_limits<float>::infinity(), std::numeric_limits<float>::infinity()});
      header = static_cast<Float>(p.header.DesiredSize().Height);
    }
    size = sheetSize(node.value_or(SheetNode{}), window);
    size.height = std::max<Float>(0, std::min(size.height + header, window.height) - header);
  } else if (p.presentation == ModalPresentation::Popover) {
    // Its content's size once that has laid out; until then as much as a popover takes.
    Size measured = node ? popoverSize(*node, window) : Size{0, 0};
    size = measured.width >= 1 && measured.height >= 1
        ? measured
        : Size{std::min(window.width, kPopoverMax), std::min(window.height, kPopoverMax)};
  }
  std::pair<int, int> pixels{static_cast<int>(std::lround(size.width)), static_cast<int>(std::lround(size.height))};
  if (pixels == p.size) {
    return;
  }
  p.size = pixels;
  p.slot.Width(size.width);
  p.slot.Height(size.height);
  p.slot.Clip().as<media::RectangleGeometry>().Rect({0, 0, static_cast<float>(size.width), static_cast<float>(size.height)});
  if (auto state = std::dynamic_pointer_cast<const ConcreteState<ModalHostViewState>>(d->state)) {
    state->updateState(ModalHostViewState(size));
  } else if (auto pane = std::dynamic_pointer_cast<const ConcreteState<SplitPaneState>>(d->state)) {
    if (pane->getData().size != size) {
      pane->updateState(SplitPaneState{.size = size});
    }
  }
}

void Modals::dismiss(Tag tag) {
  auto it = presented_.find(tag);
  if (it == presented_.end()) {
    return;
  }
  Presented p = it->second;
  presented_.erase(it);
  backend_.unhostView(tag);
  if (p.flyout) {
    *p.hiding = true;
    p.flyout.Hide();
  }
  if (p.layer) {
    if (auto parent = media::VisualTreeHelper::GetParent(p.layer).try_as<controls::Panel>()) {
      uint32_t at = 0;
      if (parent.Children().IndexOf(p.layer, at)) {
        parent.Children().RemoveAt(at);
      }
    }
  }
}

} // namespace ngn::winui
