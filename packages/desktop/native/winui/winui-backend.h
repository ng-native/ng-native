// The WinUI 3 backend: the core's mounting and desktop props interfaces over XAML, on the XAML
// thread, as gtk-backend.h is over GTK.
//
// Each Fabric view is a Canvas, which places its children where Yoga laid them out and neither clips
// nor lays them out again. At the bottom of it a Border draws the view's box (background, border
// widths and colours, corner radii) from the core's describeBox; children follow in Fabric's order,
// which is the drawing order. A Paragraph's text is an Image of a Direct2D surface its DirectWrite
// layout draws (dwrite-text.h); a ScrollView is a ScrollViewer whose content Canvas holds the
// children; a TextInput is a TextBox; an Image is an Image over the bytes loadImageSource read.
//
// The pointer goes to the core's input dispatcher from each surface's root (surface.h), with
// handled events too, so what the views are made of decides nothing about where a press lands.
#pragma once

#include "ngn/desktop-view-props.h"
#include "ngn/image-source.h"
#include "ngn/mounting-backend.h"
#include "ngn/svg.h"

#include "modals.h"
#include "split-views.h"

#undef GetCurrentTime
#include <winrt/Microsoft.UI.Dispatching.h>
#include <winrt/Microsoft.UI.Xaml.Controls.h>
#include <winrt/Microsoft.UI.Xaml.h>

#include <deque>
#include <memory>
#include <functional>
#include <mutex>
#include <optional>
#include <thread>
#include <unordered_map>

namespace ngn {
class Http;
class ImageCache;
class FileAccess;
} // namespace ngn

namespace ngn::winui {

struct ViewData {
  Tag tag{0};
  SurfaceId surfaceId{0};
  std::string component;
  facebook::react::Props::Shared props;
  facebook::react::State::Shared state;
  facebook::react::SharedEventEmitter emitter;
  facebook::react::LayoutMetrics layout;
  // The view, placed in its parent's content.
  winrt::Microsoft::UI::Xaml::Controls::Canvas element{nullptr};
  // Its box, the element's first child.
  winrt::Microsoft::UI::Xaml::Controls::Border box{nullptr};
  // Where its children go: the element itself, or a ScrollView's content.
  winrt::Microsoft::UI::Xaml::Controls::Canvas content{nullptr};
  // How many of the content's children come before the views': the box, and a component's own.
  int leading{1};
  // A Paragraph's drawn text.
  winrt::Microsoft::UI::Xaml::Controls::Image text{nullptr};
  winrt::Microsoft::UI::Xaml::Controls::ScrollViewer scroll{nullptr};
  winrt::Microsoft::UI::Xaml::Controls::TextBox field{nullptr};
  winrt::Microsoft::UI::Xaml::Controls::Image image{nullptr};
  std::optional<facebook::react::ImageSource> imageSource;
  // Bumped with each image request, so a late answer for a replaced source is dropped.
  uint64_t imageRequest{0};
  // A TextInput's changes the user made, as React Native counts them; whether the field is
  // being set from props, which is no change of the user's; and the props last applied to it.
  int eventCount{0};
  bool settingText{false};
  facebook::react::Props::Shared appliedProps;
  // A native control (native-controls.h): its XAML control, over the view's box.
  winrt::Microsoft::UI::Xaml::Controls::Control control{nullptr};
  // Whether the control is being set from props, which sends no event.
  bool settingControl{false};
  // What a control made of parts keeps for them (a date picker's, date-picker.h).
  std::shared_ptr<void> controlState;
  // The views inserted into this one, in Fabric's order.
  std::vector<Tag> children;
  // An svg's drawing (svg.h) and the image it is drawn into.
  std::shared_ptr<const SvgDocument> svg;
  winrt::Microsoft::UI::Xaml::Controls::Image svgImage{nullptr};
  // <expo-video>'s player view.
  winrt::Microsoft::UI::Xaml::Controls::MediaPlayerElement video{nullptr};
};

class WinuiBackend final : public MountingBackend, public DesktopPropsSink {
 public:
  // On the XAML thread, which is the UI thread from then on.
  WinuiBackend();
  ~WinuiBackend() override;

  // The canvas `surfaceId`'s root view mounts into.
  void addSurface(SurfaceId surfaceId, winrt::Microsoft::UI::Xaml::Controls::Canvas surface);
  void removeSurface(SurfaceId surfaceId);
  // The window's scale changed: drawn text and images are drawn again at the new one.
  void setScale(double scale);
  double scale() const {
    return scale_;
  }
  ViewData *data(Tag tag);
  // The canvas a surface's root mounts into, or null.
  winrt::Microsoft::UI::Xaml::Controls::Canvas surface(SurfaceId surfaceId) const;
  Modals &modals() {
    return *modals_;
  }
  SplitViews &splitViews() {
    return *splitViews_;
  }
  // Moves the view's element into `slot`, leaving an empty placeholder where it was, so its siblings
  // keep their places and Fabric's indices; unhostView puts it back. A header item goes back as its
  // header is built again; a presentation's view stays until it is dismissed.
  void hostView(Tag tag, winrt::Microsoft::UI::Xaml::Controls::Panel slot, bool headerItem = false);
  void unhostView(Tag tag);

