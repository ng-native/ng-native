#include "winui-backend.h"

#include "d2d-canvas.h"
#include "date-picker.h"
#include "d2d.h"
#include "dwrite-text.h"
#include "media.h"
#include "text-field.h"

#include "ngn/header-bar.h"
#include "ngn/library-components.h"
#include "ngn/native-controls.h"

#include "ngn/view-box.h"
#include "ngn/view-transform.h"

#include <react/renderer/components/image/ImageEventEmitter.h>
#include <react/renderer/components/image/ImageProps.h>
#include <react/renderer/components/scrollview/ScrollViewEventEmitter.h>
#include <react/renderer/components/scrollview/ScrollViewState.h>
#include <react/renderer/components/text/ParagraphState.h>
#include <react/renderer/components/view/ViewProps.h>
#include <react/renderer/core/ConcreteState.h>

#include <winrt/Microsoft.UI.Composition.h>
#include <winrt/Microsoft.UI.Xaml.Automation.h>
#include <winrt/Microsoft.UI.Xaml.Controls.Primitives.h>
#include <winrt/Microsoft.UI.Xaml.Hosting.h>
#include <winrt/Microsoft.UI.Xaml.Media.Imaging.h>
#include <winrt/Microsoft.UI.Xaml.Media.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Numerics.h>
#include <winrt/Windows.Storage.Streams.h>
#include <winrt/Windows.UI.Text.h>
#include <winrt/Microsoft.UI.Text.h>
#include <winrt/Windows.UI.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>

using namespace facebook::react;
namespace xaml = winrt::Microsoft::UI::Xaml;
namespace controls = winrt::Microsoft::UI::Xaml::Controls;
namespace media = winrt::Microsoft::UI::Xaml::Media;

