#include "split-views.h"

#include "d2d-canvas.h"
#include "d2d.h"
#include "surface-input.h"
#include "winui-backend.h"

#include "ngn/svg-markup.h"
#include "ngn/svg.h"

#include <react/renderer/core/ConcreteState.h>
#include <react/renderer/core/RawEvent.h>

#include <winrt/Microsoft.UI.Input.h>
#include <winrt/Microsoft.UI.Xaml.Input.h>
#include <winrt/Microsoft.UI.Xaml.Media.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.UI.Text.h>
#include <winrt/Windows.UI.h>

#include <algorithm>

using namespace facebook::react;
namespace xaml = winrt::Microsoft::UI::Xaml;
namespace controls = winrt::Microsoft::UI::Xaml::Controls;
namespace media = winrt::Microsoft::UI::Xaml::Media;
namespace input = winrt::Microsoft::UI::Input;

namespace ngn::winui {

namespace {

constexpr double kDividerHit = 6;
constexpr double kRowIconSize = 16;

void send(const ViewData *d, const char *name, folly::dynamic payload) {
  if (d && d->emitter) {
    d->emitter->dispatchEvent(name, std::move(payload), RawEvent::Category::Discrete);
  }
}

media::SolidColorBrush brush(uint32_t argb) {
  return media::SolidColorBrush(winrt::Windows::UI::ColorHelper::FromArgb(
      static_cast<uint8_t>(argb >> 24), static_cast<uint8_t>(argb >> 16), static_cast<uint8_t>(argb >> 8), static_cast<uint8_t>(argb)));
}

bool darkTheme(const xaml::FrameworkElement &element) {
  return element.ActualTheme() == xaml::ElementTheme::Dark;
}

// The system's accent colour, which marks the selected row.
media::SolidColorBrush accent() {
  auto value = xaml::Application::Current().Resources().TryLookup(winrt::box_value(L"SystemAccentColor"));
  return value ? media::SolidColorBrush(winrt::unbox_value<winrt::Windows::UI::Color>(value)) : brush(0xff0078d4);
}

const SplitPaneProps *paneProps(const ViewData *d) {
  return d ? dynamic_cast<const SplitPaneProps *>(d->props.get()) : nullptr;
}

} // namespace

void SplitViews::place(SurfaceId surfaceId, Tag split, bool window) {
  auto *d = backend_.data(split);
  // A tabs host is placed as a split view too, which this does not draw yet.
  if (!d || d->component != SplitViewComponentName || splits_.count(split)) {
    return;
  }
  Split s;
  s.surfaceId = surfaceId;
  s.window = window;
  s.root = controls::Canvas();
  s.sidebarSlot = controls::Canvas();
  s.contentSlot = controls::Canvas();
  s.card = controls::Border();
  s.card.Child(s.contentSlot);
  s.divider = controls::Border();
  s.divider.Width(kDividerHit);
  s.divider.Name(kOwnsPointer);
  // Transparent rather than none, so all of it takes the pointer; the line is its middle.
  s.divider.Background(brush(0));
  controls::Border line;
  line.Width(1);
  line.HorizontalAlignment(xaml::HorizontalAlignment::Center);
  s.divider.Child(line);
  s.divider.as<xaml::IUIElementProtected>().ProtectedCursor(input::InputSystemCursor::Create(input::InputSystemCursorShape::SizeWestEast));
  s.root.Children().Append(s.sidebarSlot);
  s.root.Children().Append(s.card);
  s.root.Children().Append(s.divider);
  d->content.Children().Append(s.root);

  s.divider.PointerPressed([this, split](auto &&, const xaml::Input::PointerRoutedEventArgs &args) {
    auto it = splits_.find(split);
    if (it == splits_.end()) {
      return;
    }
    auto &sp = it->second;
    sp.divider.CapturePointer(args.Pointer());
    sp.dragFrom = args.GetCurrentPoint(sp.root).Position().X;
    sp.dragWidth = sp.width;
    args.Handled(true);
  });
  s.divider.PointerMoved([this, split](auto &&, const xaml::Input::PointerRoutedEventArgs &args) {
    auto it = splits_.find(split);
    if (it == splits_.end() || !it->second.dragFrom) {
      return;
    }
    auto &sp = it->second;
    double width = sp.dragWidth + args.GetCurrentPoint(sp.root).Position().X - *sp.dragFrom;
    if (width < sp.widths.minimum / 2) {
      // Dragged shut, as a Mac's divider shuts a sidebar.
      sp.dragFrom.reset();
      sp.divider.ReleasePointerCaptures();
      collapsedByUser(sp, true);
      return;
    }
    sp.width = std::clamp<double>(width, sp.widths.minimum, sp.widths.maximum);
    arrange(sp);
  });
  auto release = [this, split](auto &&, auto &&) {
    if (auto it = splits_.find(split); it != splits_.end()) {
      it->second.dragFrom.reset();
    }
  };
  s.divider.PointerReleased(release);
  s.divider.PointerCaptureLost(release);
  s.root.ActualThemeChanged([this, split](auto &&, auto &&) {
    if (auto it = splits_.find(split); it != splits_.end()) {
      paint(it->second);
    }
  });

  auto &placed = splits_[split] = std::move(s);
  for (Tag child : d->children) {
    host(placed, child);
  }
  applySidebar(placed);
  arrange(placed);
}

void SplitViews::host(Split &s, Tag pane) {
  auto *d = backend_.data(pane);
  if (!d) {
    return;
  }
  if (d->component == SidebarComponentName) {
    s.sidebar = pane;
    backend_.hostView(pane, s.sidebarSlot);
  } else if (d->component == SplitContentComponentName) {
    s.content = pane;
    backend_.hostView(pane, s.contentSlot);
  }
}

void SplitViews::inserted(Tag parent, Tag child) {
  auto it = splits_.find(parent);
  if (it == splits_.end()) {
    return;
  }
  host(it->second, child);
  applySidebar(it->second);
  arrange(it->second);
}

void SplitViews::applySidebar(Split &s) {
  const auto *p = paneProps(backend_.data(s.sidebar));
  s.widths = sidebarWidths(p);
  if (s.width <= 0) {
    s.width = s.widths.starting;
  }
  s.width = std::clamp<double>(s.width, s.widths.minimum, s.widths.maximum);
  s.inset = insetContent(paneProps(backend_.data(s.content)));
  if (!p || (s.collapsedProp && *s.collapsedProp == p->collapsed)) {
    return;
  }
  bool first = !s.collapsedProp;
  s.collapsedProp = p->collapsed;
  if (auto set = s.collapse.propChanged(p->collapsed)) {
    s.folding.setCollapsed(*set);
  }
  // The state the user left it in last time, over the app's prop, as it first shows.
  auto key = sidebarCollapsedKey(p->autosaveName);
  if (first && key && readPreference) {
    if (auto saved = savedSidebarCollapsed(readPreference(*key)); saved && *saved != s.collapse.collapsed()) {
      collapsedByUser(s, *saved);
    }
  }
}

void SplitViews::propsChanged(Tag tag) {
  if (auto split = splitOf(tag)) {
    auto &s = splits_.at(*split);
    applySidebar(s);
    arrange(s);
  }
}

void SplitViews::collapsedByUser(Split &s, bool collapsed) {
  if (s.collapse.toolkitChanged(collapsed)) {
    send(backend_.data(s.sidebar), "sidebarCollapse", folly::dynamic::object("collapsed", collapsed));
  }
  s.folding.setCollapsed(collapsed);
  const auto *p = paneProps(backend_.data(s.sidebar));
  if (auto key = p ? sidebarCollapsedKey(p->autosaveName) : std::nullopt; key && writePreference) {
    writePreference(*key, collapsed);
  }
  arrange(s);
}

bool SplitViews::toggle(SurfaceId surfaceId) {
  for (auto &[tag, s] : splits_) {
    if (s.window && s.surfaceId == surfaceId) {
      if (auto collapsed = s.folding.toggle()) {
        collapsedByUser(s, *collapsed);
      } else {
        arrange(s);
      }
      return true;
    }
  }
  return false;
}

void SplitViews::arrange(Split &s) {
  Tag split = -1;
  for (const auto &[tag, one] : splits_) {
    if (&one == &s) {
      split = tag;
    }
  }
  const auto *d = backend_.data(split);
  if (!d) {
    return;
  }
  double width = d->layout.frame.size.width, height = d->layout.frame.size.height;
  s.root.Width(width);
  s.root.Height(height);
  s.folding.setCompact(width < sidebarCompactWidth(s.widths));
  auto showing = s.folding.showing();
  bool sidebarShown = !showing.stacked || !showing.content;
  bool contentShown = !showing.stacked || showing.content;
  double sidebarWidth = showing.stacked ? width : s.width;
  double contentLeft = showing.stacked ? 0 : s.width;
  double contentWidth = std::max(0.0, width - contentLeft);

  s.sidebarSlot.Visibility(sidebarShown ? xaml::Visibility::Visible : xaml::Visibility::Collapsed);
  s.sidebarSlot.Width(sidebarWidth);
  s.sidebarSlot.Height(height);
  s.divider.Visibility(showing.stacked ? xaml::Visibility::Collapsed : xaml::Visibility::Visible);
  s.divider.Height(height);
  controls::Canvas::SetLeft(s.divider, s.width - kDividerHit / 2);
  // An inset card stands off the edges of its pane's space, on the sidebar's backdrop.
  double margin = s.inset ? kInsetContentMargin : 0;
  double cardWidth = std::max(0.0, contentWidth - 2 * margin), cardHeight = std::max(0.0, height - 2 * margin);
  s.card.Visibility(contentShown ? xaml::Visibility::Visible : xaml::Visibility::Collapsed);
  s.card.CornerRadius(xaml::CornerRadiusHelper::FromUniformRadius(s.inset ? kInsetContentRadius : 0));
  s.card.Width(cardWidth);
  s.card.Height(cardHeight);
  controls::Canvas::SetLeft(s.card, contentLeft + margin);
  controls::Canvas::SetTop(s.card, margin);
  s.contentSlot.Width(cardWidth);
  s.contentSlot.Height(cardHeight);
  paint(s);
  if (sidebarShown && s.sidebar >= 0) {
    report(s.sidebar, sidebarWidth, height);
  }
  if (contentShown && s.content >= 0) {
    report(s.content, cardWidth, cardHeight);
  }
}

void SplitViews::paint(Split &s) {
  bool dark = darkTheme(s.root);
  // The window's own background is the sidebar's; the line between them, and an inset card over it.
  s.divider.Child().as<controls::Border>().Background(brush(s.inset ? 0 : (dark ? 0xff3a3a3a : 0xffe0e0e0)));
  s.card.Background(s.inset ? brush(dark ? 0xff2b2b2b : 0xffffffff) : brush(0));
  s.card.BorderBrush(brush(dark ? 0x19ffffff : 0x0f000000));
  s.card.BorderThickness(xaml::ThicknessHelper::FromUniformLength(s.inset ? 1 : 0));
}

void SplitViews::report(Tag pane, double width, double height) {
  if (!sizes_.report(pane, Size{static_cast<Float>(width), static_cast<Float>(height)}) || flushPosted_) {
    return;
  }
  flushPosted_ = true;
  backend_.runOnUiThread([this] {
    flushPosted_ = false;
    flush();
  });
}

void SplitViews::flush() {
  for (const auto &[tag, size] : sizes_.flush()) {
    const ViewData *d = backend_.data(tag);
    auto state = d ? std::dynamic_pointer_cast<const ConcreteState<SplitPaneState>>(d->state) : nullptr;
    if (state && state->getData().size != size) {
      state->updateState(SplitPaneState{.size = size});
    }
  }
}

void SplitViews::deleted(Tag tag) {
  splits_.erase(tag);
  for (auto &[split, s] : splits_) {
    if (s.sidebar == tag) {
      s.sidebar = -1;
    }
    if (s.content == tag) {
      s.content = -1;
    }
  }
  sizes_.forget(tag);
  if (auto it = lists_.find(tag); it != lists_.end()) {
    unhostRows(it->second);
    lists_.erase(it);
  }
}

std::optional<Tag> SplitViews::splitOf(Tag pane) const {
  for (const auto &[tag, s] : splits_) {
    if (s.sidebar == pane || s.content == pane || tag == pane) {
      return tag;
    }
  }
  return std::nullopt;
}

void SplitViews::setSourceLists(Tag parent, const std::vector<SourceList> &lists) {
  auto &l = lists_[parent];
  l.lists = lists;
  // The folds once, over every list the parent has: a list on its own would forget the others'.
  SourceList all;
  for (const auto &list : lists) {
    all.groups.insert(all.groups.end(), list.groups.begin(), list.groups.end());
  }
  l.folds.setList(all);
  build(parent, l);
  if (lists.empty()) {
    lists_.erase(parent);
  }
}

void SplitViews::unhostRows(Lists &l) {
  for (Tag tag : l.hosted) {
    backend_.unhostView(tag);
  }
  l.hosted.clear();
}

void SplitViews::build(Tag parent, Lists &l) {
  auto *p = backend_.data(parent);
  unhostRows(l);
  for (auto &panel : l.panels) {
    if (auto owner = media::VisualTreeHelper::GetParent(panel).try_as<controls::Panel>()) {
      uint32_t at = 0;
      if (owner.Children().IndexOf(panel, at)) {
        owner.Children().RemoveAt(at);
      }
    }
  }
  l.panels.clear();
  if (!p) {
    return;
  }
  for (const auto &list : l.lists) {
    controls::StackPanel panel;
    for (const auto &group : list.groups) {
      // Only a titled one folds: an untitled section has no title row to open it again from.
      bool folded = group.collapsible && !group.title.empty() && l.folds.folded(group.tag);
      if (!group.title.empty()) {
        panel.Children().Append(titleRow(parent, group, folded));
      }
      if (folded) {
        continue;
      }
      for (const auto &r : group.rows) {
        panel.Children().Append(row(parent, l, r));
      }
    }
    p->content.Children().Append(panel);
    l.panels.push_back(panel);
  }
  placeLists(parent, l);
}

xaml::FrameworkElement SplitViews::titleRow(Tag parent, const SidebarGroup &group, bool folded) {
  controls::Grid title;
  title.Height(kSidebarHeaderHeight);
  title.Background(brush(0));
  title.Padding(xaml::ThicknessHelper::FromLengths(12, 0, 8, 0));
  controls::TextBlock text;
  text.Text(winrt::to_hstring(group.title));
  text.FontSize(12);
  text.FontWeight(winrt::Windows::UI::Text::FontWeights::SemiBold());
  text.Opacity(0.7);
  text.VerticalAlignment(xaml::VerticalAlignment::Center);
  title.Children().Append(text);
  if (group.collapsible) {
    controls::FontIcon chevron;
    chevron.Glyph(folded ? L"" : L"");
    chevron.FontSize(10);
    chevron.Opacity(0.7);
    chevron.HorizontalAlignment(xaml::HorizontalAlignment::Right);
    title.Children().Append(chevron);
    Tag section = group.tag;
    title.Tapped([this, parent, section, folded](auto &&, auto &&) {
      // After the tap, which the row being rebuilt would otherwise lose.
      backend_.runOnUiThread([this, parent, section, folded] { fold(parent, section, !folded); });
    });
  }
  return title;
}

xaml::FrameworkElement SplitViews::row(Tag parent, Lists &l, const SidebarRow &r) {
  controls::Grid cell;
  cell.Margin(xaml::ThicknessHelper::FromLengths(4, 1, 4, 1));
  cell.CornerRadius(xaml::CornerRadiusHelper::FromUniformRadius(4));
  const auto *item = backend_.data(r.tag);
  double height = kSidebarRowHeight - 2;
  if (r.custom && item) {
    height = std::max<double>(height, item->layout.frame.size.height);
  }
  cell.Height(height);
  const auto *owner = backend_.data(parent);
  bool dark = owner && owner->content && darkTheme(owner->content);
  auto resting = r.selected ? brush(dark ? 0x0fffffff : 0x09000000) : brush(0);
  cell.Background(resting);
  for (auto width : {xaml::GridLengthHelper::FromPixels(3), xaml::GridLengthHelper::Auto(), xaml::GridLengthHelper::FromValueAndType(1, xaml::GridUnitType::Star),
                     xaml::GridLengthHelper::Auto()}) {
    controls::ColumnDefinition column;
    column.Width(width);
    cell.ColumnDefinitions().Append(column);
  }
  if (r.selected) {
    controls::Border pill;
    pill.Width(3);
    pill.Height(16);
    pill.CornerRadius(xaml::CornerRadiusHelper::FromUniformRadius(1.5));
    pill.Background(accent());
    cell.Children().Append(pill);
  }
  if (r.custom) {
    controls::Canvas slot;
    controls::Grid::SetColumn(slot, 1);
    controls::Grid::SetColumnSpan(slot, 3);
    cell.Children().Append(slot);
    backend_.hostView(r.tag, slot);
    l.hosted.push_back(r.tag);
  } else {
    if (auto document = r.svgIcon.empty() ? std::nullopt : parseSvgMarkup(r.svgIcon)) {
      controls::Image icon;
      icon.Width(kRowIconSize);
      icon.Height(kRowIconSize);
      icon.Margin(xaml::ThicknessHelper::FromLengths(8, 0, 0, 0));
      auto painted = svgPaintedIn(*document, dark ? 0xe6ffffff : 0xe4000000);
      drawImage(icon, kRowIconSize, kRowIconSize, backend_.scale(), [&](ID2D1DeviceContext *context) {
        D2DCanvas canvas(context);
        drawSvg(painted, kRowIconSize, kRowIconSize, canvas);
      });
      controls::Grid::SetColumn(icon, 1);
      cell.Children().Append(icon);
    }
    controls::TextBlock label;
    label.Text(winrt::to_hstring(r.label));
    label.VerticalAlignment(xaml::VerticalAlignment::Center);
    label.TextTrimming(xaml::TextTrimming::CharacterEllipsis);
    label.Margin(xaml::ThicknessHelper::FromLengths(10, 0, 8, 0));
    controls::Grid::SetColumn(label, 2);
    cell.Children().Append(label);
    if (!r.badge.empty()) {
      controls::TextBlock badge;
      badge.Text(winrt::to_hstring(r.badge));
      badge.Opacity(0.7);
      badge.VerticalAlignment(xaml::VerticalAlignment::Center);
      badge.Margin(xaml::ThicknessHelper::FromLengths(0, 0, 8, 0));
      controls::Grid::SetColumn(badge, 3);
      cell.Children().Append(badge);
    }
  }
  auto hover = brush(dark ? 0x0affffff : 0x06000000);
  // Through the sender: a handler holding its own row would keep it from ever being freed.
  cell.PointerEntered([hover, selected = r.selected](const winrt::Windows::Foundation::IInspectable &sender, auto &&) {
    if (!selected) {
      sender.as<controls::Grid>().Background(hover);
    }
  });
  cell.PointerExited([resting](const winrt::Windows::Foundation::IInspectable &sender, auto &&) {
    sender.as<controls::Grid>().Background(resting);
  });
  Tag tag = r.tag;
  cell.Tapped([this, tag](auto &&, const xaml::Input::TappedRoutedEventArgs &args) {
    if (!args.Handled()) {
      backend_.runOnUiThread([this, tag] { chose(tag); });
    }
  });
  return cell;
}

void SplitViews::placeLists(Tag parent, Lists &l) {
  for (size_t i = 0; i < l.lists.size() && i < l.panels.size(); ++i) {
    std::optional<Rect> frame;
    for (const auto &group : l.lists[i].groups) {
      auto *section = backend_.data(group.tag);
      if (!section) {
        continue;
      }
      // The section gives its space to the list drawn over it.
      section->element.Opacity(0);
      section->element.IsHitTestVisible(false);
      if (frame) {
        frame->unionInPlace(section->layout.frame);
      } else {
        frame = section->layout.frame;
      }
    }
    if (!frame) {
      continue;
    }
    controls::Canvas::SetLeft(l.panels[i], frame->origin.x);
    controls::Canvas::SetTop(l.panels[i], frame->origin.y);
    l.panels[i].Width(frame->size.width);
    for (const auto &group : l.lists[i].groups) {
      for (const auto &r : group.rows) {
        if (r.custom) {
          // A custom row's views lay out at the cell's width.
          report(r.tag, std::max<Float>(0, frame->size.width - 8), 0);
        }
      }
    }
  }
}

void SplitViews::layOut() {
  for (auto &[tag, s] : splits_) {
    arrange(s);
  }
  for (auto &[parent, l] : lists_) {
    placeLists(parent, l);
  }
}

void SplitViews::chose(Tag row) {
  send(backend_.data(row), "sidebarSelect", folly::dynamic::object());
  // At a compact width the choice brings the content forward.
  for (auto &[tag, s] : splits_) {
    if (s.folding.compact() && !s.folding.showing().content) {
      s.folding.chose();
      arrange(s);
    }
  }
}

void SplitViews::fold(Tag parent, Tag section, bool folded) {
  auto it = lists_.find(parent);
  if (it == lists_.end()) {
    return;
  }
  it->second.folds.fold(section, folded);
  const ViewData *d = backend_.data(section);
  if (auto state = d ? std::dynamic_pointer_cast<const ConcreteState<SidebarSectionState>>(d->state) : nullptr) {
    state->updateState([folded](const SidebarSectionState &old) -> StateData::Shared {
      return old.collapsed == folded ? nullptr : std::make_shared<SidebarSectionState>(SidebarSectionState{.collapsed = folded});
    });
  }
  send(d, "sidebarSectionCollapse", folly::dynamic::object("collapsed", folded));
  build(parent, it->second);
}

} // namespace ngn::winui