  // What an Image loads its bytes through. Set before the first surface mounts.
  struct ImageLoading {
    std::shared_ptr<Http> http;
    std::shared_ptr<ImageCache> cache;
    const FileAccess *files{nullptr};
  } imageLoading;
  // A ScrollView scrolled: the core's view tree takes the offset for hit testing.
  std::function<void(Tag, facebook::react::Point)> onScrollOffset;
  // The back button of a header on `surface` was pressed: the window goes back in its history.
  std::function<void(SurfaceId)> onBack;
  // A hosted view's canvas is an input container of its own, rooted at the view: its pointer
  // reaches the core as GTK's header slots' does (attachInput), until it goes back (detachInput).
  std::function<void(winrt::Microsoft::UI::Xaml::Controls::Canvas, SurfaceId, Tag)> attachInput;
  std::function<void(Tag)> detachInput;
  // The row in `surface`'s window that its front screen's header goes into, or null for none.
  std::function<winrt::Microsoft::UI::Xaml::Controls::Grid(SurfaceId)> headerSlot;
  // Told once each transaction has mounted.
  std::function<void(SurfaceId)> onMount;

  void runOnUiThread(std::function<void()> task) override;
  bool onUiThread() const override;
  void createView(const ShadowView &view) override;
  void deleteView(SurfaceId surfaceId, Tag tag) override;
  void insertChild(SurfaceId surfaceId, Tag parent, Tag child, int index) override;
  void removeChild(SurfaceId surfaceId, Tag parent, Tag child, int index) override;
  void updateProps(const ShadowView &view) override;
  void updateState(const ShadowView &view) override;
  void updateLayout(const ShadowView &view) override;
  void updateEventEmitter(const ShadowView &view) override;
  void dispatchCommand(Tag tag, const std::string &name, const folly::dynamic &args) override;
  void setCovered(SurfaceId surfaceId, Tag tag, bool covered) override;
  void setPresented(SurfaceId surfaceId, Tag screen, bool presented) override;
  void didMount(SurfaceId surfaceId) override;
  void updateDesktopProps(SurfaceId surfaceId, Tag tag, const DesktopProps &props) override;
  void setSvgDrawing(SurfaceId surfaceId, Tag svg, std::shared_ptr<const SvgDocument> document) override;
  void setFrontHeader(SurfaceId surfaceId, const std::optional<ScreenStacks::FrontHeader> &header) override;
  void setSplitView(SurfaceId surfaceId, Tag split, bool window) override;
  void setSourceLists(SurfaceId surfaceId, Tag parent, const std::vector<SourceList> &lists) override;
  // The compiled-in libraries' components (react-native-screens, -svg and the rest), as GTK's.
  std::vector<facebook::react::ComponentDescriptorProvider> componentProviders() const override;

 private:
  void drain();
  void applyProps(ViewData &d);
  void applyLayout(ViewData &d);
  void applyScrollContent(ViewData &d);
  void applyVideo(ViewData &d);
  void drawText(ViewData &d);
  void drawSvgView(ViewData &d);
  // Builds `surfaceId`'s header row from its front header: the back button and the left items, the
  // title, then the right items, each item's view hosted in the row.
  void placeHeader(SurfaceId surfaceId);
  struct Hosted {
    winrt::Microsoft::UI::Xaml::Controls::Canvas placeholder{nullptr};
    winrt::Microsoft::UI::Xaml::Controls::Canvas wrapper{nullptr};
    SurfaceId surface{0};
    bool headerItem{false};
  };
  std::unordered_map<Tag, Hosted> hosted_;
  std::unordered_map<SurfaceId, std::optional<ScreenStacks::FrontHeader>> fronts_;
  void loadImage(ViewData &d);
  // An Image's source did not load: its error, then the end of its load.
  void imageFailed(ViewData &d, const std::string &message);
  void makeControl(ViewData &d);
  void applyControlProps(ViewData &d);

  std::thread::id uiThread_;
  winrt::Microsoft::UI::Dispatching::DispatcherQueue queue_{nullptr};
  std::mutex tasksMutex_;
  std::deque<std::function<void()>> tasks_;
  bool drainPosted_{false};
  double scale_{1};
  std::unordered_map<Tag, std::unique_ptr<ViewData>> views_;
  std::unordered_map<SurfaceId, winrt::Microsoft::UI::Xaml::Controls::Canvas> surfaces_;
  // After the views, so they go first: each puts views back, which needs the rest.
  std::unique_ptr<SplitViews> splitViews_;
  std::unique_ptr<Modals> modals_;
};

} // namespace ngn::winui