namespace ngn::winui {

namespace {

// NGN_LOG_MOUNTS: each view made, deleted and covered on stderr, for checking mounting by hand.
const bool kLogMounts = std::getenv("NGN_LOG_MOUNTS") != nullptr;

winrt::Windows::UI::Color colorFrom(uint32_t argb) {
  return {static_cast<uint8_t>(argb >> 24), static_cast<uint8_t>(argb >> 16), static_cast<uint8_t>(argb >> 8), static_cast<uint8_t>(argb)};
}

media::Brush brushOf(const std::optional<uint32_t> &argb) {
  if (!argb || (*argb >> 24) == 0) {
    return nullptr;
  }
  return media::SolidColorBrush(colorFrom(*argb));
}

const ParagraphState *paragraphState(const State::Shared &state) {
  auto concrete = std::dynamic_pointer_cast<const ConcreteState<ParagraphState>>(state);
  return concrete ? &concrete->getData() : nullptr;
}

// An Image's event emitter, or null for another view.
std::shared_ptr<const ImageEventEmitter> imageEmitterOf(const ViewData &d) {
  return std::dynamic_pointer_cast<const ImageEventEmitter>(d.emitter);
}

} // namespace

WinuiBackend::WinuiBackend()
    : uiThread_(std::this_thread::get_id()),
      queue_(winrt::Microsoft::UI::Dispatching::DispatcherQueue::GetForCurrentThread()),
      splitViews_(std::make_unique<SplitViews>(*this)),
      modals_(std::make_unique<Modals>(*this)) {}

WinuiBackend::~WinuiBackend() {
  modals_.reset();
}

void WinuiBackend::addSurface(SurfaceId surfaceId, controls::Canvas surface) {
  surfaces_[surfaceId] = std::move(surface);
}

void WinuiBackend::removeSurface(SurfaceId surfaceId) {
  modals_->surfaceRemoved(surfaceId);
  surfaces_.erase(surfaceId);
}

controls::Canvas WinuiBackend::surface(SurfaceId surfaceId) const {
  auto it = surfaces_.find(surfaceId);
  return it == surfaces_.end() ? nullptr : it->second;
}

void WinuiBackend::setScale(double scale) {
  if (scale == scale_) {
    return;
  }
  scale_ = scale;
  for (auto &[tag, d] : views_) {
    if (d->text) {
      drawText(*d);
    }
    if (d->svgImage) {
      drawSvgView(*d);
    }
  }
}

ViewData *WinuiBackend::data(Tag tag) {
  auto it = views_.find(tag);
  return it == views_.end() ? nullptr : it->second.get();
}

void WinuiBackend::runOnUiThread(std::function<void()> task) {
  std::lock_guard lock(tasksMutex_);
  tasks_.push_back(std::move(task));
  if (!drainPosted_) {
    drainPosted_ = true;
    queue_.TryEnqueue([this] { drain(); });
  }
}

void WinuiBackend::drain() {
  std::deque<std::function<void()>> tasks;
  {
    std::lock_guard lock(tasksMutex_);
    tasks.swap(tasks_);
    drainPosted_ = false;
  }
  for (auto &task : tasks) {
    task();
  }
}

bool WinuiBackend::onUiThread() const {
  return std::this_thread::get_id() == uiThread_;
}

void WinuiBackend::createView(const ShadowView &view) {
  if (kLogMounts) {
    std::fprintf(stderr, "[ngn] create %d %s on %d (%.0fx%.0f)\n", view.tag, view.componentName, view.surfaceId,
                 view.layoutMetrics.frame.size.width, view.layoutMetrics.frame.size.height);
    std::fflush(stderr);
  }
  auto d = std::make_unique<ViewData>();
  d->tag = view.tag;
  d->surfaceId = view.surfaceId;
  d->component = view.componentName;
  d->props = view.props;
  d->state = view.state;
  d->emitter = view.eventEmitter;
  d->layout = view.layoutMetrics;
  d->element = controls::Canvas();
  d->box = controls::Border();
  d->element.Children().Append(d->box);
  d->content = d->element;
  if (d->component == "Paragraph") {
    d->text = controls::Image();
    d->text.Stretch(media::Stretch::Fill);
    d->element.Children().Append(d->text);
    d->leading = 2;
  } else if (d->component == "ScrollView") {
    d->scroll = controls::ScrollViewer();
    d->scroll.HorizontalScrollBarVisibility(controls::ScrollBarVisibility::Auto);
    d->scroll.VerticalScrollBarVisibility(controls::ScrollBarVisibility::Auto);
    d->scroll.HorizontalScrollMode(controls::ScrollMode::Auto);
    d->content = controls::Canvas();
    d->content.HorizontalAlignment(xaml::HorizontalAlignment::Left);
    d->content.VerticalAlignment(xaml::VerticalAlignment::Top);
    d->scroll.Content(d->content);
    d->element.Children().Append(d->scroll);
    d->leading = 0;
    Tag tag = d->tag;
    d->scroll.ViewChanged([this, tag](auto &&, auto &&) {
      auto *v = data(tag);
      if (!v || !v->scroll) {
        return;
      }
      Point offset{static_cast<Float>(v->scroll.HorizontalOffset()), static_cast<Float>(v->scroll.VerticalOffset())};
      if (onScrollOffset) {
        onScrollOffset(tag, offset);
      }
      if (auto emitter = std::dynamic_pointer_cast<const ScrollViewEventEmitter>(v->emitter)) {
        ScrollViewEventEmitter::Metrics metrics;
        metrics.contentOffset = offset;
        metrics.containerSize = v->layout.frame.size;
        metrics.contentSize = {static_cast<Float>(v->content.Width()), static_cast<Float>(v->content.Height())};
        metrics.zoomScale = 1;
        emitter->onScroll(metrics);
      }
    });
  } else if (d->component == "RNSScreenStackHeaderConfig") {
    // Its header is drawn in the window's header row (placeHeader); the view itself draws nothing.
    d->element.Visibility(xaml::Visibility::Collapsed);
  } else if (d->component == "RNSVGSvgView") {
    d->svgImage = controls::Image();
    d->svgImage.Stretch(media::Stretch::Fill);
    d->element.Children().Append(d->svgImage);
    d->leading = 2;
  } else if (d->component == VideoViewComponentName) {
    d->video = makeVideoElement();
    d->element.Children().Append(d->video);
    d->leading = 2;
    applyVideo(*d);
  } else if (d->component.starts_with("RNSVG")) {
    // react-native-svg's elements draw nothing of their own: the svg draws them.
    d->element.Visibility(xaml::Visibility::Collapsed);
  } else if (d->component == "TextInput") {
    makeTextField(*d);
  } else if (controlKind(d->component)) {
    makeControl(*d);
  } else if (d->component == "Image") {
    d->image = controls::Image();
    d->image.Stretch(media::Stretch::UniformToFill);
    d->element.Children().Append(d->image);
    d->leading = 2;
  }
  auto &ref = *d;
  views_[view.tag] = std::move(d);
  applyProps(ref);
  applyLayout(ref);
  applyScrollContent(ref);
  if (ref.text) {
    drawText(ref);
  }
  if (auto it = surfaces_.find(view.surfaceId); it != surfaces_.end() && view.tag == view.surfaceId) {
    it->second.Children().Append(ref.element);
  }
}

void WinuiBackend::deleteView(SurfaceId, Tag tag) {
  modals_->unmounted(tag);
  splitViews_->deleted(tag);
  unhostView(tag);
  views_.erase(tag);
}

void WinuiBackend::insertChild(SurfaceId surfaceId, Tag parent, Tag child, int index) {
  auto *p = data(parent);
  auto *c = data(child);
  if (!p || !c) {
    return;
  }
  // A view Fabric moves comes back from a header row first.
  unhostView(child);
  p->children.insert(p->children.begin() + std::min<size_t>(static_cast<size_t>(std::max(index, 0)), p->children.size()), child);
  if (auto old = media::VisualTreeHelper::GetParent(c->element).try_as<controls::Panel>()) {
    uint32_t at = 0;
    if (old.Children().IndexOf(c->element, at)) {
      old.Children().RemoveAt(at);
    }
  }
  auto children = p->content.Children();
  uint32_t at = static_cast<uint32_t>(std::min<int>(p->leading + index, static_cast<int>(children.Size())));
  children.InsertAt(at, c->element);
  if (c->component == "ModalHostView") {
    modals_->mounted(surfaceId, child);
  }
  splitViews_->inserted(parent, child);
}

void WinuiBackend::removeChild(SurfaceId, Tag parent, Tag child, int) {
  auto *p = data(parent);
  auto *c = data(child);
  if (!p || !c) {
    return;
  }
  modals_->unmounted(child);
  unhostView(child);
  std::erase(p->children, child);
  uint32_t at = 0;
  if (p->content.Children().IndexOf(c->element, at)) {
    p->content.Children().RemoveAt(at);
  }
}

void WinuiBackend::updateProps(const ShadowView &view) {
  if (auto *d = data(view.tag)) {
    d->props = view.props;
    applyProps(*d);
    splitViews_->propsChanged(view.tag);
    applyVideo(*d);
    if (d->text) {
      drawText(*d);
    }
  }
}

void WinuiBackend::updateState(const ShadowView &view) {
  if (auto *d = data(view.tag)) {
    d->state = view.state;
    if (d->text) {
      drawText(*d);
    }
    applyScrollContent(*d);
  }
}

void WinuiBackend::applyScrollContent(ViewData &d) {
  // The content's size, which the ScrollViewer scrolls over: from the view's first state, as it is
  // created, and from each state after.
  if (!d.scroll) {
    return;
  }
  if (auto state = std::dynamic_pointer_cast<const ConcreteState<ScrollViewState>>(d.state)) {
    auto size = state->getData().getContentSize();
    d.content.Width(size.width);
    d.content.Height(size.height);
  }
}

void WinuiBackend::updateLayout(const ShadowView &view) {
  if (auto *d = data(view.tag)) {
    bool resized = d->layout.frame.size != view.layoutMetrics.frame.size ||
        d->layout.contentInsets != view.layoutMetrics.contentInsets;
    d->layout = view.layoutMetrics;
    applyLayout(*d);
    // The box's shape follows the size: its radii are clamped to it, and its clip is its border box.
    applyProps(*d);
    if (d->text && resized) {
      drawText(*d);
    }
    if (d->svgImage && resized) {
      drawSvgView(*d);
    }
    if (d->video) {
      d->video.Width(d->layout.frame.size.width);
      d->video.Height(d->layout.frame.size.height);
    }
  }
}

void WinuiBackend::applyVideo(ViewData &d) {
  if (auto props = std::dynamic_pointer_cast<const VideoViewProps>(d.props); d.video && props) {
    applyVideoElement(d.video, videoViewModel(props->values));
  }
}

void WinuiBackend::updateEventEmitter(const ShadowView &view) {
  if (auto *d = data(view.tag)) {
    d->emitter = view.eventEmitter;
  }
}

void WinuiBackend::dispatchCommand(Tag tag, const std::string &name, const folly::dynamic &args) {
  auto *d = data(tag);
  if (!d) {
    return;
  }
  if (d->scroll && name == "scrollTo" && args.size() >= 2) {
    bool animated = args.size() > 2 && args[2].asBool();
    d->scroll.ChangeView(winrt::box_value(args[0].asDouble()).as<winrt::Windows::Foundation::IReference<double>>(),
                         winrt::box_value(args[1].asDouble()).as<winrt::Windows::Foundation::IReference<double>>(), nullptr, !animated);
  } else if (d->field) {
    textFieldCommand(*d, name, args);
  }
}

void WinuiBackend::setCovered(SurfaceId, Tag tag, bool covered) {
  if (kLogMounts) {
    std::fprintf(stderr, "[ngn] covered %d %d\n", tag, covered);
    std::fflush(stderr);
  }
  if (auto *d = data(tag)) {
    d->element.Visibility(covered ? xaml::Visibility::Collapsed : xaml::Visibility::Visible);
  }
}

void WinuiBackend::setPresented(SurfaceId surfaceId, Tag screen, bool presented) {
  modals_->setPresented(surfaceId, screen, presented);
}

void WinuiBackend::didMount(SurfaceId surfaceId) {
  splitViews_->layOut();
  modals_->settle();
  if (onMount) {
    onMount(surfaceId);
  }
}

void WinuiBackend::updateDesktopProps(SurfaceId, Tag, const DesktopProps &) {}

void WinuiBackend::setSvgDrawing(SurfaceId, Tag svg, std::shared_ptr<const SvgDocument> document) {
  if (auto *d = data(svg); d && d->svgImage) {
    d->svg = std::move(document);
    drawSvgView(*d);
  }
}

std::vector<facebook::react::ComponentDescriptorProvider> WinuiBackend::componentProviders() const {
  return libraryComponents();
}

void WinuiBackend::setSplitView(SurfaceId surfaceId, Tag split, bool window) {
  splitViews_->place(surfaceId, split, window);
}

void WinuiBackend::setSourceLists(SurfaceId, Tag parent, const std::vector<SourceList> &lists) {
  splitViews_->setSourceLists(parent, lists);
}

void WinuiBackend::setFrontHeader(SurfaceId surfaceId, const std::optional<ScreenStacks::FrontHeader> &header) {
  fronts_[surfaceId] = header;
  placeHeader(surfaceId);
}

void WinuiBackend::hostView(Tag tag, controls::Panel slot, bool headerItem) {
  auto *d = data(tag);
  if (!d || hosted_.count(tag)) {
    return;
  }
  Hosted hosted;
  hosted.surface = d->surfaceId;
  hosted.headerItem = headerItem;
  hosted.placeholder = controls::Canvas();
  if (auto parent = media::VisualTreeHelper::GetParent(d->element).try_as<controls::Panel>()) {
    uint32_t at = 0;
    if (parent.Children().IndexOf(d->element, at)) {
      parent.Children().SetAt(at, hosted.placeholder);
    }
  }
  // In a canvas of its own size in the row, at the canvas's corner.
  hosted.wrapper = controls::Canvas();
  // Transparent rather than none, so all of it takes the pointer.
  hosted.wrapper.Background(media::SolidColorBrush(winrt::Windows::UI::Colors::Transparent()));
  hosted.wrapper.Width(d->layout.frame.size.width);
  hosted.wrapper.Height(d->layout.frame.size.height);
  hosted.wrapper.VerticalAlignment(xaml::VerticalAlignment::Center);
  controls::Canvas::SetLeft(d->element, 0);
  controls::Canvas::SetTop(d->element, 0);
  hosted.wrapper.Children().Append(d->element);
  slot.Children().Append(hosted.wrapper);
  hosted_[tag] = hosted;
  if (attachInput) {
    attachInput(hosted.wrapper, hosted.surface, tag);
  }
}

void WinuiBackend::unhostView(Tag tag) {
  auto it = hosted_.find(tag);
  if (it == hosted_.end()) {
    return;
  }
  auto hosted = it->second;
  hosted_.erase(it);
  if (detachInput) {
    detachInput(tag);
  }
  auto *d = data(tag);
  if (!d) {
    return;
  }
  hosted.wrapper.Children().Clear();
  if (auto parent = media::VisualTreeHelper::GetParent(hosted.placeholder).try_as<controls::Panel>()) {
    uint32_t at = 0;
    if (parent.Children().IndexOf(hosted.placeholder, at)) {
      parent.Children().SetAt(at, d->element);
    }
  }
  applyLayout(*d);
}

void WinuiBackend::placeHeader(SurfaceId surfaceId) {
  auto slot = headerSlot ? headerSlot(surfaceId) : nullptr;
  if (!slot) {
    return;
  }
  // The items of the header before go back to their config first.
  std::vector<Tag> back;
  for (const auto &[tag, hosted] : hosted_) {
    if (hosted.surface == surfaceId && hosted.headerItem) {
      back.push_back(tag);
    }
  }
  for (Tag tag : back) {
    unhostView(tag);
  }
  slot.Children().Clear();
  auto front = fronts_[surfaceId];
  auto *config = front ? data(front->config) : nullptr;
  auto bar = config && config->props ? headerBar(*config->props) : std::nullopt;
  if (!bar || bar->hidden) {
    slot.Visibility(xaml::Visibility::Collapsed);
    return;
  }
  slot.Visibility(xaml::Visibility::Visible);
  controls::StackPanel left, right;
  left.Orientation(controls::Orientation::Horizontal);
  right.Orientation(controls::Orientation::Horizontal);
  left.Spacing(4);
  right.Spacing(8);
  left.VerticalAlignment(xaml::VerticalAlignment::Center);
  right.VerticalAlignment(xaml::VerticalAlignment::Center);
  controls::Grid::SetColumn(right, 2);
  std::vector<std::pair<Tag, std::string>> items;
  for (Tag child : config->children) {
    if (auto *c = data(child); c && c->props) {
      if (auto type = headerItemType(*c->props)) {
        items.emplace_back(child, *type);
      }
    }
  }
  bool leftItems = std::any_of(items.begin(), items.end(), [](const auto &item) { return item.second == "left"; });
  // A left item replaces the back button, as on iOS.
  if (front->canGoBack && !bar->hideBackButton && !leftItems) {
    controls::Button button;
    button.Content(controls::SymbolIcon(controls::Symbol::Back));
    button.Padding(xaml::ThicknessHelper::FromLengths(8, 4, 8, 4));
    button.Background(media::SolidColorBrush(winrt::Windows::UI::Colors::Transparent()));
    button.BorderThickness(xaml::ThicknessHelper::FromUniformLength(0));
    xaml::Automation::AutomationProperties::SetName(button, L"Back");
    button.Click([this, surfaceId](auto &&, auto &&) {
      if (onBack) {
        onBack(surfaceId);
      }
    });
    left.Children().Append(button);
  }
  controls::TextBlock title;
  title.Text(winrt::to_hstring(bar->title));
  title.VerticalAlignment(xaml::VerticalAlignment::Center);
  title.FontWeight(winrt::Microsoft::UI::Text::FontWeights::SemiBold());
  title.Margin(xaml::ThicknessHelper::FromLengths(8, 0, 8, 0));
  title.TextTrimming(xaml::TextTrimming::CharacterEllipsis);
  if (bar->titleColor) {
    auto col = colorComponentsFromColor(bar->titleColor);
    auto channel = [](float v) { return static_cast<uint8_t>(std::lround(std::clamp(v, 0.0f, 1.0f) * 255)); };
    title.Foreground(media::SolidColorBrush(winrt::Windows::UI::Color{channel(col.alpha), channel(col.red), channel(col.green), channel(col.blue)}));
  }
  controls::Grid::SetColumn(title, 1);
  slot.Children().Append(left);
  slot.Children().Append(title);
  slot.Children().Append(right);
  for (const auto &[tag, type] : items) {
    if (type == "left" || type == "back") {
      hostView(tag, left, true);
    } else if (type == "right" || type == "searchBar") {
      hostView(tag, right, true);
    }
  }
}

void WinuiBackend::drawSvgView(ViewData &d) {
  double width = d.layout.frame.size.width, height = d.layout.frame.size.height;
  if (!d.svg) {
    d.svgImage.Source(nullptr);
    return;
  }
  drawImage(d.svgImage, width, height, scale_, [&](ID2D1DeviceContext *context) {
    D2DCanvas canvas(context);
    drawSvg(*d.svg, width, height, canvas);
  });
}

void WinuiBackend::applyProps(ViewData &d) {
  auto props = std::dynamic_pointer_cast<const ViewProps>(d.props);
  if (!props) {
    return;
  }
  auto box = describeBox(*props, d.layout);
  d.box.Width(box.bounds.width);
  d.box.Height(box.bounds.height);
  d.box.Background(brushOf(box.background));
  d.box.BorderThickness(xaml::ThicknessHelper::FromLengths(
      box.borderWidths.left, box.borderWidths.top, box.borderWidths.right, box.borderWidths.bottom));
  // XAML's Border draws one colour: the first side that has one. Sides in different colours are a
  // Direct2D drawing's to come.
  auto edge = box.borderColors.top ? box.borderColors.top
      : box.borderColors.left       ? box.borderColors.left
      : box.borderColors.right      ? box.borderColors.right
                                    : box.borderColors.bottom;
  d.box.BorderBrush(brushOf(edge));
  d.box.CornerRadius(xaml::CornerRadiusHelper::FromRadii(
      box.radii.topLeft.x, box.radii.topRight.x, box.radii.bottomRight.x, box.radii.bottomLeft.x));
  d.element.Opacity(std::isnan(props->opacity) ? 1.0 : props->opacity);

  // Children cut to the border box's shape, through the element's composition visual: XAML's own
  // Clip takes only a rectangle.
  auto visual = xaml::Hosting::ElementCompositionPreview::GetElementVisual(d.element);
  if (box.clips) {
    auto clip = visual.Compositor().CreateRectangleClip(
        0, 0, static_cast<float>(box.bounds.width), static_cast<float>(box.bounds.height));
    auto corner = [](const CornerRadii::Corner &c) {
      return winrt::Windows::Foundation::Numerics::float2{static_cast<float>(c.x), static_cast<float>(c.y)};
    };
    clip.TopLeftRadius(corner(box.radii.topLeft));
    clip.TopRightRadius(corner(box.radii.topRight));
    clip.BottomRightRadius(corner(box.radii.bottomRight));
    clip.BottomLeftRadius(corner(box.radii.bottomLeft));
    visual.Clip(clip);
  } else {
    visual.Clip(nullptr);
  }

  if (auto transform = layerTransform(*props, d.layout)) {
    const auto &m = transform->matrix;
    media::MatrixTransform matrix;
    matrix.Matrix(media::MatrixHelper::FromElements(m[0], m[1], m[4], m[5], m[12], m[13]));
    d.element.RenderTransform(matrix);
  } else {
    d.element.RenderTransform(nullptr);
  }

  applyTextFieldProps(d);
  applyControlProps(d);
  // A config's props are its screen's header: the row follows them.
  if (d.component == "RNSScreenStackHeaderConfig") {
    if (auto front = fronts_.find(d.surfaceId); front != fronts_.end() && front->second && front->second->config == d.tag) {
      placeHeader(d.surfaceId);
    }
  }
  if (d.image) {
    if (auto image = std::dynamic_pointer_cast<const ImageProps>(d.props)) {
      switch (image->resizeMode) {
        case ImageResizeMode::Contain: d.image.Stretch(media::Stretch::Uniform); break;
        case ImageResizeMode::Stretch: d.image.Stretch(media::Stretch::Fill); break;
        case ImageResizeMode::Center: d.image.Stretch(media::Stretch::None); break;
        default: d.image.Stretch(media::Stretch::UniformToFill); break;
      }
      auto source = pickImageSource(image->sources, scale_);
      if (!source || !d.imageSource || !sameImageRequest(*source, *d.imageSource)) {
        d.imageSource = source;
        loadImage(d);
      }
    }
  }
}

void WinuiBackend::makeControl(ViewData &d) {
  auto kind = *controlKind(d.component);
  Tag tag = d.tag;
  auto send = [this, tag](const std::string &name, folly::dynamic payload) {
    if (auto *v = data(tag); v && v->emitter && !v->settingControl) {
      v->emitter->dispatchEvent(name, std::move(payload), RawEvent::Category::Discrete);
    }
  };
  switch (kind) {
    case ControlKind::Button: {
      controls::Button button;
      button.Click([send](auto &&, auto &&) { send("buttonPress", folly::dynamic::object()); });
      d.control = button;
      break;
    }
    case ControlKind::Switch: {
      controls::ToggleSwitch toggle;
      // The track alone, as the other backends' switches: no On and Off labels beside it.
      toggle.OnContent(nullptr);
      toggle.OffContent(nullptr);
      toggle.MinWidth(0);
      // Nor the space the template leaves above and below the track, which is all the control
      // measurer counts: with it the track would be pushed down and cut off.
      toggle.Resources().Insert(winrt::box_value(L"ToggleSwitchPreContentMargin"), winrt::box_value(0.0));
      toggle.Resources().Insert(winrt::box_value(L"ToggleSwitchPostContentMargin"), winrt::box_value(0.0));
      toggle.Toggled([this, tag, send](auto &&, auto &&) {
        auto *v = data(tag);
        if (v && v->control) {
          send("change", folly::dynamic::object("value", v->control.as<controls::ToggleSwitch>().IsOn())("target", tag));
        }
      });
      d.control = toggle;
      break;
    }
    case ControlKind::ActivityIndicator: d.control = controls::ProgressRing(); break;
    case ControlKind::DatePicker:
      d.control = makeDatePicker(
          {
              .props = [this, tag]() -> const NativeControlProps * {
                auto *v = data(tag);
                return v ? dynamic_cast<const NativeControlProps *>(v->props.get()) : nullptr;
              },
              .changed = [send](double ms, double offset) { send("change", folly::dynamic::object("timestamp", ms)("utcOffset", offset)); },
          },
          d.controlState);
      break;
    case ControlKind::SearchField: {
      controls::AutoSuggestBox search;
      search.QueryIcon(controls::SymbolIcon(controls::Symbol::Find));
      d.control = search;
      break;
    }
    case ControlKind::SegmentedControl: {
      controls::ComboBox combo;
      combo.SelectionChanged([this, tag, send](auto &&, auto &&) {
        auto *v = data(tag);
        if (!v || !v->control) {
          return;
        }
        auto props = std::dynamic_pointer_cast<const NativeControlProps>(v->props);
        int index = v->control.as<controls::ComboBox>().SelectedIndex();
        if (props && index >= 0 && index < static_cast<int>(props->values.size())) {
          send("change", folly::dynamic::object("value", props->values[static_cast<size_t>(index)])("selectedSegmentIndex", index));
        }
      });
      d.control = combo;
      break;
    }
  }
  d.element.Children().Append(d.control);
  d.leading = 2;
}

void WinuiBackend::applyControlProps(ViewData &d) {
  auto props = std::dynamic_pointer_cast<const NativeControlProps>(d.props);
  if (!props || !d.control) {
    return;
  }
  d.settingControl = true;
  d.control.IsEnabled(props->enabled);
  if (auto button = d.control.try_as<controls::Button>()) {
    button.Content(winrt::box_value(winrt::to_hstring(props->title)));
    if (props->kind == "default") {
      button.Style(xaml::Application::Current().Resources().Lookup(winrt::box_value(L"AccentButtonStyle")).as<xaml::Style>());
    }
  } else if (auto toggle = d.control.try_as<controls::ToggleSwitch>()) {
    if (toggle.IsOn() != props->value) {
      toggle.IsOn(props->value);
    }
  } else if (auto ring = d.control.try_as<controls::ProgressRing>()) {
    ring.IsActive(props->animating);
    ring.Visibility(!props->animating && props->hidesWhenStopped ? xaml::Visibility::Collapsed : xaml::Visibility::Visible);
  } else if (auto combo = d.control.try_as<controls::ComboBox>()) {
    combo.Items().Clear();
    for (const auto &value : props->values) {
      combo.Items().Append(winrt::box_value(winrt::to_hstring(value)));
    }
    combo.SelectedIndex(props->selectedIndex);
  } else if (auto search = d.control.try_as<controls::AutoSuggestBox>()) {
    search.PlaceholderText(winrt::to_hstring(props->placeholder));
  } else if (d.controlState && *controlKind(d.component) == ControlKind::DatePicker) {
    applyDatePicker(d.control, *props, d.controlState);
  }
  d.settingControl = false;
}

void WinuiBackend::applyLayout(ViewData &d) {
  const auto &frame = d.layout.frame;
  // The root's place is its surface's corner, and a hosted view's its slot's, which takes its size.
  if (auto hosted = hosted_.find(d.tag); hosted != hosted_.end()) {
    controls::Canvas::SetLeft(d.element, 0);
    controls::Canvas::SetTop(d.element, 0);
    hosted->second.wrapper.Width(frame.size.width);
    hosted->second.wrapper.Height(frame.size.height);
  } else if (d.tag != d.surfaceId) {
    controls::Canvas::SetLeft(d.element, frame.origin.x);
    controls::Canvas::SetTop(d.element, frame.origin.y);
  }
  d.element.Width(frame.size.width);
  d.element.Height(frame.size.height);
  const auto &insets = d.layout.contentInsets;
  auto contentWidth = std::max<Float>(0, frame.size.width - insets.left - insets.right);
  auto contentHeight = std::max<Float>(0, frame.size.height - insets.top - insets.bottom);
  for (xaml::FrameworkElement inner : {d.text.try_as<xaml::FrameworkElement>(), d.field.try_as<xaml::FrameworkElement>(),
                                       d.image.try_as<xaml::FrameworkElement>(), d.control.try_as<xaml::FrameworkElement>()}) {
    if (inner) {
      controls::Canvas::SetLeft(inner, insets.left);
      controls::Canvas::SetTop(inner, insets.top);
      inner.Width(contentWidth);
      inner.Height(contentHeight);
    }
  }
  if (d.scroll) {
    d.scroll.Width(frame.size.width);
    d.scroll.Height(frame.size.height);
  }
}

void WinuiBackend::drawText(ViewData &d) {
  const auto *state = paragraphState(d.state);
  if (!state) {
    d.text.Source(nullptr);
    return;
  }
  const auto &insets = d.layout.contentInsets;
  Float width = std::max<Float>(0, d.layout.frame.size.width - insets.left - insets.right);
  Float height = std::max<Float>(0, d.layout.frame.size.height - insets.top - insets.bottom);
  auto laid = layoutText(state->attributedString, state->paragraphAttributes, width);
  laid.layout->SetMaxWidth(width);
  drawImage(d.text, width, height, scale_, [&](ID2D1DeviceContext *context) {
    winrt::com_ptr<ID2D1SolidColorBrush> black;
    context->CreateSolidColorBrush(D2D1::ColorF(0, 0, 0, 1), black.put());
    std::vector<winrt::com_ptr<ID2D1SolidColorBrush>> brushes;
    for (const auto &run : laid.colors) {
      winrt::com_ptr<ID2D1SolidColorBrush> brush;
      context->CreateSolidColorBrush(colorOf(run.argb), brush.put());
      laid.layout->SetDrawingEffect(brush.get(), {run.start, run.length});
      brushes.push_back(brush);
    }
    context->DrawTextLayout({0, 0}, laid.layout.get(), black.get(), D2D1_DRAW_TEXT_OPTIONS_ENABLE_COLOR_FONT);
  });
  // A screen reader reads the paragraph by its text, as the other backends label it.
  xaml::Automation::AutomationProperties::SetName(d.element, laid.text);
}

void WinuiBackend::loadImage(ViewData &d) {
  uint64_t request = ++d.imageRequest;
  if (!d.imageSource || !imageLoading.http) {
    d.image.Source(nullptr);
    return;
  }
  if (auto e = imageEmitterOf(d)) {
    e->onLoadStart();
  }
  Tag tag = d.tag;
  std::string uri = d.imageSource->uri;
  loadImageSource(imageLoading.http, imageLoading.cache, imageLoading.files, *d.imageSource,
                  [this, tag, request, uri](std::string bytes, const std::string &error) {
                    runOnUiThread([this, tag, request, uri, bytes = std::move(bytes), error] {
                      auto *v = data(tag);
                      if (!v || v->imageRequest != request || !v->image) {
                        return;
                      }
                      if (!error.empty() || bytes.empty()) {
                        v->image.Source(nullptr);
                        imageFailed(*v, error.empty() ? "the image is empty" : error);
                        return;
                      }
                      winrt::Windows::Storage::Streams::InMemoryRandomAccessStream stream;
                      winrt::Windows::Storage::Streams::DataWriter writer(stream);
                      writer.WriteBytes(winrt::array_view<const uint8_t>(
                          reinterpret_cast<const uint8_t *>(bytes.data()), reinterpret_cast<const uint8_t *>(bytes.data()) + bytes.size()));
                      [](WinuiBackend *self, Tag tag, uint64_t request, std::string uri,
                         winrt::Windows::Storage::Streams::DataWriter writer,
                         winrt::Windows::Storage::Streams::InMemoryRandomAccessStream stream) -> winrt::fire_and_forget {
                        media::Imaging::BitmapImage bitmap;
                        std::string problem;
                        try {
                          co_await writer.StoreAsync();
                          writer.DetachStream();
                          stream.Seek(0);
                          co_await bitmap.SetSourceAsync(stream);
                        } catch (const winrt::hresult_error &e) {
                          problem = winrt::to_string(e.message());
                        }
                        // The view may have gone, or asked for another source, while it decoded.
                        auto *v = self->data(tag);
                        if (!v || v->imageRequest != request || !v->image) {
                          co_return;
                        }
                        if (!problem.empty()) {
                          self->imageFailed(*v, "the image could not be decoded: " + problem);
                          co_return;
                        }
                        v->image.Source(bitmap);
                        if (auto e = imageEmitterOf(*v)) {
                          ImageSource source;
                          source.uri = uri;
                          source.size = {static_cast<Float>(bitmap.PixelWidth()), static_cast<Float>(bitmap.PixelHeight())};
                          e->onLoad(source);
                          e->onLoadEnd();
                        }
                      }(this, tag, request, uri, writer, stream);
                    });
                  });
}

void WinuiBackend::imageFailed(ViewData &d, const std::string &message) {
  if (auto e = imageEmitterOf(d)) {
    e->onError({.error = message});
    e->onLoadEnd();
  }
}

} // namespace ngn::winui
